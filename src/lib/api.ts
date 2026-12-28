import type {
  D1BonusPuzzleRow,
  D1CardRow,
  D1CategoryRow,
  D1PuzzleRow,
  FourByThreePuzzle,
  ParsedPuzzle,
  Puzzle,
  RawBonusWeekEntry,
  RawBonusWeekResponse,
  RawFourByThreeCategoryOrderResponse,
  RawFourByThreeDecoded,
  RawFourByThreePuzzleResponse,
  RawSourcePuzzle,
  RawWordleInOneResponse,
  WordleInOnePuzzle,
} from "../types.ts";
import { formatPuzzles, fromBase64, getNextDate, parseResponseJson, toBase64 } from "./utils.ts";

let schemaInitialized = false;

export const ensureSchema = async (db: D1Database): Promise<void> => {
  if (schemaInitialized) return;

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS puzzles (
        id INTEGER PRIMARY KEY,
        print_date TEXT UNIQUE NOT NULL,
        source_id INTEGER UNIQUE,
        difficulty INTEGER,
        author TEXT
      ) STRICT
    `),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS puzzles_by_print_date ON puzzles (print_date)"),
    db.prepare("CREATE INDEX IF NOT EXISTS puzzles_by_author ON puzzles (author)"),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY,
        puzzle_id INTEGER NOT NULL,
        difficulty INTEGER NOT NULL,
        title TEXT NOT NULL,
        hint_card_id INTEGER UNIQUE,
        FOREIGN KEY (puzzle_id) REFERENCES puzzles(id) ON DELETE CASCADE,
        FOREIGN KEY (hint_card_id) REFERENCES cards(id) ON DELETE CASCADE
      ) STRICT
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS cards (
        id INTEGER PRIMARY KEY,
        category_id INTEGER NOT NULL,
        position INTEGER NOT NULL,
        content TEXT NOT NULL,
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
      ) STRICT
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS bonus_puzzles (
        id INTEGER PRIMARY KEY,
        game TEXT NOT NULL,
        print_date TEXT NOT NULL,
        slug TEXT NOT NULL,
        payload TEXT NOT NULL,
        UNIQUE (game, print_date)
      ) STRICT
    `),
  ]);

  schemaInitialized = true;
};

const NYT_SVC_BASE = fromBase64("aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vc3ZjLw==");

export const fetchPuzzleFromSource = async (dateStr: string): Promise<ParsedPuzzle> => {
  const url = `${NYT_SVC_BASE}connections/v2/${dateStr}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`No such puzzle. Response status: ${response.status}`);
  }
  const data = (await response.json()) as RawSourcePuzzle;
  return parseResponseJson(data, false);
};

export const fetchBonusWeekManifest = async (dateStr: string): Promise<RawBonusWeekEntry[]> => {
  const url = `${NYT_SVC_BASE}games/bonus/week/v1/${dateStr}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`No weekly bonus drop for ${dateStr} (HTTP ${response.status}).`);
  }
  const data = (await response.json()) as RawBonusWeekResponse;
  const puzzles = data.bonus_puzzles_week?.puzzles;
  if (!puzzles || puzzles.length === 0) {
    throw new Error(`No bonus puzzles listed for week of ${dateStr}.`);
  }
  return puzzles;
};

const getCachedBonusPuzzle = async <T>(
  db: D1Database,
  game: string,
  dateStr: string,
): Promise<T | null> => {
  await ensureSchema(db);
  const res = await db
    .prepare("SELECT * FROM bonus_puzzles WHERE game = ? AND print_date = ?")
    .bind(game, dateStr)
    .run<D1BonusPuzzleRow>();
  if (res.results.length === 0) return null;
  return JSON.parse(res.results[0].payload) as T;
};

const cacheBonusPuzzle = async (
  db: D1Database,
  game: string,
  dateStr: string,
  slug: string,
  payload: unknown,
): Promise<void> => {
  await ensureSchema(db);
  await db
    .prepare(
      "INSERT OR REPLACE INTO bonus_puzzles (game, print_date, slug, payload) VALUES (?, ?, ?, ?)",
    )
    .bind(game, dateStr, slug, JSON.stringify(payload))
    .run();
};

export const fetchOrInsertConnections3x3 = async (
  db: D1Database,
  dateStr: string,
): Promise<Puzzle> => {
  const cached = await getCachedBonusPuzzle<Puzzle>(db, "connections-3x3", dateStr);
  if (cached) return cached;

  const manifest = await fetchBonusWeekManifest(dateStr);
  const entry = manifest.find((p) => p.game === "connections" && p.variant === "3x3");
  if (!entry) {
    throw new Error(`No Connections 3x3 puzzle found for week of ${dateStr}.`);
  }

  const url = `${NYT_SVC_BASE}connections/v2/bonus/${entry.slug}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`Failed to fetch Connections 3x3 (${entry.slug}): HTTP ${response.status}`);
  }

  const raw = (await response.json()) as RawSourcePuzzle;
  const puzzleId = Number.parseInt(String(raw.id), 10);
  let nextCardId = 1;

  const formatted: Puzzle = {
    id: puzzleId,
    printDate: raw.print_date || dateStr,
    sourceId: puzzleId,
    author: raw.editor ?? "",
    categories: raw.categories.map((cat, idx) => {
      const categoryId = idx + 1;
      return {
        id: categoryId,
        puzzleId,
        hintCardId: null,
        difficulty: idx,
        title: toBase64(cat.title),
        cards: cat.cards.map((card) => ({
          id: nextCardId++,
          categoryId,
          position: card.position,
          content: toBase64(card.content),
        })),
      };
    }),
  };

  await cacheBonusPuzzle(db, "connections-3x3", dateStr, entry.slug, formatted);
  return formatted;
};

export const fetchOrInsertWordleInOne = async (
  db: D1Database,
  dateStr: string,
): Promise<WordleInOnePuzzle> => {
  const cached = await getCachedBonusPuzzle<WordleInOnePuzzle>(db, "wordle-in-one", dateStr);
  if (cached) return cached;

  const manifest = await fetchBonusWeekManifest(dateStr);
  const entry = manifest.find((p) => p.game === "wordle-in-one");
  if (!entry) {
    throw new Error(`No Wordle in One puzzle found for week of ${dateStr}.`);
  }

  const url = `${NYT_SVC_BASE}wordle-in-one/v1/bonus/${entry.slug}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`Failed to fetch Wordle in One (${entry.slug}): HTTP ${response.status}`);
  }

  const raw = (await response.json()) as RawWordleInOneResponse;
  const formatted: WordleInOnePuzzle = {
    id: raw.id,
    slug: raw.slug || entry.slug,
    printDate: raw.print_date || dateStr,
    title: raw.title || "Wordle in 1",
    tagline: raw.tagline || "Guess the only possible word.",
    author: raw.editor ?? "",
    rounds: raw.rounds.map((round) => ({
      start: round.start.toUpperCase(),
      solution: toBase64(round.solution.toUpperCase()),
    })),
  };

  await cacheBonusPuzzle(db, "wordle-in-one", dateStr, entry.slug, formatted);
  return formatted;
};

const FOUR_BY_THREE_API_BASE = "https://games-api.hankgreen.com/four-by-three";
const FOUR_BY_THREE_HEADERS = {
  Origin: "https://www.hankgreen.com",
  Referer: "https://www.hankgreen.com/",
};

export const fetchOrInsertFourByThree = async (
  db: D1Database,
  dateStr: string,
): Promise<FourByThreePuzzle> => {
  const cached = await getCachedBonusPuzzle<FourByThreePuzzle>(db, "four-by-three", dateStr);
  if (cached) return cached;

  const puzzleUrl = `${FOUR_BY_THREE_API_BASE}/puzzles?date=${encodeURIComponent(dateStr)}`;
  const orderUrl = `${FOUR_BY_THREE_API_BASE}/category-order?p=${encodeURIComponent(dateStr)}`;

  const [puzzleResponse, orderResponse] = await Promise.all([
    fetch(puzzleUrl, { headers: FOUR_BY_THREE_HEADERS }),
    fetch(orderUrl, { headers: FOUR_BY_THREE_HEADERS }).catch(() => null),
  ]);

  console.info(`HTTP GET [${puzzleResponse.status}] ${puzzleUrl}`);
  if (!puzzleResponse.ok) {
    throw new Error(`No Four by Three puzzle for ${dateStr} (HTTP ${puzzleResponse.status}).`);
  }

  const raw = (await puzzleResponse.json()) as RawFourByThreePuzzleResponse;
  if (!raw.ok || !raw.encodedPuzzle) {
    throw new Error(`No Four by Three puzzle available for ${dateStr}.`);
  }

  const decoded = JSON.parse(fromBase64(raw.encodedPuzzle)) as RawFourByThreeDecoded;
  if (!decoded.s || !Array.isArray(decoded.c) || decoded.c.length === 0) {
    throw new Error(`Invalid Four by Three puzzle payload for ${dateStr}.`);
  }

  let order: number[] | null = null;
  let communitySolves: number | undefined;
  if (orderResponse?.ok) {
    try {
      const orderJson = (await orderResponse.json()) as RawFourByThreeCategoryOrderResponse;
      if (
        orderJson.ok &&
        Array.isArray(orderJson.order) &&
        orderJson.order.length === decoded.c.length
      ) {
        order = orderJson.order;
      }
      if (orderJson.ok && typeof orderJson.n === "number" && orderJson.n > 0) {
        communitySolves = orderJson.n;
      }
    } catch {
      // Non-fatal: fall back to natural category order.
    }
  }

  const difficultyByIndex = new Map<number, number>();
  if (order) {
    order.forEach((catIdx, rank) => {
      difficultyByIndex.set(catIdx, rank);
    });
  }

  const formatted: FourByThreePuzzle = {
    printDate: dateStr,
    author: decoded.a ?? "",
    hubWord: toBase64(decoded.s.trim()),
    communitySolves,
    categories: decoded.c.map(([title, word1, word2], idx) => {
      const def = decoded.definitions?.[idx];
      return {
        id: idx + 1,
        difficulty: difficultyByIndex.get(idx) ?? idx,
        title: toBase64(title.trim()),
        words: [toBase64(word1.trim()), toBase64(word2.trim())],
        definitions: def
          ? {
              hubDefinition: toBase64(def.hubDefinition),
              firstWordDefinition: toBase64(def.firstWordDefinition),
              secondWordDefinition: toBase64(def.secondWordDefinition),
            }
          : undefined,
      };
    }),
  };

  await cacheBonusPuzzle(db, "four-by-three", dateStr, dateStr, formatted);
  return formatted;
};

export const fetchOrInsertPuzzle = async (db: D1Database, dateStr: string): Promise<Puzzle[]> => {
  await ensureSchema(db);

  const puzzleResult = await db
    .prepare("SELECT * FROM puzzles WHERE print_date = ?")
    .bind(dateStr)
    .run<D1PuzzleRow>();
  const puzzles = puzzleResult.results;

  if (!puzzles.length) {
    const puzzle = await fetchPuzzleFromSource(dateStr);
    return await insertPuzzles(db, [puzzle]);
  }

  const categoryResult = await db
    .prepare("SELECT * FROM categories WHERE puzzle_id = ?")
    .bind(puzzles[0].id)
    .run<D1CategoryRow>();
  const categories = categoryResult.results;

  const placeholders = categories.map(() => "?").join(", ");
  const cardResult = await db
    .prepare(`SELECT * FROM cards WHERE category_id IN (${placeholders})`)
    .bind(...categories.map((c) => c.id))
    .run<D1CardRow>();
  const cards = cardResult.results;

  return formatPuzzles(puzzles, categories, cards);
};

export async function* puzzleIterator(startDate: Date): AsyncGenerator<ParsedPuzzle> {
  for (let date = startDate; ; date = getNextDate(date)) {
    const dateStr = date.toISOString().slice(0, 10);
    try {
      yield await fetchPuzzleFromSource(dateStr);
    } catch (err) {
      console.error(`Error occurred fetching date ${dateStr}`, err);
      return;
    }
  }
}

export const insertPuzzles = async (db: D1Database, puzzles: ParsedPuzzle[]): Promise<Puzzle[]> => {
  await ensureSchema(db);

  const d1Puzzles = await bulkInsert<D1PuzzleRow>(
    db,
    "puzzles",
    ["print_date", "source_id", "author"],
    puzzles.map(({ print_date, source_id, author }) => [
      print_date,
      Number.parseInt(String(source_id), 10),
      author,
    ]),
  );

  const d1Categories = await bulkInsert<D1CategoryRow>(
    db,
    "categories",
    ["puzzle_id", "difficulty", "title"],
    puzzles.flatMap(({ source_id, categories }) => {
      const sourceId = Number.parseInt(String(source_id), 10);
      const puzzle = d1Puzzles.find((p) => sourceId === p.source_id);
      if (!puzzle) {
        throw new Error(`Inserted puzzle not found for source_id ${sourceId}`);
      }
      return categories.map((category, difficulty) => [
        puzzle.id,
        difficulty,
        toBase64(category.title),
      ]);
    }),
  );

  const d1Cards = await bulkInsert<D1CardRow>(
    db,
    "cards",
    ["category_id", "position", "content"],
    puzzles.flatMap(({ source_id, categories }) => {
      const sourceId = Number.parseInt(String(source_id), 10);
      const d1Puzzle = d1Puzzles.find((p) => sourceId === p.source_id);
      if (!d1Puzzle) {
        throw new Error(`Inserted puzzle not found for source_id ${sourceId}`);
      }

      return categories.flatMap(({ difficulty, cards }) => {
        const d1Category = d1Categories.find(
          (c) => c.puzzle_id === d1Puzzle.id && c.difficulty === difficulty,
        );
        if (!d1Category) {
          throw new Error(
            `Inserted category not found for puzzle ${d1Puzzle.id} difficulty ${difficulty}`,
          );
        }

        return cards.map((card) => [d1Category.id, card.position, toBase64(card.content)]);
      });
    }),
  );

  return formatPuzzles(d1Puzzles, d1Categories, d1Cards);
};

const bulkInsert = async <T>(
  db: D1Database,
  table: string,
  columns: string[],
  records: (string | number | null)[][],
): Promise<T[]> => {
  const binding = `(${columns.map(() => "?").join(", ")})`;
  const recordPlaceholders = records.map(() => binding).join(", ");
  const query = `
    INSERT INTO ${table} (${columns.join(", ")})
    VALUES ${recordPlaceholders}
    RETURNING id, ${columns.join(", ")}`;
  const response = await db
    .prepare(query)
    .bind(...records.flat())
    .run<T>();
  return response.results;
};

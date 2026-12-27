import type {
  D1CardRow,
  D1CategoryRow,
  D1PuzzleRow,
  ParsedPuzzle,
  Puzzle,
  RawSourcePuzzle,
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
  ]);

  schemaInitialized = true;
};

export const fetchPuzzleFromSource = async (dateStr: string): Promise<ParsedPuzzle> => {
  const ENCODED_URL = "aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vc3ZjL2Nvbm5lY3Rpb25zL3YyLw==";
  const url = `${fromBase64(ENCODED_URL)}${dateStr}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`No such puzzle. Response status: ${response.status}`);
  }
  const data = (await response.json()) as RawSourcePuzzle;
  return parseResponseJson(data, false);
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

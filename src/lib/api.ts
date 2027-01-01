import type {
  ArchiveTarget,
  ConnectionsBotCompactBranchResponse,
  ConnectionsBotSummary,
  D1GamePuzzleRow,
  FourByThreePuzzle,
  Puzzle,
  RawBonusWeekEntry,
  RawBonusWeekResponse,
  RawFourByThreeCategoryOrderResponse,
  RawFourByThreeDecoded,
  RawFourByThreePuzzleResponse,
  RawSourcePuzzle,
  RawWordleInOneResponse,
  RawWordleResponse,
  SyncResultItem,
  WordleInOnePuzzle,
  WordlePuzzle,
} from "../types.ts";
import {
  branchStateKey,
  buildCompactReportRow,
  fetchAllConnectionsBotBranchesFromSource,
  fetchConnectionsBotBranchFromSource,
  fetchConnectionsBotSummaryFromSource,
  formatConnectionsBotReport,
  getConnectionsBotReportRow,
  mergeConnectionsBotBranch,
  saveConnectionsBotReport,
} from "./connections-bot.ts";
import {
  formatRawConnectionsPuzzle,
  fromBase64,
  getLatestWednesday,
  getNextDate,
  padNums,
  toBase64,
} from "./utils.ts";

let schemaInitialized = false;

export const ensureSchema = async (db: D1Database): Promise<void> => {
  if (schemaInitialized) return;

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS game_puzzles (
        game TEXT NOT NULL,
        print_date TEXT NOT NULL,
        slug TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (game, print_date)
      ) STRICT
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS connections_bot_reports (
        print_date TEXT PRIMARY KEY,
        win_rate REAL NOT NULL DEFAULT 0,
        average_mistakes REAL NOT NULL DEFAULT 0,
        branches_count INTEGER NOT NULL DEFAULT 0,
        report_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT
    `),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS connections_bot_reports_by_win_rate ON connections_bot_reports (win_rate)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS connections_bot_reports_by_avg_mistakes ON connections_bot_reports (average_mistakes)",
    ),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        ext_token_enc TEXT,
        ext_user_id TEXT,
        ext_status TEXT NOT NULL DEFAULT 'disconnected',
        ext_verified_at TEXT,
        created_at TEXT NOT NULL
      ) STRICT
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS user_passkeys (
        credential_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        public_key TEXT NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT NOT NULL DEFAULT '[]',
        device_type TEXT NOT NULL DEFAULT 'multiDevice',
        backed_up INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL DEFAULT 'Passkey',
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL
      ) STRICT
    `),
    db.prepare("CREATE INDEX IF NOT EXISTS user_passkeys_by_user ON user_passkeys (user_id)"),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      ) STRICT
    `),
    db.prepare("CREATE INDEX IF NOT EXISTS user_sessions_by_user ON user_sessions (user_id)"),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS auth_challenges (
        challenge TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        user_id TEXT,
        handle TEXT,
        expires_at TEXT NOT NULL
      ) STRICT
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS user_plays (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        game_id TEXT NOT NULL,
        print_date TEXT NOT NULL,
        status INTEGER NOT NULL,
        won INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        score INTEGER NOT NULL,
        max_score INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, game_id, print_date)
      ) STRICT
    `),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS user_plays_by_user_game ON user_plays (user_id, game_id)",
    ),
  ]);

  schemaInitialized = true;
};

const SRC_SVC_BASE = fromBase64("aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vc3ZjLw==");

const getCachedPuzzle = async <T>(
  db: D1Database,
  game: string,
  dateStr: string,
): Promise<T | null> => {
  await ensureSchema(db);
  const res = await db
    .prepare("SELECT * FROM game_puzzles WHERE game = ? AND print_date = ?")
    .bind(game, dateStr)
    .run<D1GamePuzzleRow>();
  if (res.results.length === 0) return null;
  return JSON.parse(res.results[0].payload) as T;
};

const cachePuzzle = async (
  db: D1Database,
  game: string,
  dateStr: string,
  slug: string,
  payload: unknown,
): Promise<void> => {
  await ensureSchema(db);
  await db
    .prepare(
      "INSERT OR REPLACE INTO game_puzzles (game, print_date, slug, payload) VALUES (?, ?, ?, ?)",
    )
    .bind(game, dateStr, slug, JSON.stringify(payload))
    .run();
};

export const fetchBonusWeekManifest = async (dateStr: string): Promise<RawBonusWeekEntry[]> => {
  const url = `${SRC_SVC_BASE}games/bonus/week/v1/${dateStr}.json`;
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

export const fetchOrInsertConnections = async (
  db: D1Database,
  dateStr: string,
  force = false,
): Promise<Puzzle> => {
  if (!force) {
    const cached = await getCachedPuzzle<Puzzle>(db, "connections", dateStr);
    if (cached) return cached;
  }

  const url = `${SRC_SVC_BASE}connections/v2/${dateStr}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`No such puzzle. Response status: ${response.status}`);
  }

  const raw = (await response.json()) as RawSourcePuzzle;
  const formatted = formatRawConnectionsPuzzle(raw, dateStr);
  await cachePuzzle(db, "connections", formatted.printDate, String(formatted.sourceId), formatted);
  return formatted;
};

export const fetchOrInsertConnections3x3 = async (
  db: D1Database,
  dateStr: string,
  force = false,
): Promise<Puzzle> => {
  if (!force) {
    const cached = await getCachedPuzzle<Puzzle>(db, "connections-3x3", dateStr);
    if (cached) return cached;
  }

  const manifest = await fetchBonusWeekManifest(dateStr);
  const entry = manifest.find((p) => p.game === "connections" && p.variant === "3x3");
  if (!entry) {
    throw new Error(`No Connections 3x3 puzzle found for week of ${dateStr}.`);
  }

  const url = `${SRC_SVC_BASE}connections/v2/bonus/${entry.slug}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`Failed to fetch Connections 3x3 (${entry.slug}): HTTP ${response.status}`);
  }

  const raw = (await response.json()) as RawSourcePuzzle;
  const formatted = formatRawConnectionsPuzzle(raw, dateStr);

  await cachePuzzle(db, "connections-3x3", dateStr, entry.slug, formatted);
  return formatted;
};

export const fetchOrInsertWordleInOne = async (
  db: D1Database,
  dateStr: string,
  force = false,
): Promise<WordleInOnePuzzle> => {
  if (!force) {
    const cached = await getCachedPuzzle<WordleInOnePuzzle>(db, "wordle-in-one", dateStr);
    if (cached) return cached;
  }

  const manifest = await fetchBonusWeekManifest(dateStr);
  const entry = manifest.find((p) => p.game === "wordle-in-one");
  if (!entry) {
    throw new Error(`No Wordle in One puzzle found for week of ${dateStr}.`);
  }

  const url = `${SRC_SVC_BASE}wordle-in-one/v1/bonus/${entry.slug}.json`;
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

  await cachePuzzle(db, "wordle-in-one", dateStr, entry.slug, formatted);
  return formatted;
};

export const fetchOrInsertWordle = async (
  db: D1Database,
  dateStr: string,
  force = false,
): Promise<WordlePuzzle> => {
  if (!force) {
    const cached = await getCachedPuzzle<WordlePuzzle>(db, "wordle", dateStr);
    if (cached) return cached;
  }

  const url = `${SRC_SVC_BASE}wordle/v2/${dateStr}.json`;
  const response = await fetch(url);
  console.info(`HTTP GET [${response.status}] ${url}`);
  if (!response.ok) {
    throw new Error(`No Wordle puzzle for ${dateStr} (HTTP ${response.status}).`);
  }

  const raw = (await response.json()) as RawWordleResponse;
  if (!raw.solution) {
    throw new Error(`Invalid Wordle puzzle payload for ${dateStr}.`);
  }

  const formatted: WordlePuzzle = {
    id: raw.id,
    printDate: raw.print_date || dateStr,
    daysSinceLaunch: typeof raw.days_since_launch === "number" ? raw.days_since_launch : null,
    author: raw.editor ?? "",
    solution: toBase64(raw.solution.trim().toUpperCase()),
  };

  const slug = String(formatted.daysSinceLaunch ?? formatted.id ?? dateStr);
  await cachePuzzle(db, "wordle", dateStr, slug, formatted);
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
  force = false,
): Promise<FourByThreePuzzle> => {
  if (!force) {
    const cached = await getCachedPuzzle<FourByThreePuzzle>(db, "four-by-three", dateStr);
    if (cached) return cached;
  }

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

  await cachePuzzle(db, "four-by-three", dateStr, dateStr, formatted);
  return formatted;
};

export async function* puzzleIterator(db: D1Database, startDate: Date): AsyncGenerator<Puzzle> {
  for (let date = startDate; ; date = getNextDate(date)) {
    const dateStr = date.toISOString().slice(0, 10);
    try {
      yield await fetchOrInsertConnections(db, dateStr);
    } catch (err) {
      console.error(`Error occurred fetching date ${dateStr}`, err);
      return;
    }
  }
}

export interface ConnectionsBotSyncOptions {
  includeBranches?: boolean;
  force?: boolean;
}

export const fetchOrInsertConnectionsBot = async (
  db: D1Database,
  dateStr: string,
  options: ConnectionsBotSyncOptions = {},
): Promise<{ summary: ConnectionsBotSummary; archived: boolean }> => {
  await ensureSchema(db);
  const { includeBranches = true, force = false } = options;

  const existing = await getConnectionsBotReportRow(db, dateStr);
  if (existing && !force && (!includeBranches || existing.branches_count > 0)) {
    return {
      summary: formatConnectionsBotReport(existing),
      archived: false,
    };
  }

  const { summary, metadata } = await fetchConnectionsBotSummaryFromSource(dateStr);
  const existingBranches = existing ? formatConnectionsBotReport(existing).branches : {};
  const branches = includeBranches
    ? await fetchAllConnectionsBotBranchesFromSource(dateStr)
    : existingBranches;
  const updatedAt = new Date().toISOString();

  const reportRow = buildCompactReportRow(dateStr, summary, metadata, branches, updatedAt);
  await saveConnectionsBotReport(db, reportRow);

  return {
    summary: formatConnectionsBotReport(reportRow),
    archived: true,
  };
};

export const fetchOrInsertConnectionsBotBranch = async (
  db: D1Database,
  dateStr: string,
  guessNum: number,
  solvedKey: string,
): Promise<ConnectionsBotCompactBranchResponse> => {
  await ensureSchema(db);

  let row = await getConnectionsBotReportRow(db, dateStr);
  const stateKey = branchStateKey(guessNum, solvedKey);

  if (row) {
    const existingReport = formatConnectionsBotReport(row);
    const cachedBranch = existingReport.branches[stateKey];
    if (cachedBranch) {
      return {
        printDate: dateStr,
        guessNum,
        solvedKey,
        branch: cachedBranch,
        updatedAt: row.updated_at,
      };
    }
  } else {
    await fetchOrInsertConnectionsBot(db, dateStr, { includeBranches: false });
    row = await getConnectionsBotReportRow(db, dateStr);
  }

  const branch = await fetchConnectionsBotBranchFromSource(dateStr, guessNum, solvedKey);
  if (!branch) {
    throw new Error(
      `No Connections Bot branch guesses-${guessNum}-${solvedKey}.tsv for ${dateStr}.`,
    );
  }

  const updatedAt = new Date().toISOString();
  if (row) {
    await mergeConnectionsBotBranch(db, row, guessNum, solvedKey, branch, updatedAt);
  }

  return {
    printDate: dateStr,
    guessNum,
    solvedKey,
    branch,
    updatedAt,
  };
};

export const archiveTargetDate = async (
  db: D1Database,
  game: ArchiveTarget,
  dateStr: string,
  options: { includeBranches?: boolean; force?: boolean } = {},
): Promise<SyncResultItem> => {
  const { includeBranches = true, force = false } = options;
  await ensureSchema(db);

  try {
    if (
      game === "connections" ||
      game === "wordle" ||
      game === "connections-3x3" ||
      game === "wordle-in-one" ||
      game === "four-by-three"
    ) {
      const existing = await getCachedPuzzle<unknown>(db, game, dateStr);
      if (existing && !force) {
        return { game, date: dateStr, status: "skipped", details: "Already archived" };
      }

      if (game === "connections") {
        await fetchOrInsertConnections(db, dateStr, force);
      } else if (game === "wordle") {
        await fetchOrInsertWordle(db, dateStr, force);
      } else if (game === "connections-3x3") {
        await fetchOrInsertConnections3x3(db, dateStr, force);
      } else if (game === "wordle-in-one") {
        await fetchOrInsertWordleInOne(db, dateStr, force);
      } else {
        await fetchOrInsertFourByThree(db, dateStr, force);
      }

      return {
        game,
        date: dateStr,
        status: "archived",
        details: `Stored in game_puzzles (${game})`,
      };
    }

    const { summary, archived } = await fetchOrInsertConnectionsBot(db, dateStr, {
      includeBranches,
      force,
    });
    return {
      game,
      date: dateStr,
      status: archived ? "archived" : "skipped",
      details: archived
        ? `players=${summary.totalPlayers}, branches=${summary.branchesCount}`
        : `Already archived (branches=${summary.branchesCount})`,
    };
  } catch (err) {
    return {
      game,
      date: dateStr,
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
  }
};

const formatUtcDate = (date: Date): string =>
  padNums(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());

/**
 * Daily automated archive sync executed by the Cloudflare Cron Trigger.
 * Archives today's daily games, the latest Wednesday weekly bonus games,
 * yesterday's finalized Connections Bot stats (with branches), and today's early summary.
 */
export const syncDailySchedule = async (
  db: D1Database,
  referenceDate = new Date(),
): Promise<SyncResultItem[]> => {
  const todayStr = formatUtcDate(referenceDate);
  const yesterday = new Date(referenceDate.getTime() - 24 * 60 * 60 * 1000);
  const yesterdayStr = formatUtcDate(yesterday);
  const latestWedStr = getLatestWednesday(
    new Date(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
    ),
  );

  const tasks: Array<() => Promise<SyncResultItem>> = [
    () => archiveTargetDate(db, "connections", todayStr),
    () => archiveTargetDate(db, "wordle", todayStr),
    () => archiveTargetDate(db, "four-by-three", todayStr),
    () => archiveTargetDate(db, "connections-3x3", latestWedStr),
    () => archiveTargetDate(db, "wordle-in-one", latestWedStr),
    () =>
      archiveTargetDate(db, "connections-bot", yesterdayStr, {
        includeBranches: true,
        force: true,
      }),
    () =>
      archiveTargetDate(db, "connections-bot", todayStr, {
        includeBranches: false,
        force: true,
      }),
  ];

  const results: SyncResultItem[] = [];
  for (const run of tasks) {
    results.push(await run());
  }
  return results;
};

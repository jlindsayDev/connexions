import type { D1Database } from "@cloudflare/workers-types";
import { fromBase64 } from "../lib/utils.ts";
import type {
  ConnectionsBotBranch,
  ConnectionsBotBranchRow,
  ConnectionsBotSummary,
  D1ConnectionsBotBranchRow,
  D1ConnectionsBotSummaryRow,
  RawConnectionsBotMetadata,
  RawConnectionsBotSummary,
} from "../types.ts";

const CONNECTIONS_BOT_BASE = fromBase64(
  "aHR0cHM6Ly9zdGF0aWMwMS5ueXQuY29tL25ld3NncmFwaGljcy8yMDI0L2Nvbm5lY3Rpb25zLWJvdAo=",
);
const CONNECTIONS_BOT_HEADERS = {
  "User-Agent": "curl/8.7.1",
};

export interface BranchStateKey {
  guessNum: number;
  solvedKey: string;
}

const SOLVED_SUBSETS: readonly string[] = [
  "",
  "0",
  "1",
  "2",
  "3",
  "0;1",
  "0;2",
  "0;3",
  "1;2",
  "1;3",
  "2;3",
  "0;1;2",
  "0;1;3",
  "0;2;3",
  "1;2;3",
];

/**
 * All 60 reachable pre-terminal board states in Connections:
 * 15 proper subsets of {0,1,2,3} solved categories x 4 mistake counts (0..3).
 */
export const CONNECTIONS_BOT_BRANCH_STATES: readonly BranchStateKey[] = SOLVED_SUBSETS.flatMap(
  (solvedKey) => {
    const solvedCount = solvedKey === "" ? 0 : solvedKey.split(";").length;
    return [0, 1, 2, 3].map((mistakes) => ({
      guessNum: solvedCount + mistakes,
      solvedKey,
    }));
  },
);

export const parseBranchTsv = (tsv: string): ConnectionsBotBranchRow[] => {
  const lines = tsv.split(/\r?\n/);
  const rows: ConnectionsBotBranchRow[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (i === 0 && line.startsWith("priorGuesses\t")) continue;

    const parts = line.split("\t");
    if (parts.length < 4) continue;
    const nPlayers = Number.parseInt(parts[2], 10);
    const success = Number.parseInt(parts[3], 10);
    if (Number.isNaN(nPlayers) || Number.isNaN(success)) continue;

    rows.push([parts[0], parts[1], nPlayers, success]);
  }

  return rows;
};

export const fetchConnectionsBotSummaryFromSource = async (
  dateStr: string,
): Promise<{
  summary: RawConnectionsBotSummary;
  metadata: RawConnectionsBotMetadata | null;
}> => {
  const summaryUrl = `${CONNECTIONS_BOT_BASE}/game/${dateStr}-summary.json`;
  const metadataUrl = `${CONNECTIONS_BOT_BASE}/output/metadata/${dateStr}.json`;

  const [summaryRes, metadataRes] = await Promise.all([
    fetch(summaryUrl, { headers: CONNECTIONS_BOT_HEADERS }),
    fetch(metadataUrl, { headers: CONNECTIONS_BOT_HEADERS }).catch(() => null),
  ]);

  if (!summaryRes.ok) {
    throw new Error(`No Connections Bot summary for ${dateStr} (HTTP ${summaryRes.status}).`);
  }

  const summary = (await summaryRes.json()) as RawConnectionsBotSummary;
  let metadata: RawConnectionsBotMetadata | null = null;

  if (metadataRes?.ok) {
    try {
      metadata = (await metadataRes.json()) as RawConnectionsBotMetadata;
    } catch {
      metadata = null;
    }
  }

  return { summary, metadata };
};

export const fetchConnectionsBotBranchFromSource = async (
  dateStr: string,
  guessNum: number,
  solvedKey: string,
): Promise<ConnectionsBotBranch | null> => {
  const url = `${CONNECTIONS_BOT_BASE}/branchFrequency/v2/${dateStr}/guesses-${guessNum}-${solvedKey}.tsv`;
  const response = await fetch(url, { headers: CONNECTIONS_BOT_HEADERS });
  if (!response.ok) return null;

  const text = await response.text();
  const rows = parseBranchTsv(text);
  return {
    printDate: dateStr,
    guessNum,
    solvedKey,
    rowCount: rows.length,
    rows,
    updatedAt: new Date().toISOString(),
  };
};

export const fetchAllConnectionsBotBranchesFromSource = async (
  dateStr: string,
  concurrency = 10,
): Promise<ConnectionsBotBranch[]> => {
  const branches: ConnectionsBotBranch[] = [];
  for (let i = 0; i < CONNECTIONS_BOT_BRANCH_STATES.length; i += concurrency) {
    const batch = CONNECTIONS_BOT_BRANCH_STATES.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(({ guessNum, solvedKey }) =>
        fetchConnectionsBotBranchFromSource(dateStr, guessNum, solvedKey).catch(() => null),
      ),
    );
    for (const branch of results) {
      if (branch) branches.push(branch);
    }
  }
  return branches;
};

export const buildSummaryD1Row = (
  dateStr: string,
  summary: RawConnectionsBotSummary,
  metadata: RawConnectionsBotMetadata | null,
  branchesCount: number,
  updatedAt = new Date().toISOString(),
): D1ConnectionsBotSummaryRow => {
  const successCount = Number(summary.success ?? 0);
  const failureCount = Number(summary.failure ?? 0);
  const completeCount = Number(summary.complete ?? successCount + failureCount);
  const incompleteCount = Number(summary.incomplete ?? 0);
  const totalPlayers = Number(summary.totalPlayers ?? completeCount + incompleteCount);
  const winRate = completeCount > 0 ? successCount / completeCount : 0;
  const percentiles = summary.categoryPercentiles ?? {};

  return {
    print_date: dateStr,
    total_players: totalPlayers,
    complete_count: completeCount,
    incomplete_count: incompleteCount,
    success_count: successCount,
    failure_count: failureCount,
    win_rate: winRate,
    average_mistakes: Number(summary.averageMistakes ?? 0),
    average_categories: Number(summary.averageCategories ?? 0),
    illogical_guesses: Number(summary.illogicalGuesses ?? 0),
    yellow_percentile: percentiles.yellow ?? null,
    green_percentile: percentiles.green ?? null,
    blue_percentile: percentiles.blue ?? null,
    purple_percentile: percentiles.purple ?? null,
    win_percentile: percentiles.win ?? null,
    mistakes_json: JSON.stringify(summary.mistakes ?? {}),
    categories_json: JSON.stringify(summary.categories ?? {}),
    categories_found_json: JSON.stringify(summary.categoriesFound ?? {}),
    mistaken_guesses_json: JSON.stringify(summary.mistakenGuesses ?? {}),
    metadata_json: metadata ? JSON.stringify(metadata) : null,
    raw_summary_json: JSON.stringify(summary),
    branches_count: branchesCount,
    updated_at: updatedAt,
  };
};

export const formatConnectionsBotSummary = (
  row: D1ConnectionsBotSummaryRow,
): ConnectionsBotSummary => ({
  printDate: row.print_date,
  totalPlayers: row.total_players,
  completeCount: row.complete_count,
  incompleteCount: row.incomplete_count,
  successCount: row.success_count,
  failureCount: row.failure_count,
  winRate: row.win_rate,
  averageMistakes: row.average_mistakes,
  averageCategories: row.average_categories,
  illogicalGuesses: row.illogical_guesses,
  categoryPercentiles: {
    yellow: row.yellow_percentile ?? undefined,
    green: row.green_percentile ?? undefined,
    blue: row.blue_percentile ?? undefined,
    purple: row.purple_percentile ?? undefined,
    win: row.win_percentile ?? undefined,
  },
  mistakes: JSON.parse(row.mistakes_json) as Record<string, number>,
  categories: JSON.parse(row.categories_json) as Record<string, number>,
  categoriesFound: JSON.parse(row.categories_found_json) as Record<string, number>,
  mistakenGuesses: JSON.parse(row.mistaken_guesses_json) as Record<string, number>,
  metadata: row.metadata_json ? (JSON.parse(row.metadata_json) as RawConnectionsBotMetadata) : null,
  branchesCount: row.branches_count,
  updatedAt: row.updated_at,
});

export const formatConnectionsBotBranch = (
  row: D1ConnectionsBotBranchRow,
): ConnectionsBotBranch => ({
  printDate: row.print_date,
  guessNum: row.guess_num,
  solvedKey: row.solved_key,
  rowCount: row.row_count,
  rows: JSON.parse(row.rows_json) as ConnectionsBotBranchRow[],
  updatedAt: row.updated_at,
});

export const saveConnectionsBotSummary = async (
  db: D1Database,
  row: D1ConnectionsBotSummaryRow,
): Promise<void> => {
  await db
    .prepare(
      `INSERT OR REPLACE INTO connections_bot_summaries (
        print_date,
        total_players,
        complete_count,
        incomplete_count,
        success_count,
        failure_count,
        win_rate,
        average_mistakes,
        average_categories,
        illogical_guesses,
        yellow_percentile,
        green_percentile,
        blue_percentile,
        purple_percentile,
        win_percentile,
        mistakes_json,
        categories_json,
        categories_found_json,
        mistaken_guesses_json,
        metadata_json,
        raw_summary_json,
        branches_count,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.print_date,
      row.total_players,
      row.complete_count,
      row.incomplete_count,
      row.success_count,
      row.failure_count,
      row.win_rate,
      row.average_mistakes,
      row.average_categories,
      row.illogical_guesses,
      row.yellow_percentile,
      row.green_percentile,
      row.blue_percentile,
      row.purple_percentile,
      row.win_percentile,
      row.mistakes_json,
      row.categories_json,
      row.categories_found_json,
      row.mistaken_guesses_json,
      row.metadata_json,
      row.raw_summary_json,
      row.branches_count,
      row.updated_at,
    )
    .run();
};

export const saveConnectionsBotBranches = async (
  db: D1Database,
  branches: ConnectionsBotBranch[],
): Promise<void> => {
  if (branches.length === 0) return;

  const stmtSql = `INSERT OR REPLACE INTO connections_bot_branches (
    print_date,
    guess_num,
    solved_key,
    row_count,
    rows_json,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?)`;

  // Batch in chunks of 15 to keep D1 batch payload sizes well within limits.
  for (let i = 0; i < branches.length; i += 15) {
    const chunk = branches.slice(i, i + 15);
    await db.batch(
      chunk.map((branch) =>
        db
          .prepare(stmtSql)
          .bind(
            branch.printDate,
            branch.guessNum,
            branch.solvedKey,
            branch.rowCount,
            JSON.stringify(branch.rows),
            branch.updatedAt,
          ),
      ),
    );
  }
};

export const getConnectionsBotSummaryRow = async (
  db: D1Database,
  dateStr: string,
): Promise<D1ConnectionsBotSummaryRow | null> => {
  const res = await db
    .prepare("SELECT * FROM connections_bot_summaries WHERE print_date = ?")
    .bind(dateStr)
    .run<D1ConnectionsBotSummaryRow>();
  return res.results[0] ?? null;
};

export const getConnectionsBotBranchRow = async (
  db: D1Database,
  dateStr: string,
  guessNum: number,
  solvedKey: string,
): Promise<D1ConnectionsBotBranchRow | null> => {
  const res = await db
    .prepare(
      "SELECT * FROM connections_bot_branches WHERE print_date = ? AND guess_num = ? AND solved_key = ?",
    )
    .bind(dateStr, guessNum, solvedKey)
    .run<D1ConnectionsBotBranchRow>();
  return res.results[0] ?? null;
};

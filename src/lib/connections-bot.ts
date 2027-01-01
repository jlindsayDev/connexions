import type { D1Database } from "@cloudflare/workers-types";
import { fromBase64 } from "../lib/utils.ts";
import type {
  ConnectionsBotBranchMove,
  ConnectionsBotCompactBranch,
  ConnectionsBotReportPayload,
  ConnectionsBotSummary,
  D1ConnectionsBotReportRow,
  RawConnectionsBotCategoryPercentiles,
  RawConnectionsBotMetadata,
  RawConnectionsBotSummary,
} from "../types.ts";

const CONNECTIONS_BOT_BASE = fromBase64(
  "aHR0cHM6Ly9zdGF0aWMwMS5ueXQuY29tL25ld3NncmFwaGljcy8yMDI0L2Nvbm5lY3Rpb25zLWJvdAo=",
);
const CONNECTIONS_BOT_HEADERS = {
  "User-Agent": "curl/8.7.1",
};

export const BRANCH_MIN_SHARE = 0.0025;
export const BRANCH_MIN_MOVES = 5;
export const BRANCH_MAX_MOVES = 25;
export const TOP_MISTAKES_LIMIT = 5;

export interface BranchStateKey {
  guessNum: number;
  solvedKey: string;
}

export const branchStateKey = (guessNum: number, solvedKey: string): string =>
  `${guessNum}:${solvedKey}`;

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

/**
 * Parses a Connections Bot branchFrequency TSV, discards `priorGuesses` path history,
 * sums players/wins per `nextGuess` code, preserves exact total players (`t`),
 * and prunes ultra-rare tail moves below BRANCH_MIN_SHARE (keeping 5..25 moves).
 */
export const compactBranchTsv = (tsv: string): ConnectionsBotCompactBranch => {
  const lines = tsv.split(/\r?\n/);
  const byCode = new Map<string, { players: number; wins: number }>();
  let totalPlayers = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (i === 0 && line.startsWith("priorGuesses\t")) continue;

    const parts = line.split("\t");
    if (parts.length < 4) continue;
    const code = parts[1];
    if (!code) continue;
    const nPlayers = Number.parseInt(parts[2], 10);
    const success = Number.parseInt(parts[3], 10);
    if (Number.isNaN(nPlayers) || Number.isNaN(success)) continue;

    totalPlayers += nPlayers;
    const existing = byCode.get(code);
    if (existing) {
      existing.players += nPlayers;
      existing.wins += success;
    } else {
      byCode.set(code, { players: nPlayers, wins: success });
    }
  }

  const ranked = [...byCode.entries()].toSorted(
    (a, b) => b[1].players - a[1].players || a[0].localeCompare(b[0]),
  );

  const moves: ConnectionsBotBranchMove[] = [];
  for (let i = 0; i < ranked.length && moves.length < BRANCH_MAX_MOVES; i++) {
    const [code, { players, wins }] = ranked[i];
    if (i < BRANCH_MIN_MOVES || (totalPlayers > 0 && players / totalPlayers >= BRANCH_MIN_SHARE)) {
      moves.push([code, players, wins]);
    }
  }

  return { t: totalPlayers, m: moves };
};

export const pruneTopMistakes = (
  mistakenGuesses: Record<string, number> | undefined,
  limit = TOP_MISTAKES_LIMIT,
): Record<string, number> => {
  if (!mistakenGuesses) return {};
  const sorted = Object.entries(mistakenGuesses)
    .filter(([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0)
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
  return Object.fromEntries(sorted);
};

export const extractRedHerringLabels = (
  metadata: RawConnectionsBotMetadata | null,
): Record<string, string[]> => {
  const guesses = metadata?.guesses;
  if (!guesses || typeof guesses !== "object") return {};
  const result: Record<string, string[]> = {};
  for (const [key, labels] of Object.entries(guesses)) {
    if (Array.isArray(labels) && labels.length > 0) {
      result[key] = labels.map(String);
    }
  }
  return result;
};

const normalizePercentiles = (
  raw: Record<string, number | null | undefined> | undefined,
): RawConnectionsBotCategoryPercentiles => ({
  yellow: raw?.yellow ?? undefined,
  green: raw?.green ?? undefined,
  blue: raw?.blue ?? undefined,
  purple: raw?.purple ?? undefined,
  win: raw?.win ?? undefined,
});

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
): Promise<ConnectionsBotCompactBranch | null> => {
  const url = `${CONNECTIONS_BOT_BASE}/branchFrequency/v2/${dateStr}/guesses-${guessNum}-${solvedKey}.tsv`;
  const response = await fetch(url, { headers: CONNECTIONS_BOT_HEADERS });
  if (!response.ok) return null;

  const text = await response.text();
  const compact = compactBranchTsv(text);
  return compact.t > 0 || compact.m.length > 0 ? compact : null;
};

export const fetchAllConnectionsBotBranchesFromSource = async (
  dateStr: string,
  concurrency = 10,
): Promise<Record<string, ConnectionsBotCompactBranch>> => {
  const branches: Record<string, ConnectionsBotCompactBranch> = {};
  for (let i = 0; i < CONNECTIONS_BOT_BRANCH_STATES.length; i += concurrency) {
    const batch = CONNECTIONS_BOT_BRANCH_STATES.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async ({ guessNum, solvedKey }) => {
        const branch = await fetchConnectionsBotBranchFromSource(
          dateStr,
          guessNum,
          solvedKey,
        ).catch(() => null);
        return { key: branchStateKey(guessNum, solvedKey), branch };
      }),
    );
    for (const { key, branch } of results) {
      if (branch) {
        branches[key] = branch;
      }
    }
  }
  return branches;
};

export const buildCompactReportRow = (
  dateStr: string,
  summary: RawConnectionsBotSummary,
  metadata: RawConnectionsBotMetadata | null,
  branches: Record<string, ConnectionsBotCompactBranch>,
  updatedAt = new Date().toISOString(),
): D1ConnectionsBotReportRow => {
  const successCount = Number(summary.success ?? 0);
  const failureCount = Number(summary.failure ?? 0);
  const completeCount = Number(summary.complete ?? successCount + failureCount);
  const incompleteCount = Number(summary.incomplete ?? 0);
  const totalPlayers = Number(summary.totalPlayers ?? completeCount + incompleteCount);
  const winRate = completeCount > 0 ? successCount / completeCount : 0;
  const averageMistakes = Number(summary.averageMistakes ?? 0);

  const payload: ConnectionsBotReportPayload = {
    totalPlayers,
    completeCount,
    incompleteCount,
    successCount,
    failureCount,
    winRate,
    averageMistakes,
    averageCategories: Number(summary.averageCategories ?? 0),
    illogicalGuesses: Number(summary.illogicalGuesses ?? 0),
    categoryPercentiles: normalizePercentiles(
      summary.categoryPercentiles as Record<string, number | null | undefined> | undefined,
    ),
    mistakes: summary.mistakes ?? {},
    categories: summary.categories ?? {},
    categoriesFound: summary.categoriesFound ?? {},
    topMistakes: pruneTopMistakes(summary.mistakenGuesses),
    redHerringLabels: extractRedHerringLabels(metadata),
    branches,
  };

  return {
    print_date: dateStr,
    win_rate: winRate,
    average_mistakes: averageMistakes,
    branches_count: Object.keys(branches).length,
    report_json: JSON.stringify(payload),
    updated_at: updatedAt,
  };
};

export const formatConnectionsBotReport = (
  row: D1ConnectionsBotReportRow,
): ConnectionsBotSummary => {
  const parsed = JSON.parse(row.report_json) as Partial<ConnectionsBotReportPayload>;
  return {
    printDate: row.print_date,
    totalPlayers: Number(parsed.totalPlayers ?? 0),
    completeCount: Number(parsed.completeCount ?? 0),
    incompleteCount: Number(parsed.incompleteCount ?? 0),
    successCount: Number(parsed.successCount ?? 0),
    failureCount: Number(parsed.failureCount ?? 0),
    winRate: Number(parsed.winRate ?? row.win_rate ?? 0),
    averageMistakes: Number(parsed.averageMistakes ?? row.average_mistakes ?? 0),
    averageCategories: Number(parsed.averageCategories ?? 0),
    illogicalGuesses: Number(parsed.illogicalGuesses ?? 0),
    categoryPercentiles: normalizePercentiles(
      parsed.categoryPercentiles as Record<string, number | null | undefined> | undefined,
    ),
    mistakes: parsed.mistakes ?? {},
    categories: parsed.categories ?? {},
    categoriesFound: parsed.categoriesFound ?? {},
    topMistakes: parsed.topMistakes ?? {},
    redHerringLabels: parsed.redHerringLabels ?? {},
    branches: parsed.branches ?? {},
    branchesCount: row.branches_count,
    updatedAt: row.updated_at,
  };
};

export const saveConnectionsBotReport = async (
  db: D1Database,
  row: D1ConnectionsBotReportRow,
): Promise<void> => {
  await db
    .prepare(
      `INSERT OR REPLACE INTO connections_bot_reports (
        print_date,
        win_rate,
        average_mistakes,
        branches_count,
        report_json,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.print_date,
      row.win_rate,
      row.average_mistakes,
      row.branches_count,
      row.report_json,
      row.updated_at,
    )
    .run();
};

export const getConnectionsBotReportRow = async (
  db: D1Database,
  dateStr: string,
): Promise<D1ConnectionsBotReportRow | null> => {
  const res = await db
    .prepare("SELECT * FROM connections_bot_reports WHERE print_date = ?")
    .bind(dateStr)
    .run<D1ConnectionsBotReportRow>();
  return res.results[0] ?? null;
};

export const mergeConnectionsBotBranch = async (
  db: D1Database,
  row: D1ConnectionsBotReportRow,
  guessNum: number,
  solvedKey: string,
  branch: ConnectionsBotCompactBranch,
  updatedAt = new Date().toISOString(),
): Promise<D1ConnectionsBotReportRow> => {
  const parsed = JSON.parse(row.report_json) as ConnectionsBotReportPayload;
  const nextBranches: Record<string, ConnectionsBotCompactBranch> = {
    ...parsed.branches,
    [branchStateKey(guessNum, solvedKey)]: branch,
  };
  const nextPayload: ConnectionsBotReportPayload = {
    ...parsed,
    branches: nextBranches,
  };
  const nextRow: D1ConnectionsBotReportRow = {
    ...row,
    branches_count: Object.keys(nextBranches).length,
    report_json: JSON.stringify(nextPayload),
    updated_at: updatedAt,
  };
  await saveConnectionsBotReport(db, nextRow);
  return nextRow;
};

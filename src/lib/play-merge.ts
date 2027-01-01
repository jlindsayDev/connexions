import {
  type D1UserPlayRow,
  type GameId,
  type PlayRecord,
  type PlayState,
  PuzzleStatus,
} from "../types.ts";

export const VALID_GAME_IDS = new Set<GameId>([
  "daily-connections",
  "daily-four-by-three",
  "weekly-connections",
  "daily-wordle",
  "weekly-wordle",
]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const statusRank = (status: PuzzleStatus): number => {
  switch (status) {
    case PuzzleStatus.Completed:
      return 3;
    case PuzzleStatus.InProgress:
      return 2;
    case PuzzleStatus.NotAttempted:
      return 1;
    default:
      return 0;
  }
};

export const playRecordTimestamp = (record: PlayRecord): number => {
  const raw = record.completed_at ?? record.started_at;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * Deterministically merges two PlayRecords for the same (game_id, print_date).
 * Prefers the more progressed record (Completed > InProgress > NotAttempted),
 * then win state / higher score / more attempts, and breaks ties by newer timestamp.
 */
export const mergePlayRecords = <TState extends PlayState = PlayState>(
  local: PlayRecord<TState>,
  remote: PlayRecord<TState>,
): PlayRecord<TState> => {
  const localRank = statusRank(local.status);
  const remoteRank = statusRank(remote.status);
  if (localRank !== remoteRank) {
    return localRank > remoteRank ? local : remote;
  }

  if (local.status === PuzzleStatus.Completed && remote.status === PuzzleStatus.Completed) {
    if (local.won !== remote.won) {
      return local.won ? local : remote;
    }
    if (local.score !== remote.score) {
      return local.score > remote.score ? local : remote;
    }
    if (local.attempts !== remote.attempts) {
      return local.attempts > remote.attempts ? local : remote;
    }
  } else {
    if (local.attempts !== remote.attempts) {
      return local.attempts > remote.attempts ? local : remote;
    }
    if (local.score !== remote.score) {
      return local.score > remote.score ? local : remote;
    }
  }

  return playRecordTimestamp(remote) > playRecordTimestamp(local) ? remote : local;
};

export const isValidGameId = (value: unknown): value is GameId =>
  typeof value === "string" && VALID_GAME_IDS.has(value as GameId);

export const isValidPlayRecord = (value: unknown): value is PlayRecord => {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (!isValidGameId(record.game_id)) return false;
  if (typeof record.print_date !== "string" || !ISO_DATE_RE.test(record.print_date)) return false;
  if (typeof record.status !== "number" || !Number.isInteger(record.status)) return false;
  if (typeof record.won !== "boolean") return false;
  if (typeof record.attempts !== "number" || !Number.isFinite(record.attempts)) return false;
  if (typeof record.score !== "number" || !Number.isFinite(record.score)) return false;
  if (typeof record.max_score !== "number" || !Number.isFinite(record.max_score)) return false;
  if (typeof record.started_at !== "string" || record.started_at.length > 64) return false;
  if (
    record.completed_at !== null &&
    (typeof record.completed_at !== "string" || record.completed_at.length > 64)
  ) {
    return false;
  }
  if (!record.state || typeof record.state !== "object") return false;
  return true;
};

export const rowToPlayRecord = (row: D1UserPlayRow): PlayRecord => ({
  game_id: row.game_id,
  print_date: row.print_date,
  status: row.status,
  won: row.won === 1,
  attempts: row.attempts,
  score: row.score,
  max_score: row.max_score,
  started_at: row.started_at,
  completed_at: row.completed_at,
  state: JSON.parse(row.state_json) as PlayState,
});

export const playRecordEqual = (a: PlayRecord, b: PlayRecord): boolean =>
  a.status === b.status &&
  a.won === b.won &&
  a.attempts === b.attempts &&
  a.score === b.score &&
  a.max_score === b.max_score &&
  JSON.stringify(a.state) === JSON.stringify(b.state);

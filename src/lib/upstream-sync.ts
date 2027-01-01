import {
  type ConnectionsPlayState,
  type PlayRecord,
  type Puzzle,
  PuzzleStatus,
  type WordlePlayState,
  type WordlePuzzle,
} from "../types.ts";
import { fromBase64 } from "./utils.ts";

const EXT_ORIGIN = fromBase64("aHR0cHM6Ly93d3cubnl0aW1lcy5jb20=");
const EXT_STATE_URL = fromBase64("aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vc3ZjL2dhbWVzL3N0YXRl");
const EXT_WORDLE_REF = fromBase64(
  "aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vZ2FtZXMvd29yZGxlL2luZGV4Lmh0bWw=",
);
const EXT_CONNECTIONS_REF = fromBase64("aHR0cHM6Ly93d3cubnl0aW1lcy5jb20vZ2FtZXMvY29ubmVjdGlvbnM=");
const EXT_COOKIE_KEY = fromBase64("TllULVM=");
const EXT_SCHEMA_VERSION = "0.53.1";

const TOKEN_VALUE_RE = /^[A-Za-z0-9^._~+/=-]{16,4096}$/;

export interface UpstreamVerifyResult {
  valid: boolean;
  externalUserId: string | null;
  refreshedToken?: string;
  error?: string;
}

export interface UpstreamPullResult<TState> {
  play: PlayRecord<TState> | null;
  authExpired: boolean;
  refreshedToken?: string;
}

export interface UpstreamPushResult {
  ok: boolean;
  authExpired: boolean;
  status: number;
  refreshedToken?: string;
  error?: string;
}

export interface UpstreamSerializeOptions {
  timestamp?: number;
  externalUserId?: string | null;
}

interface UpstreamWordleGameData {
  boardState?: string[];
  currentRowIndex?: number;
  hardMode?: boolean;
  isPlayingArchive?: boolean;
  status?: "IN_PROGRESS" | "WIN" | "FAIL";
}

interface UpstreamConnectionsCard {
  level: number;
  position: number;
}

interface UpstreamConnectionsGuess {
  cards: UpstreamConnectionsCard[];
  correct: boolean;
}

interface UpstreamConnectionsSolvedCategory {
  cards: UpstreamConnectionsCard[];
  level: number;
  orderSolved: number;
}

interface UpstreamConnectionsGameData {
  guesses?: UpstreamConnectionsGuess[];
  isPlayingArchive?: boolean;
  mistakes?: number;
  puzzleComplete?: boolean;
  puzzleWon?: boolean;
  solvedCategories?: UpstreamConnectionsSolvedCategory[];
}

interface UpstreamStateEnvelope<TData> {
  game?: string;
  puzzle_id?: string | number;
  print_date?: string;
  timestamp?: number;
  schema_version?: string;
  user_id?: string | number;
  game_data?: TData;
}

interface UpstreamPostResponse {
  version?: string;
  player?: Record<string, unknown> | null;
}

const buildHeaders = (token: string, referer: string, saveTrigger?: string): HeadersInit => {
  const headers: Record<string, string> = {
    Cookie: `${EXT_COOKIE_KEY}=${token}`,
    Origin: EXT_ORIGIN,
    Referer: referer,
  };
  if (saveTrigger) {
    headers["Content-Type"] = "application/json";
    headers["x-games-client-time"] = new Date().toISOString();
    headers["x-games-save-trigger"] = saveTrigger;
    headers["x-games-user-type"] = "regi";
  }
  return headers;
};

const parseNumericUserId = (externalUserId?: string | null): number | undefined => {
  if (!externalUserId) return undefined;
  const parsed = Number.parseInt(externalUserId, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const isArchivePrintDate = (printDate: string): boolean => {
  try {
    const todayEastern = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    return /^\d{4}-\d{2}-\d{2}$/.test(todayEastern) && printDate < todayEastern;
  } catch {
    return false;
  }
};

export const extractRotatedToken = (headers: Headers, currentToken: string): string | undefined => {
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie") ?? ""]
        : [];

  const prefix = `${EXT_COOKIE_KEY}=`;
  for (const cookieHeader of setCookies) {
    const idx = cookieHeader.indexOf(prefix);
    if (idx < 0) continue;
    const rest = cookieHeader.slice(idx + prefix.length);
    const semiIdx = rest.indexOf(";");
    const value = (semiIdx >= 0 ? rest.slice(0, semiIdx) : rest).trim();
    if (value && value !== currentToken && TOKEN_VALUE_RE.test(value)) {
      return value;
    }
  }
  return undefined;
};

/**
 * Extracts the upstream session token from either a raw token value or a full Cookie header string.
 */
export const extractUpstreamToken = (rawInput: string): string | null => {
  const trimmed = rawInput.trim().replace(/^cookie:\s*/i, "");
  if (!trimmed) return null;

  const keyPrefix = `${EXT_COOKIE_KEY}=`;
  const keyIdx = trimmed.indexOf(keyPrefix);
  let candidate: string;
  if (keyIdx >= 0) {
    const rest = trimmed.slice(keyIdx + keyPrefix.length);
    const semiIdx = rest.indexOf(";");
    candidate = (semiIdx >= 0 ? rest.slice(0, semiIdx) : rest).trim();
  } else {
    candidate = trimmed;
  }

  candidate = candidate.replace(/^["']|["']$/g, "");
  if (!TOKEN_VALUE_RE.test(candidate)) {
    return null;
  }
  return candidate;
};

export const verifyUpstreamToken = async (token: string): Promise<UpstreamVerifyResult> => {
  try {
    const response = await fetch(`${EXT_STATE_URL}/wordleV2/latest?puzzle_id=1`, {
      method: "GET",
      headers: buildHeaders(token, EXT_WORDLE_REF),
    });

    if (response.status === 401 || response.status === 403) {
      return {
        valid: false,
        externalUserId: null,
        error: "Session token was rejected or has expired.",
      };
    }

    const refreshedToken = extractRotatedToken(response.headers, token);
    const body = (await response.json().catch(() => null)) as { user_id?: string | number } | null;
    if (
      (response.status === 200 || response.status === 404) &&
      body &&
      (typeof body.user_id === "number" ||
        (typeof body.user_id === "string" && body.user_id.length > 0))
    ) {
      return {
        valid: true,
        externalUserId: String(body.user_id),
        ...(refreshedToken ? { refreshedToken } : {}),
      };
    }

    return {
      valid: false,
      externalUserId: null,
      error: `Unexpected verification response (HTTP ${response.status}).`,
    };
  } catch (err) {
    return {
      valid: false,
      externalUserId: null,
      error: err instanceof Error ? err.message : "Failed to reach external sync endpoint.",
    };
  }
};

const fetchRemoteStateTimestamp = async (
  token: string,
  game: "wordleV2" | "connections",
  puzzleId: string,
  referer: string,
): Promise<{ timestamp: number | null; refreshedToken?: string }> => {
  const response = await fetch(
    `${EXT_STATE_URL}/${game}/latest?puzzle_id=${encodeURIComponent(puzzleId)}`,
    {
      method: "GET",
      headers: buildHeaders(token, referer),
    },
  );
  const refreshedToken = extractRotatedToken(response.headers, token);
  if (!response.ok) {
    return { timestamp: null, ...(refreshedToken ? { refreshedToken } : {}) };
  }
  const envelope = (await response.json().catch(() => null)) as { timestamp?: unknown } | null;
  const ts =
    typeof envelope?.timestamp === "number" && Number.isFinite(envelope.timestamp)
      ? Math.floor(envelope.timestamp)
      : null;
  return { timestamp: ts, ...(refreshedToken ? { refreshedToken } : {}) };
};

const postUpstreamState = async <TData>(
  token: string,
  game: "wordleV2" | "connections",
  puzzleId: string,
  referer: string,
  saveTrigger: string,
  payload: UpstreamStateEnvelope<TData>,
): Promise<UpstreamPushResult> => {
  let activeToken = token;
  let latestRotated: string | undefined;

  const sendOnce = async (body: UpstreamStateEnvelope<TData>) => {
    const response = await fetch(EXT_STATE_URL, {
      method: "POST",
      headers: buildHeaders(activeToken, referer, saveTrigger),
      body: JSON.stringify(body),
    });
    const rotated = extractRotatedToken(response.headers, activeToken);
    if (rotated) {
      activeToken = rotated;
      latestRotated = rotated;
    }
    const parsed = (await response.json().catch(() => null)) as UpstreamPostResponse | null;
    return { response, parsed };
  };

  const first = await sendOnce(payload);
  if (first.response.status === 401 || first.response.status === 403) {
    return {
      ok: false,
      authExpired: true,
      status: first.response.status,
      error: "Session expired",
    };
  }

  // The upstream endpoint silently discards writes whose timestamp is <= the stored
  // puzzle timestamp, returning HTTP 201 with {"version":"1","player":null}.
  // When that happens (e.g. rapid guesses in the same second or clock skew), read the
  // remote timestamp and retry once with a strictly greater timestamp.
  if (first.response.ok && first.parsed !== null && first.parsed.player === null) {
    const remote = await fetchRemoteStateTimestamp(activeToken, game, puzzleId, referer);
    if (remote.refreshedToken) {
      activeToken = remote.refreshedToken;
      latestRotated = remote.refreshedToken;
    }
    const baseTs = payload.timestamp ?? Math.floor(Date.now() / 1000);
    const retryTs = Math.max(
      Math.floor(Date.now() / 1000) + 1,
      baseTs + 1,
      remote.timestamp !== null ? remote.timestamp + 1 : 0,
    );
    const retry = await sendOnce({ ...payload, timestamp: retryTs });
    if (retry.response.status === 401 || retry.response.status === 403) {
      return {
        ok: false,
        authExpired: true,
        status: retry.response.status,
        error: "Session expired",
      };
    }
    const accepted = retry.response.ok && retry.parsed?.player !== null;
    return {
      ok: accepted,
      authExpired: false,
      status: retry.response.status,
      ...(latestRotated ? { refreshedToken: latestRotated } : {}),
      ...(accepted
        ? {}
        : {
            error: retry.response.ok
              ? "External sync rejected stale state update."
              : `External sync returned HTTP ${retry.response.status}`,
          }),
    };
  }

  return {
    ok: first.response.ok,
    authExpired: false,
    status: first.response.status,
    ...(latestRotated ? { refreshedToken: latestRotated } : {}),
    ...(first.response.ok ? {} : { error: `External sync returned HTTP ${first.response.status}` }),
  };
};

export const deserializeUpstreamWordleState = (
  envelope: UpstreamStateEnvelope<UpstreamWordleGameData>,
  puzzle: WordlePuzzle,
): PlayRecord<WordlePlayState> | null => {
  const data = envelope.game_data;
  if (!data || !Array.isArray(data.boardState)) return null;

  const guesses = data.boardState
    .map((word) => (typeof word === "string" ? word.trim().toUpperCase() : ""))
    .filter((word) => /^[A-Z]{5}$/.test(word))
    .slice(0, 6);

  if (guesses.length === 0) return null;

  const solution = fromBase64(puzzle.solution).trim().toUpperCase();
  const won = data.status === "WIN" || guesses.includes(solution);
  const completed = won || data.status === "FAIL" || guesses.length >= 6;
  const tsIso =
    typeof envelope.timestamp === "number" && Number.isFinite(envelope.timestamp)
      ? new Date(envelope.timestamp * 1000).toISOString()
      : new Date().toISOString();

  return {
    game_id: "daily-wordle",
    print_date: puzzle.printDate,
    status: completed ? PuzzleStatus.Completed : PuzzleStatus.InProgress,
    won,
    attempts: guesses.length,
    score: won ? Math.max(1, 7 - guesses.length) : 0,
    max_score: 6,
    started_at: tsIso,
    completed_at: completed ? tsIso : null,
    state: {
      guesses,
      won,
      hardMode: Boolean(data.hardMode),
    },
  };
};

export const serializeUpstreamWordleState = (
  puzzle: WordlePuzzle,
  play: PlayRecord<WordlePlayState>,
  options?: UpstreamSerializeOptions,
): UpstreamStateEnvelope<UpstreamWordleGameData> => {
  const cleanGuesses = (play.state.guesses ?? [])
    .map((word) => word.trim().toLowerCase())
    .filter((word) => /^[a-z]{5}$/.test(word))
    .slice(0, 6);

  const boardState = Array.from({ length: 6 }, (_, idx) => cleanGuesses[idx] ?? "");
  const status: "IN_PROGRESS" | "WIN" | "FAIL" =
    play.status === PuzzleStatus.Completed ? (play.won ? "WIN" : "FAIL") : "IN_PROGRESS";
  const userId = parseNumericUserId(options?.externalUserId);

  return {
    game: "wordleV2",
    puzzle_id: String(puzzle.id),
    print_date: puzzle.printDate,
    timestamp: options?.timestamp ?? Math.floor(Date.now() / 1000),
    schema_version: EXT_SCHEMA_VERSION,
    ...(userId !== undefined ? { user_id: userId } : {}),
    game_data: {
      boardState,
      currentRowIndex: cleanGuesses.length,
      hardMode: Boolean(play.state.hardMode),
      isPlayingArchive: isArchivePrintDate(puzzle.printDate),
      status,
    },
  };
};

export const fetchUpstreamWordlePlay = async (
  token: string,
  puzzle: WordlePuzzle,
): Promise<UpstreamPullResult<WordlePlayState>> => {
  const response = await fetch(
    `${EXT_STATE_URL}/wordleV2/latest?puzzle_id=${encodeURIComponent(String(puzzle.id))}`,
    {
      method: "GET",
      headers: buildHeaders(token, EXT_WORDLE_REF),
    },
  );

  if (response.status === 401 || response.status === 403) {
    return { play: null, authExpired: true };
  }
  const refreshedToken = extractRotatedToken(response.headers, token);
  if (response.status === 404 || !response.ok) {
    return { play: null, authExpired: false, ...(refreshedToken ? { refreshedToken } : {}) };
  }

  const envelope = (await response.json()) as UpstreamStateEnvelope<UpstreamWordleGameData>;
  return {
    play: deserializeUpstreamWordleState(envelope, puzzle),
    authExpired: false,
    ...(refreshedToken ? { refreshedToken } : {}),
  };
};

export const pushUpstreamWordlePlay = async (
  token: string,
  puzzle: WordlePuzzle,
  play: PlayRecord<WordlePlayState>,
  externalUserId?: string | null,
): Promise<UpstreamPushResult> => {
  const payload = serializeUpstreamWordleState(puzzle, play, { externalUserId });
  return postUpstreamState(
    token,
    "wordleV2",
    String(puzzle.id),
    EXT_WORDLE_REF,
    "wordle/game/EVALUATE_ROW",
    payload,
  );
};

export const deserializeUpstreamConnectionsState = (
  envelope: UpstreamStateEnvelope<UpstreamConnectionsGameData>,
  puzzle: Puzzle,
): PlayRecord<ConnectionsPlayState> | null => {
  const data = envelope.game_data;
  if (!data) return null;

  const rawGuesses = Array.isArray(data.guesses) ? data.guesses : [];
  const rawSolved = Array.isArray(data.solvedCategories) ? data.solvedCategories : [];

  if (rawGuesses.length === 0 && rawSolved.length === 0) return null;

  const guesses: string[] = [];
  for (const g of rawGuesses) {
    if (!Array.isArray(g.cards) || g.cards.length === 0) continue;
    const positions = g.cards
      .map((card) => card.position)
      .filter((pos): pos is number => typeof pos === "number" && Number.isInteger(pos))
      .toSorted((a, b) => a - b);
    if (positions.length > 0) {
      guesses.push(positions.join(","));
    }
  }

  const solvedDifficulties = rawSolved
    .filter(
      (cat) =>
        typeof cat.level === "number" &&
        Number.isInteger(cat.level) &&
        cat.level >= 0 &&
        cat.level < puzzle.categories.length,
    )
    .toSorted((a, b) => (a.orderSolved ?? 0) - (b.orderSolved ?? 0))
    .map((cat) => cat.level);

  const uniqueSolved = [...new Set(solvedDifficulties)];
  const mistakes =
    typeof data.mistakes === "number" && Number.isFinite(data.mistakes)
      ? Math.max(0, data.mistakes)
      : rawGuesses.filter((g) => !g.correct).length;

  const allSolved = uniqueSolved.length >= puzzle.categories.length;
  const completed = Boolean(data.puzzleComplete) || allSolved;
  const won = Boolean(data.puzzleWon) || (allSolved && mistakes < 4);
  const tsIso =
    typeof envelope.timestamp === "number" && Number.isFinite(envelope.timestamp)
      ? new Date(envelope.timestamp * 1000).toISOString()
      : new Date().toISOString();

  return {
    game_id: "daily-connections",
    print_date: puzzle.printDate,
    status: completed ? PuzzleStatus.Completed : PuzzleStatus.InProgress,
    won,
    attempts: guesses.length,
    score: uniqueSolved.length,
    max_score: puzzle.categories.length,
    started_at: tsIso,
    completed_at: completed ? tsIso : null,
    state: {
      guesses,
      solvedDifficulties: uniqueSolved,
      mistakes,
    },
  };
};

export const serializeUpstreamConnectionsState = (
  puzzle: Puzzle,
  play: PlayRecord<ConnectionsPlayState>,
  options?: UpstreamSerializeOptions,
): UpstreamStateEnvelope<UpstreamConnectionsGameData> => {
  const positionToLevel = new Map<number, number>();
  const categoryByLevel = new Map<number, { level: number; position: number }[]>();

  for (const cat of puzzle.categories) {
    const cards = cat.cards
      .map((c) => ({ level: cat.difficulty, position: c.position }))
      .toSorted((a, b) => a.position - b.position);
    categoryByLevel.set(cat.difficulty, cards);
    for (const c of cat.cards) {
      positionToLevel.set(c.position, cat.difficulty);
    }
  }

  const guesses: UpstreamConnectionsGuess[] = [];
  for (const guessStr of play.state.guesses ?? []) {
    const positions = guessStr
      .split(",")
      .map((part) => Number.parseInt(part.trim(), 10))
      .filter((n) => !Number.isNaN(n))
      .toSorted((a, b) => a - b);
    if (positions.length === 0) continue;

    const cards: UpstreamConnectionsCard[] = positions.map((position) => ({
      level: positionToLevel.get(position) ?? 0,
      position,
    }));
    const firstLevel = cards[0].level;
    const correct =
      cards.length === (puzzle.categories[0]?.cards.length ?? 4) &&
      cards.every((c) => c.level === firstLevel);
    guesses.push({ cards, correct });
  }

  const uniqueSolved = [...new Set(play.state.solvedDifficulties ?? [])];
  const solvedCategories: UpstreamConnectionsSolvedCategory[] = uniqueSolved
    .map((level, idx) => {
      const cards = categoryByLevel.get(level);
      if (!cards) return null;
      return {
        cards,
        level,
        orderSolved: idx + 1,
      };
    })
    .filter((entry): entry is UpstreamConnectionsSolvedCategory => entry !== null);

  const mistakes = Math.min(4, Math.max(0, play.state.mistakes ?? 0));
  const allSolved = solvedCategories.length >= puzzle.categories.length;
  const puzzleComplete = play.status === PuzzleStatus.Completed || allSolved || mistakes >= 4;
  const puzzleWon = allSolved && mistakes < 4;
  const userId = parseNumericUserId(options?.externalUserId);

  return {
    game: "connections",
    puzzle_id: String(puzzle.sourceId),
    print_date: puzzle.printDate,
    timestamp: options?.timestamp ?? Math.floor(Date.now() / 1000),
    schema_version: EXT_SCHEMA_VERSION,
    ...(userId !== undefined ? { user_id: userId } : {}),
    game_data: {
      guesses,
      isPlayingArchive: isArchivePrintDate(puzzle.printDate),
      mistakes,
      puzzleComplete,
      puzzleWon,
      solvedCategories,
    },
  };
};

export const fetchUpstreamConnectionsPlay = async (
  token: string,
  puzzle: Puzzle,
): Promise<UpstreamPullResult<ConnectionsPlayState>> => {
  const response = await fetch(
    `${EXT_STATE_URL}/connections/latest?puzzle_id=${encodeURIComponent(String(puzzle.sourceId))}`,
    {
      method: "GET",
      headers: buildHeaders(token, EXT_CONNECTIONS_REF),
    },
  );

  if (response.status === 401 || response.status === 403) {
    return { play: null, authExpired: true };
  }
  const refreshedToken = extractRotatedToken(response.headers, token);
  if (response.status === 404 || !response.ok) {
    return { play: null, authExpired: false, ...(refreshedToken ? { refreshedToken } : {}) };
  }

  const envelope = (await response.json()) as UpstreamStateEnvelope<UpstreamConnectionsGameData>;
  return {
    play: deserializeUpstreamConnectionsState(envelope, puzzle),
    authExpired: false,
    ...(refreshedToken ? { refreshedToken } : {}),
  };
};

export const pushUpstreamConnectionsPlay = async (
  token: string,
  puzzle: Puzzle,
  play: PlayRecord<ConnectionsPlayState>,
  externalUserId?: string | null,
): Promise<UpstreamPushResult> => {
  const payload = serializeUpstreamConnectionsState(puzzle, play, { externalUserId });
  return postUpstreamState(
    token,
    "connections",
    String(puzzle.sourceId),
    EXT_CONNECTIONS_REF,
    "game/makeGuess",
    payload,
  );
};

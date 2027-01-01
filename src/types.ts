export enum PuzzleStatus {
  NotAttempted = 0,
  InProgress = 1,
  Completed = 2,
  Broken = -1,
}

export type GameId =
  | "daily-connections"
  | "daily-four-by-three"
  | "weekly-connections"
  | "daily-wordle"
  | "weekly-wordle";

export type GameCadence = "daily" | "weekly";

export type GameLifecycleState = "idle" | "loading" | "playing" | "completed" | "error";

export interface GameDefinition {
  id: GameId;
  label: string;
  cadence: GameCadence;
  tagName: string;
  description: string;
}

export interface DayStatusInfo {
  status: PuzzleStatus;
  score?: number;
  maxScore?: number;
  won?: boolean;
}

export type DayStatusMap = Record<string, DayStatusInfo>;

export interface DateSelectDetail {
  date: string;
}

export interface GameProgressDetail {
  gameId: GameId;
  date: string;
  status: PuzzleStatus;
  score?: number;
  maxScore?: number;
  won?: boolean;
}

export type ConnectionsDifficulty = "easy" | "normal" | "hard";

export interface ConnectionsPlayState {
  /** Sorted comma-separated card positions (0-based) for each submitted guess. */
  guesses: string[];
  /** Solved category difficulty tiers (0 = Yellow .. 3 = Purple) in solve order. */
  solvedDifficulties: number[];
  mistakes: number;
  difficulty?: ConnectionsDifficulty;
  /** Legacy pre-v4 fields retained only until auto-migrated on first puzzle load. */
  guessPositions?: string[];
  solvedCategoryIds?: number[];
  legacyIdGuesses?: string[];
}

export interface FourByThreePlayState {
  guesses: string[];
  solvedCategoryIds: number[];
  mistakes: number;
}

export interface WordleInOneRoundAttempt {
  start: string;
  guess: string | null;
  solved: boolean;
}

export interface WordlePlayState {
  guesses: string[];
  won: boolean;
  hardMode?: boolean;
}

export interface WordleInOnePlayState {
  currentRound: number;
  rounds: WordleInOneRoundAttempt[];
}

export type PlayState =
  | ConnectionsPlayState
  | FourByThreePlayState
  | WordlePlayState
  | WordleInOnePlayState;

export interface PlayRecord<TState = PlayState> {
  game_id: GameId;
  print_date: string;
  status: PuzzleStatus;
  won: boolean;
  attempts: number;
  score: number;
  max_score: number;
  started_at: string;
  completed_at: string | null;
  state: TState;
}

export interface GameStatsSummary {
  played: number;
  completed: number;
  won: number;
  winRate: number;
}

export interface RawSourceCard {
  position: number;
  content: string;
}

export interface RawSourceCategory {
  title: string;
  cards: RawSourceCard[];
}

export interface RawSourcePuzzle {
  id: number | string;
  editor: string;
  print_date: string;
  categories: RawSourceCategory[];
}

export interface RawBonusWeekEntry {
  game: string;
  variant: string;
  title: string;
  id: number;
  slug: string;
}

export interface RawBonusWeekResponse {
  bonus_puzzles_week?: {
    drop_date: string;
    prev_drop?: string;
    next_drop?: string;
    week_in_month?: number;
    puzzles: RawBonusWeekEntry[];
  };
}

export interface RawWordleInOneRound {
  start: string;
  solution: string;
}

export interface RawWordleInOneResponse {
  status: string;
  id: number;
  slug: string;
  title: string;
  tagline: string;
  print_date: string;
  editor: string;
  rounds: RawWordleInOneRound[];
}

export interface WordleInOneRound {
  start: string;
  solution: string;
}

export interface RawWordleResponse {
  id: number;
  solution: string;
  print_date: string;
  days_since_launch?: number;
  editor?: string;
}

export interface WordlePuzzle {
  id: number;
  printDate: string;
  daysSinceLaunch: number | null;
  author: string;
  solution: string;
}

export interface WordleInOnePuzzle {
  id: number;
  slug: string;
  printDate: string;
  title: string;
  tagline: string;
  author: string;
  rounds: WordleInOneRound[];
}

export interface FourByThreeDefinition {
  hubDefinition: string;
  firstWordDefinition: string;
  secondWordDefinition: string;
}

export interface RawFourByThreeDecoded {
  a?: string;
  e?: string;
  s: string;
  c: [string, string, string][];
  definitions?: FourByThreeDefinition[];
}

export interface RawFourByThreePuzzleResponse {
  ok: boolean;
  encodedPuzzle: string | null;
}

export interface RawFourByThreeCategoryOrderResponse {
  ok: boolean;
  n?: number;
  order?: number[];
}

export interface FourByThreeCategory {
  id: number;
  difficulty: number;
  title: string;
  words: [string, string];
  definitions?: FourByThreeDefinition;
}

export interface FourByThreePuzzle {
  printDate: string;
  author: string;
  hubWord: string;
  categories: FourByThreeCategory[];
  communitySolves?: number;
}

export interface D1GamePuzzleRow {
  game: string;
  print_date: string;
  slug: string;
  payload: string;
}

export interface Card {
  position: number;
  content: string;
}

export interface Category {
  difficulty: number;
  title: string;
  cards: Card[];
}

export interface Puzzle {
  printDate: string;
  sourceId: number;
  author: string;
  categories: Category[];
}

export type ArchiveTarget =
  | "connections"
  | "wordle"
  | "four-by-three"
  | "connections-3x3"
  | "wordle-in-one"
  | "connections-bot";

export interface RawConnectionsBotCategoryPercentiles {
  yellow?: number;
  green?: number;
  blue?: number;
  purple?: number;
  win?: number;
}

export interface RawConnectionsBotSummary {
  success?: number;
  failure?: number;
  complete?: number;
  incomplete?: number;
  totalPlayers?: number;
  illogicalGuesses?: number;
  mistakes?: Record<string, number>;
  averageMistakes?: number;
  categories?: Record<string, number>;
  categoryPercentiles?: RawConnectionsBotCategoryPercentiles;
  categoriesFound?: Record<string, number>;
  averageCategories?: number;
  mistakenGuesses?: Record<string, number>;
  [key: string]: unknown;
}

export interface RawConnectionsBotMetadata {
  guesses?: Record<string, string[]>;
  [key: string]: unknown;
}

/**
 * Pre-aggregated move tuple for a Connections Bot board state:
 * [code (sorted 4-letter card positions), players, wins]
 */
export type ConnectionsBotBranchMove = [code: string, players: number, wins: number];

/**
 * Compact pre-calculated move distribution for one (guessNum, solvedKey) state.
 * `t` is the exact total player count before tail pruning; `m` holds moves sorted
 * descending by player count.
 */
export interface ConnectionsBotCompactBranch {
  t: number;
  m: ConnectionsBotBranchMove[];
}

export interface ConnectionsBotCompactBranchResponse {
  printDate: string;
  guessNum: number;
  solvedKey: string;
  branch: ConnectionsBotCompactBranch;
  updatedAt: string;
}

export interface ConnectionsBotReportPayload {
  totalPlayers: number;
  completeCount: number;
  incompleteCount: number;
  successCount: number;
  failureCount: number;
  winRate: number;
  averageMistakes: number;
  averageCategories: number;
  illogicalGuesses: number;
  categoryPercentiles: RawConnectionsBotCategoryPercentiles;
  mistakes: Record<string, number>;
  categories: Record<string, number>;
  categoriesFound: Record<string, number>;
  topMistakes: Record<string, number>;
  redHerringLabels: Record<string, string[]>;
  branches: Record<string, ConnectionsBotCompactBranch>;
}

export interface ConnectionsBotSummary extends ConnectionsBotReportPayload {
  printDate: string;
  branchesCount: number;
  updatedAt: string;
}

export interface D1ConnectionsBotReportRow {
  print_date: string;
  win_rate: number;
  average_mistakes: number;
  branches_count: number;
  report_json: string;
  updated_at: string;
}

export interface SyncRequestBody {
  game: ArchiveTarget;
  date?: string;
  dates?: string[];
  includeBranches?: boolean;
  force?: boolean;
}

export interface SyncResultItem {
  game: ArchiveTarget;
  date: string;
  status: "archived" | "skipped" | "error";
  details?: string;
  error?: string;
}

export interface SyncResponse {
  ok: boolean;
  results: SyncResultItem[];
}

export type ExternalSyncState = "disconnected" | "connected" | "expired";

export interface PasskeySummary {
  credentialId: string;
  label: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string;
}

export interface ExternalSyncStatus {
  status: ExternalSyncState;
  externalUserId: string | null;
  verifiedAt: string | null;
}

export interface AuthUser {
  id: string;
  handle: string;
  createdAt: string;
  passkeys: PasskeySummary[];
  externalSync: ExternalSyncStatus;
}

export interface AuthSessionResponse {
  authenticated: boolean;
  user: AuthUser | null;
}

export interface PlaySyncResponse {
  plays: PlayRecord[];
  mergedCount: number;
}

export interface SinglePlaySyncResponse {
  play: PlayRecord | null;
  externalSynced?: boolean;
  externalStatus?: ExternalSyncState;
  externalError?: string;
}

export interface D1UserRow {
  id: string;
  handle: string;
  ext_token_enc: string | null;
  ext_user_id: string | null;
  ext_status: ExternalSyncState;
  ext_verified_at: string | null;
  created_at: string;
}

export interface D1UserPasskeyRow {
  credential_id: string;
  user_id: string;
  public_key: string;
  counter: number;
  transports: string;
  device_type: string;
  backed_up: number;
  label: string;
  created_at: string;
  last_used_at: string;
}

export interface D1UserSessionRow {
  token_hash: string;
  user_id: string;
  created_at: string;
  expires_at: string;
}

export interface D1AuthChallengeRow {
  challenge: string;
  kind: "register" | "login";
  user_id: string | null;
  handle: string | null;
  expires_at: string;
}

export interface D1UserPlayRow {
  user_id: string;
  game_id: GameId;
  print_date: string;
  status: PuzzleStatus;
  won: number;
  attempts: number;
  score: number;
  max_score: number;
  started_at: string;
  completed_at: string | null;
  state_json: string;
  updated_at: string;
}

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
  guesses: string[];
  solvedCategoryIds: number[];
  mistakes: number;
  difficulty?: ConnectionsDifficulty;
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

export type PlayState = ConnectionsPlayState | WordlePlayState | WordleInOnePlayState;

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

export interface ParsedCard {
  position: number;
  content: string;
}

export interface ParsedCategory {
  difficulty: number;
  title: string;
  cards: ParsedCard[];
}

export interface ParsedPuzzle {
  source_id: number | string;
  author: string;
  print_date: string;
  categories: ParsedCategory[];
}

export interface D1PuzzleRow {
  id: number;
  print_date: string;
  source_id: number;
  difficulty?: number | null;
  author: string;
}

export interface D1CategoryRow {
  id: number;
  puzzle_id: number;
  difficulty: number;
  title: string;
  hint_card_id: number | null;
}

export interface D1CardRow {
  id: number;
  category_id: number;
  position: number;
  content: string;
}

export interface D1BonusPuzzleRow {
  id: number;
  game: string;
  print_date: string;
  slug: string;
  payload: string;
}

export interface Card {
  id: number;
  categoryId: number;
  position: number;
  content: string;
}

export interface Category {
  id: number;
  puzzleId: number;
  hintCardId: number | null;
  difficulty: number;
  title: string;
  cards: Card[];
}

export interface Puzzle {
  id: number;
  printDate: string;
  sourceId: number;
  author: string;
  categories: Category[];
}

export interface StoredPuzzle {
  id: number;
  print_date: string;
  status: PuzzleStatus;
}

export interface StoredCategory {
  id: number;
  puzzle_id: number;
  difficulty: number;
  title: string;
}

export interface StoredCard {
  id: number;
  puzzle_id: number;
  category_id: number;
  position: number;
  content: string;
}

export interface StoredGuess {
  id: number;
  puzzle_id: number;
  category_id: number | null;
  guess: string;
}

export interface GameState {
  puzzle: StoredPuzzle;
  cards: StoredCard[];
  categories: StoredCategory[];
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
 * Compact tuple parsed from Connections Bot branchFrequency guesses-*.tsv:
 * [priorGuesses, nextGuess, nPlayers, success]
 */
export type ConnectionsBotBranchRow = [
  priorGuesses: string,
  nextGuess: string,
  nPlayers: number,
  success: number,
];

export interface ConnectionsBotBranch {
  printDate: string;
  guessNum: number;
  solvedKey: string;
  rowCount: number;
  rows: ConnectionsBotBranchRow[];
  updatedAt: string;
}

export interface ConnectionsBotSummary {
  printDate: string;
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
  mistakenGuesses: Record<string, number>;
  metadata: RawConnectionsBotMetadata | null;
  branchesCount: number;
  updatedAt: string;
}

export interface D1ConnectionsBotSummaryRow {
  print_date: string;
  total_players: number;
  complete_count: number;
  incomplete_count: number;
  success_count: number;
  failure_count: number;
  win_rate: number;
  average_mistakes: number;
  average_categories: number;
  illogical_guesses: number;
  yellow_percentile: number | null;
  green_percentile: number | null;
  blue_percentile: number | null;
  purple_percentile: number | null;
  win_percentile: number | null;
  mistakes_json: string;
  categories_json: string;
  categories_found_json: string;
  mistaken_guesses_json: string;
  metadata_json: string | null;
  raw_summary_json: string;
  branches_count: number;
  updated_at: string;
}

export interface D1ConnectionsBotBranchRow {
  print_date: string;
  guess_num: number;
  solved_key: string;
  row_count: number;
  rows_json: string;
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

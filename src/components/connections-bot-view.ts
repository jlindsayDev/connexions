import {
  css,
  html,
  LitElement,
  type PropertyDeclarations,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import { AsyncLoaderController, gameBaseStyles } from "../games/base.ts";
import { fetchConnectionsBotBranch, fetchConnectionsBotStats } from "../lib/client.ts";
import { fromBase64 } from "../lib/utils.ts";
import type {
  Card,
  Category,
  ConnectionsBotBranch,
  ConnectionsBotSummary,
  Puzzle as PuzzleData,
} from "../types.ts";

interface DecodedCard {
  card: Card;
  category: Category;
  word: string;
  letter: string;
}

interface TurnAnalysis {
  turnNumber: number;
  guessNum: number;
  solvedKey: string | null;
  cards: DecodedCard[];
  code: string;
  outcome: "solved" | "one-away" | "miss";
  solvedCategory: Category | null;
  redHerringLabel: string | null;
  sameGuessPct: number | null;
  winRateFromMove: number | null;
  topMove: {
    code: string;
    cards: DecodedCard[];
    pct: number;
    winRate: number;
    solvedCategory: Category | null;
  } | null;
}

interface AggregatedMove {
  code: string;
  players: number;
  wins: number;
}

interface LoadedBotReport {
  stats: ConnectionsBotSummary;
  branches: Map<string, ConnectionsBotBranch>;
}

const TIER_META = [
  { key: "yellow", name: "Yellow", label: "Straightforward" },
  { key: "green", name: "Green", label: "Moderate" },
  { key: "blue", name: "Blue", label: "Tricky" },
  { key: "purple", name: "Purple", label: "Devious" },
] as const;

const branchMapKey = (guessNum: number, solvedKey: string): string => `${guessNum}:${solvedKey}`;

const formatPercent = (ratio: number, decimals = 0): string => {
  const clamped = Math.max(0, Math.min(1, ratio));
  return `${(clamped * 100).toFixed(decimals)}%`;
};

const formatCount = (value: number): string => new Intl.NumberFormat().format(Math.round(value));

const formatOrdinal = (value: number): string => {
  const rounded = Math.round(value);
  const mod100 = rounded % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rounded}th`;
  switch (rounded % 10) {
    case 1:
      return `${rounded}st`;
    case 2:
      return `${rounded}nd`;
    case 3:
      return `${rounded}rd`;
    default:
      return `${rounded}th`;
  }
};

const computeDifficultyRating = (winRate: number): { score: string; label: string } => {
  const raw = Math.max(1, Math.min(5, 1 + (1 - winRate) * 6));
  const rounded = Math.round(raw * 10) / 10;
  let label = "Challenging";
  if (rounded < 1.8) label = "Very Easy";
  else if (rounded < 2.6) label = "Easy";
  else if (rounded < 3.5) label = "Moderate";
  else if (rounded < 4.3) label = "Tricky";
  return { score: rounded.toFixed(1), label };
};

const aggregateBranchMoves = (
  branch: ConnectionsBotBranch,
): { totalPlayers: number; byCode: Map<string, AggregatedMove>; ranked: AggregatedMove[] } => {
  let totalPlayers = 0;
  const byCode = new Map<string, AggregatedMove>();

  for (const [, nextGuess, nPlayers, success] of branch.rows) {
    totalPlayers += nPlayers;
    const existing = byCode.get(nextGuess);
    if (existing) {
      existing.players += nPlayers;
      existing.wins += success;
    } else {
      byCode.set(nextGuess, { code: nextGuess, players: nPlayers, wins: success });
    }
  }

  const ranked = Array.from(byCode.values()).toSorted((a, b) => b.players - a.players);
  return { totalPlayers, byCode, ranked };
};

export class ConnectionsBotView extends LitElement {
  static override properties: PropertyDeclarations = {
    date: { type: String },
    puzzle: { attribute: false },
    guesses: { attribute: false },
    solvedCategoryIds: { attribute: false },
    mistakes: { type: Number },
    revealSpoilers: { state: true },
  };

  declare date: string;
  declare puzzle: PuzzleData | null;
  declare guesses: string[];
  declare solvedCategoryIds: number[];
  declare mistakes: number;
  declare revealSpoilers: boolean;

  #loader = new AsyncLoaderController<LoadedBotReport>(this);
  #lastLoadedKey = "";

  static override styles = [
    gameBaseStyles,
    css`
      .bot-view {
        display: flex;
        flex-direction: column;
        gap: 1.5rem;
      }

      .bot-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 0.75rem;
        padding-bottom: 1rem;
        border-bottom: 1px solid var(--border-hairline);
      }

      .bot-heading {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
      }

      .bot-title {
        margin: 0;
        font-size: 1.25rem;
        font-weight: 800;
        letter-spacing: -0.02em;
        color: var(--text-primary);
      }

      .bot-subtitle {
        margin: 0;
        font-size: 0.84rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      .topbar-actions {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.5rem;
      }

      .spoiler-note {
        margin: -0.75rem 0 0;
        font-size: 0.82rem;
        color: var(--text-muted);
        line-height: 1.45;
      }

      .metrics-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 0.75rem;
      }

      .metric-card {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        padding: 0.875rem;
        border: 1px solid var(--border-hairline);
        border-radius: var(--radius-md);
        background: var(--bg-surface);
        font-variant-numeric: tabular-nums;
      }

      .metric-label {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--text-muted);
      }

      .metric-value {
        font-size: 1.35rem;
        font-weight: 800;
        letter-spacing: -0.02em;
        color: var(--text-primary);
        line-height: 1.15;
      }

      .metric-sub {
        font-size: 0.78rem;
        color: var(--text-muted);
        line-height: 1.3;
      }

      .section {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding-top: 1.25rem;
        border-top: 1px solid var(--border-hairline);
      }

      .section-header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 0.5rem;
      }

      .section-title {
        margin: 0;
        font-size: 0.95rem;
        font-weight: 700;
        color: var(--text-primary);
      }

      .section-caption {
        margin: 0;
        font-size: 0.8rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      .bar-list {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .dist-row {
        display: grid;
        grid-template-columns: 6.75rem minmax(0, 1fr) 4.25rem;
        align-items: center;
        gap: 0.75rem;
        font-size: 0.85rem;
        font-variant-numeric: tabular-nums;
      }

      .dist-label {
        color: var(--text-primary);
        font-weight: 500;
        display: flex;
        align-items: center;
        gap: 0.35rem;
      }

      .dist-row--you .dist-label,
      .dist-row--you .dist-pct {
        font-weight: 700;
      }

      .you-marker {
        font-size: 0.72rem;
        font-weight: 700;
        color: var(--status-success);
      }

      .bar-track {
        height: 1.125rem;
        border-radius: 4px;
        background: var(--bg-surface);
        border: 1px solid var(--border-hairline);
        overflow: hidden;
      }

      .bar-fill {
        height: 100%;
        border-radius: 3px;
        background: var(--text-muted);
        transition: width 240ms cubic-bezier(0.16, 1, 0.3, 1);
      }

      .bar-fill--you {
        background: var(--accent-bg);
      }

      .bar-fill--fail {
        background: var(--danger-text);
        opacity: 0.75;
      }

      .dist-pct {
        text-align: right;
        color: var(--text-primary);
        font-weight: 600;
      }

      .cat-list {
        display: flex;
        flex-direction: column;
        gap: 0.65rem;
      }

      .cat-row {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        padding: 0.75rem 0.875rem;
        border: 1px solid var(--border-hairline);
        border-radius: var(--radius-md);
        background: var(--bg-surface);
      }

      .cat-row-top {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.75rem;
        flex-wrap: wrap;
      }

      .cat-identity {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        min-width: 0;
      }

      .tier-swatch {
        width: 0.875rem;
        height: 0.875rem;
        border-radius: 3px;
        flex-shrink: 0;
        border: 1px solid rgba(0, 0, 0, 0.12);
      }

      .tier-0 {
        background: var(--tier-0-bg);
      }

      .tier-1 {
        background: var(--tier-1-bg);
      }

      .tier-2 {
        background: var(--tier-2-bg);
      }

      .tier-3 {
        background: var(--tier-3-bg);
      }

      .tier-hidden {
        background: var(--border-strong);
      }

      .cat-name {
        font-size: 0.88rem;
        font-weight: 700;
        color: var(--text-primary);
      }

      .cat-name--masked {
        color: var(--text-muted);
        font-weight: 500;
      }

      .cat-numbers {
        font-size: 0.84rem;
        font-weight: 700;
        color: var(--text-primary);
        font-variant-numeric: tabular-nums;
      }

      .cat-bar-track {
        height: 0.5rem;
        border-radius: 3px;
        background: var(--bg-canvas);
        border: 1px solid var(--border-hairline);
        overflow: hidden;
      }

      .cat-bar-fill {
        height: 100%;
        border-radius: 2px;
      }

      .cat-meta {
        font-size: 0.78rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      .herring-list,
      .turn-list {
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
      }

      .herring-row,
      .turn-row {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        padding: 0.75rem 0.875rem;
        border: 1px solid var(--border-hairline);
        border-radius: var(--radius-md);
        background: var(--bg-surface);
      }

      .row-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        flex-wrap: wrap;
      }

      .dots-and-words {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.5rem;
        min-width: 0;
      }

      .square-group {
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        flex-shrink: 0;
      }

      .mini-square {
        width: 0.75rem;
        height: 0.75rem;
        border-radius: 2px;
        border: 1px solid rgba(0, 0, 0, 0.12);
      }

      .word-list {
        font-size: 0.84rem;
        font-weight: 700;
        color: var(--text-primary);
        letter-spacing: 0.01em;
      }

      .row-stat {
        font-size: 0.82rem;
        font-weight: 700;
        color: var(--text-primary);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }

      .row-detail {
        font-size: 0.8rem;
        color: var(--text-muted);
        line-height: 1.4;
        font-variant-numeric: tabular-nums;
      }

      .outcome-solved {
        color: var(--status-success);
        font-weight: 700;
      }

      .outcome-one-away {
        color: var(--status-warning);
        font-weight: 700;
      }

      .outcome-miss {
        color: var(--text-muted);
        font-weight: 600;
      }

      .failed-breakdown {
        display: flex;
        flex-wrap: wrap;
        gap: 1rem;
        font-size: 0.82rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      .bot-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 0.75rem;
        padding-top: 1rem;
        border-top: 1px solid var(--border-hairline);
        font-size: 0.78rem;
        color: var(--text-muted);
      }

      @media (max-width: 640px) {
        .metrics-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        .dist-row {
          grid-template-columns: 5.75rem minmax(0, 1fr) 3.75rem;
          gap: 0.5rem;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .bar-fill {
          transition: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.date = "";
    this.puzzle = null;
    this.guesses = [];
    this.solvedCategoryIds = [];
    this.mistakes = 0;
    this.revealSpoilers = false;
  }

  protected override updated(changedProperties: PropertyValues<this>): void {
    const loadKey = `${this.date}|${this.guesses.join("|")}`;
    if (
      this.date &&
      (changedProperties.has("date") ||
        changedProperties.has("guesses") ||
        changedProperties.has("puzzle")) &&
      loadKey !== this.#lastLoadedKey
    ) {
      if (changedProperties.has("date")) {
        this.revealSpoilers = false;
      }
      this.#lastLoadedKey = loadKey;
      void this.#loadReport();
    }
  }

  #buildCardMaps(): {
    byPosition: Map<number, DecodedCard>;
    byId: Map<number, DecodedCard>;
    byCategoryId: Map<number, Category>;
    categoryCodeToCat: Map<string, Category>;
  } {
    const byPosition = new Map<number, DecodedCard>();
    const byId = new Map<number, DecodedCard>();
    const byCategoryId = new Map<number, Category>();
    const categoryCodeToCat = new Map<string, Category>();

    if (!this.puzzle) {
      return { byPosition, byId, byCategoryId, categoryCodeToCat };
    }

    for (const category of this.puzzle.categories) {
      byCategoryId.set(category.id, category);
      const letters: string[] = [];
      for (const card of category.cards) {
        const letter = String.fromCharCode(65 + card.position);
        const decoded: DecodedCard = {
          card,
          category,
          word: fromBase64(card.content),
          letter,
        };
        byPosition.set(card.position, decoded);
        byId.set(card.id, decoded);
        letters.push(letter);
      }
      categoryCodeToCat.set(letters.toSorted().join(""), category);
    }

    return { byPosition, byId, byCategoryId, categoryCodeToCat };
  }

  #computeNeededBranchStates(): Array<{ guessNum: number; solvedKey: string }> {
    const seen = new Set<string>();
    const states: Array<{ guessNum: number; solvedKey: string }> = [];

    const addState = (guessNum: number, solvedKey: string): void => {
      const key = branchMapKey(guessNum, solvedKey);
      if (seen.has(key)) return;
      seen.add(key);
      states.push({ guessNum, solvedKey });
    };

    // Always request opening moves (turn 0, no solved categories).
    addState(0, "");

    if (!this.puzzle || this.guesses.length === 0) return states;

    const { byId } = this.#buildCardMaps();
    const solvedDifficulties: number[] = [];
    let mistakesSoFar = 0;

    for (let turnIdx = 0; turnIdx < this.guesses.length; turnIdx++) {
      if (solvedDifficulties.length <= 3 && mistakesSoFar <= 3 && turnIdx <= 6) {
        const solvedKey = solvedDifficulties.toSorted((a, b) => a - b).join(";");
        addState(turnIdx, solvedKey);
      }

      const ids = this.guesses[turnIdx]
        .split(",")
        .map((v) => Number.parseInt(v, 10))
        .filter((v) => !Number.isNaN(v));
      const decoded = ids
        .map((id) => byId.get(id))
        .filter((item): item is DecodedCard => item !== undefined);

      if (decoded.length === 4) {
        const uniqueCats = new Set(decoded.map((item) => item.category.id));
        if (uniqueCats.size === 1) {
          const diff = decoded[0].category.difficulty;
          if (!solvedDifficulties.includes(diff)) {
            solvedDifficulties.push(diff);
          }
        } else {
          mistakesSoFar += 1;
        }
      }
    }

    return states;
  }

  async #loadReport(): Promise<void> {
    const date = this.date;
    const neededStates = this.#computeNeededBranchStates();

    await this.#loader.run(async () => {
      const stats = await fetchConnectionsBotStats(date);
      const branches = new Map<string, ConnectionsBotBranch>();

      const results = await Promise.allSettled(
        neededStates.map((state) =>
          fetchConnectionsBotBranch(date, state.guessNum, state.solvedKey),
        ),
      );

      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        if (res.status === "fulfilled") {
          const state = neededStates[i];
          branches.set(branchMapKey(state.guessNum, state.solvedKey), res.value);
        }
      }

      return { stats, branches };
    });
  }

  #close = (): void => {
    this.dispatchEvent(
      new CustomEvent("bot-close", {
        bubbles: true,
        composed: true,
      }),
    );
  };

  #toggleSpoilers = (): void => {
    this.revealSpoilers = !this.revealSpoilers;
  };

  #retry = (): void => {
    this.#lastLoadedKey = `${this.date}|${this.guesses.join("|")}`;
    void this.#loadReport();
  };

  #buildMetadataLookup(stats: ConnectionsBotSummary): Map<string, string[]> {
    const lookup = new Map<string, string[]>();
    const guesses = stats.metadata?.guesses;
    if (!guesses) return lookup;

    for (const [key, labels] of Object.entries(guesses)) {
      if (!Array.isArray(labels) || labels.length === 0) continue;
      const normalized = key
        .split(",")
        .map((part) => part.trim().toUpperCase())
        .toSorted()
        .join("|");
      lookup.set(normalized, labels);
    }
    return lookup;
  }

  #lookupRedHerringLabel(cards: DecodedCard[], lookup: Map<string, string[]>): string | null {
    if (cards.length === 0 || lookup.size === 0) return null;
    const normalized = cards
      .map((c) => c.word.trim().toUpperCase())
      .toSorted()
      .join("|");
    const labels = lookup.get(normalized);
    if (!labels || labels.length === 0) return null;
    return labels.join(" / ");
  }

  #decodeCode(code: string, byPosition: Map<number, DecodedCard>): DecodedCard[] {
    const result: DecodedCard[] = [];
    for (const ch of code) {
      const pos = ch.charCodeAt(0) - 65;
      const item = byPosition.get(pos);
      if (item) result.push(item);
    }
    return result;
  }

  #analyzeTurns(
    branches: Map<string, ConnectionsBotBranch>,
    metadataLookup: Map<string, string[]>,
  ): TurnAnalysis[] {
    if (!this.puzzle || this.guesses.length === 0) return [];

    const { byPosition, byId, categoryCodeToCat } = this.#buildCardMaps();
    const solvedDifficulties: number[] = [];
    let mistakesSoFar = 0;
    const turns: TurnAnalysis[] = [];

    for (let turnIdx = 0; turnIdx < this.guesses.length; turnIdx++) {
      const ids = this.guesses[turnIdx]
        .split(",")
        .map((v) => Number.parseInt(v, 10))
        .filter((v) => !Number.isNaN(v));
      const cards = ids
        .map((id) => byId.get(id))
        .filter((item): item is DecodedCard => item !== undefined)
        .toSorted((a, b) => a.card.position - b.card.position);

      const code = cards
        .map((c) => c.letter)
        .toSorted()
        .join("");

      const inRange = solvedDifficulties.length <= 3 && mistakesSoFar <= 3 && turnIdx <= 6;
      const solvedKey = inRange ? solvedDifficulties.toSorted((a, b) => a - b).join(";") : null;

      let sameGuessPct: number | null = null;
      let winRateFromMove: number | null = null;
      let topMove: TurnAnalysis["topMove"] = null;

      if (solvedKey !== null) {
        const branch = branches.get(branchMapKey(turnIdx, solvedKey));
        if (branch) {
          const agg = aggregateBranchMoves(branch);
          const match = agg.byCode.get(code);
          if (match && agg.totalPlayers > 0) {
            sameGuessPct = match.players / agg.totalPlayers;
            winRateFromMove = match.players > 0 ? match.wins / match.players : null;
          }
          const top = agg.ranked[0];
          if (top && agg.totalPlayers > 0) {
            topMove = {
              code: top.code,
              cards: this.#decodeCode(top.code, byPosition),
              pct: top.players / agg.totalPlayers,
              winRate: top.players > 0 ? top.wins / top.players : 0,
              solvedCategory: categoryCodeToCat.get(top.code) ?? null,
            };
          }
        }
      }

      const grouped = Map.groupBy(cards, (c) => c.category.id);
      let outcome: TurnAnalysis["outcome"] = "miss";
      let solvedCategory: Category | null = null;

      if (cards.length === 4 && grouped.size === 1) {
        outcome = "solved";
        solvedCategory = cards[0].category;
        if (!solvedDifficulties.includes(solvedCategory.difficulty)) {
          solvedDifficulties.push(solvedCategory.difficulty);
        }
      } else {
        mistakesSoFar += 1;
        if (
          grouped.size === 2 &&
          Array.from(grouped.values()).some((group) => group.length === 1)
        ) {
          outcome = "one-away";
        }
      }

      turns.push({
        turnNumber: turnIdx + 1,
        guessNum: turnIdx,
        solvedKey,
        cards,
        code,
        outcome,
        solvedCategory,
        redHerringLabel:
          outcome === "solved" ? null : this.#lookupRedHerringLabel(cards, metadataLookup),
        sameGuessPct,
        winRateFromMove,
        topMove,
      });
    }

    return turns;
  }

  #renderSquares(
    cards: DecodedCard[],
    solvedSet: Set<number>,
    allowSpoilers: boolean,
  ): TemplateResult {
    return html`
      <span class="square-group" aria-hidden="true">
        ${cards.map((item) => {
          const visible = allowSpoilers || solvedSet.has(item.category.id);
          return html`
            <span
              class="mini-square ${visible ? `tier-${item.category.difficulty}` : "tier-hidden"}"
            ></span>
          `;
        })}
      </span>
    `;
  }

  override render(): TemplateResult {
    const totalCategories = this.puzzle?.categories.length ?? 4;
    const isCompleted = totalCategories > 0 && this.solvedCategoryIds.length >= totalCategories;
    const allowSpoilers = isCompleted || this.revealSpoilers;

    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return html`
        <div class="bot-view">
          <div class="bot-topbar">
            <div class="bot-heading">
              <h2 class="bot-title">Connections Bot</h2>
              <p class="bot-subtitle">${this.date}</p>
            </div>
            <button type="button" class="action-btn" @click=${this.#close}>← Back to Puzzle</button>
          </div>
          <div class="state-panel" role="status" aria-live="polite">
            <p class="state-message">Loading Connections Bot report for ${this.date}...</p>
          </div>
        </div>
      `;
    }

    if (this.#loader.status === "error" || !this.#loader.data) {
      return html`
        <div class="bot-view">
          <div class="bot-topbar">
            <div class="bot-heading">
              <h2 class="bot-title">Connections Bot</h2>
              <p class="bot-subtitle">${this.date}</p>
            </div>
            <button type="button" class="action-btn" @click=${this.#close}>← Back to Puzzle</button>
          </div>
          <div class="state-panel" role="alert">
            <p class="state-title">Report unavailable</p>
            <p class="state-message">
              ${this.#loader.errorMessage || `No Connections Bot data is available for ${this.date}.`}
              Connections Bot archives start on 2024-06-15.
            </p>
            <div class="topbar-actions">
              <button type="button" class="action-btn" @click=${this.#retry}>Retry</button>
              <button type="button" class="action-btn action-btn--primary" @click=${this.#close}>
                Back to Puzzle
              </button>
            </div>
          </div>
        </div>
      `;
    }

    const { stats, branches } = this.#loader.data;
    const solvedSet = new Set(this.solvedCategoryIds);
    const { byPosition, categoryCodeToCat } = this.#buildCardMaps();
    const metadataLookup = this.#buildMetadataLookup(stats);
    const completeTotal =
      stats.completeCount > 0
        ? stats.completeCount
        : Object.values(stats.mistakes).reduce((sum, n) => sum + n, 0);

    const difficulty = computeDifficultyRating(stats.winRate);

    // Mistake distribution (0, 1, 2, 3, and 4 = failed)
    const mistakeBuckets = [
      { key: "0", label: "0 mistakes", count: stats.mistakes["0"] ?? 0, isFail: false },
      { key: "1", label: "1 mistake", count: stats.mistakes["1"] ?? 0, isFail: false },
      { key: "2", label: "2 mistakes", count: stats.mistakes["2"] ?? 0, isFail: false },
      { key: "3", label: "3 mistakes", count: stats.mistakes["3"] ?? 0, isFail: false },
      {
        key: "4",
        label: "Failed (4)",
        count: stats.mistakes["4"] ?? stats.failureCount,
        isFail: true,
      },
    ];
    const maxBucketPct = Math.max(
      0.01,
      ...mistakeBuckets.map((b) => (completeTotal > 0 ? b.count / completeTotal : 0)),
    );

    const playerBucketKey = isCompleted ? String(Math.min(4, this.mistakes)) : null;

    // Player standing calculation
    let playerMetricValue = "Not played";
    let playerMetricSub = "Solve to compare";
    if (isCompleted) {
      if (this.mistakes <= 3) {
        const sameOrBetter = mistakeBuckets
          .filter((b) => !b.isFail && Number(b.key) <= this.mistakes)
          .reduce((sum, b) => sum + b.count, 0);
        const topPct =
          completeTotal > 0 ? Math.max(1, Math.round((sameOrBetter / completeTotal) * 100)) : 0;
        playerMetricValue = `${this.mistakes} ${this.mistakes === 1 ? "mistake" : "mistakes"}`;
        playerMetricSub =
          this.mistakes === 0 ? `Perfect · Top ${topPct}%` : `Top ${topPct}% of players`;
      } else {
        playerMetricValue = `${this.mistakes} mistakes`;
        playerMetricSub = "Finished past 4-mistake limit";
      }
    } else if (this.guesses.length > 0) {
      playerMetricValue = `${this.solvedCategoryIds.length}/${totalCategories} solved`;
      playerMetricSub = `${this.mistakes} ${this.mistakes === 1 ? "mistake" : "mistakes"} so far`;
    }

    // Opening branch stats (turn 0)
    const openingBranch = branches.get(branchMapKey(0, "")) ?? null;
    const openingAgg = openingBranch ? aggregateBranchMoves(openingBranch) : null;

    // Category solve rates
    const orderedCategories = [...(this.puzzle?.categories ?? [])].toSorted(
      (a, b) => a.difficulty - b.difficulty,
    );
    const categoryStats = orderedCategories.map((cat) => {
      const posKey = cat.cards
        .map((c) => c.position)
        .toSorted((a, b) => a - b)
        .join(",");
      const letterCode = cat.cards
        .map((c) => String.fromCharCode(65 + c.position))
        .toSorted()
        .join("");
      const solvedCount = stats.categories[posKey] ?? 0;
      const solveRate = completeTotal > 0 ? solvedCount / completeTotal : 0;
      const tier = TIER_META[cat.difficulty] ?? TIER_META[0];
      const percentile = stats.categoryPercentiles[tier.key];
      const openingMove = openingAgg?.byCode.get(letterCode);
      const foundFirstRate =
        openingAgg && openingAgg.totalPlayers > 0 && openingMove
          ? openingMove.players / openingAgg.totalPlayers
          : null;
      return {
        category: cat,
        tier,
        solveRate,
        percentile,
        foundFirstRate,
        isUnlocked: allowSpoilers || solvedSet.has(cat.id),
      };
    });

    // Top 5 common mistakes (red herrings)
    const commonMistakes = Object.entries(stats.mistakenGuesses)
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([posKey, count]) => {
        const positions = posKey
          .split(",")
          .map((v) => Number.parseInt(v, 10))
          .filter((v) => !Number.isNaN(v));
        const cards = positions
          .map((pos) => byPosition.get(pos))
          .filter((item): item is DecodedCard => item !== undefined);
        const pct = completeTotal > 0 ? count / completeTotal : 0;
        const label = this.#lookupRedHerringLabel(cards, metadataLookup);
        return { posKey, cards, count, pct, label };
      })
      .filter((entry) => entry.cards.length > 0);

    // Turn-by-turn analysis for played games, or opening moves for unplayed games
    const turns = this.#analyzeTurns(branches, metadataLookup);
    const openingMoves = openingAgg
      ? openingAgg.ranked.slice(0, 5).map((move) => {
          const cards = this.#decodeCode(move.code, byPosition);
          const solvedCat = categoryCodeToCat.get(move.code) ?? null;
          return {
            code: move.code,
            cards,
            solvedCat,
            pct: openingAgg.totalPlayers > 0 ? move.players / openingAgg.totalPlayers : 0,
            winRate: move.players > 0 ? move.wins / move.players : 0,
            label: solvedCat ? null : this.#lookupRedHerringLabel(cards, metadataLookup),
          };
        })
      : [];

    // Failed games categories found breakdown
    const failedTotal = stats.failureCount || mistakeBuckets[4].count;
    const failedBreakdown = ["0", "1", "2"].map((k) => {
      const count = stats.categoriesFound[k] ?? 0;
      return {
        found: Number(k),
        pct: failedTotal > 0 ? count / failedTotal : 0,
      };
    });

    return html`
      <div class="bot-view">
        <div class="bot-topbar">
          <div class="bot-heading">
            <h2 class="bot-title">Connections Bot</h2>
            <p class="bot-subtitle">
              ${stats.printDate} · Based on ${formatCount(stats.totalPlayers)} games
            </p>
          </div>
          <div class="topbar-actions">
            ${
              !isCompleted
                ? html`
                    <button type="button" class="action-btn" @click=${this.#toggleSpoilers}>
                      ${this.revealSpoilers ? "Hide Spoilers" : "Reveal Spoilers"}
                    </button>
                  `
                : null
            }
            <button type="button" class="action-btn action-btn--primary" @click=${this.#close}>
              ← Back to Puzzle
            </button>
          </div>
        </div>

        ${
          !allowSpoilers
            ? html`
                <p class="spoiler-note">
                  Spoiler shield active — unsolved category titles, color tiers, and red-herring
                  labels stay hidden until you solve the puzzle or reveal spoilers.
                </p>
              `
            : null
        }

        <div class="metrics-grid" aria-label="Puzzle overview statistics">
          <div class="metric-card">
            <span class="metric-label">Difficulty</span>
            <span class="metric-value">${difficulty.score} / 5</span>
            <span class="metric-sub">${difficulty.label}</span>
          </div>
          <div class="metric-card">
            <span class="metric-label">Solve Rate</span>
            <span class="metric-value">${formatPercent(stats.winRate)}</span>
            <span class="metric-sub">
              ${
                stats.categoryPercentiles.win !== undefined
                  ? `${formatOrdinal(stats.categoryPercentiles.win)} percentile`
                  : `${formatCount(stats.successCount)} solved`
              }
            </span>
          </div>
          <div class="metric-card">
            <span class="metric-label">Avg. Mistakes</span>
            <span class="metric-value">${stats.averageMistakes.toFixed(2)}</span>
            <span class="metric-sub">${stats.averageCategories.toFixed(2)} avg. groups</span>
          </div>
          <div class="metric-card">
            <span class="metric-label">Your Game</span>
            <span class="metric-value">${playerMetricValue}</span>
            <span class="metric-sub">${playerMetricSub}</span>
          </div>
        </div>

        <section class="section" aria-labelledby="bot-mistakes-heading">
          <div class="section-header">
            <h3 id="bot-mistakes-heading" class="section-title">How players fared</h3>
            <p class="section-caption">
              ${formatCount(completeTotal)} completed games · ${formatPercent(1 - stats.winRate)}
              failed
            </p>
          </div>
          <div class="bar-list">
            ${mistakeBuckets.map((bucket) => {
              const pct = completeTotal > 0 ? bucket.count / completeTotal : 0;
              const widthPct = Math.max(2, (pct / maxBucketPct) * 100);
              const isYou = playerBucketKey === bucket.key;
              return html`
                <div class="dist-row ${isYou ? "dist-row--you" : ""}">
                  <span class="dist-label">
                    ${bucket.label} ${isYou ? html`<span class="you-marker">You</span>` : null}
                  </span>
                  <div class="bar-track" aria-hidden="true">
                    <div
                      class="bar-fill ${isYou ? "bar-fill--you" : bucket.isFail ? "bar-fill--fail" : ""}"
                      style="width: ${widthPct.toFixed(1)}%"
                    ></div>
                  </div>
                  <span class="dist-pct">${formatPercent(pct)}</span>
                </div>
              `;
            })}
          </div>
          ${
            failedTotal > 0
              ? html`
                  <div class="failed-breakdown">
                    <span>Among failed games:</span>
                    ${failedBreakdown.map(
                      (item) => html`
                        <span>
                          ${item.found} ${item.found === 1 ? "group" : "groups"} found:
                          ${formatPercent(item.pct)}
                        </span>
                      `,
                    )}
                  </div>
                `
              : null
          }
        </section>

        ${
          categoryStats.length > 0
            ? html`
                <section class="section" aria-labelledby="bot-categories-heading">
                  <div class="section-header">
                    <h3 id="bot-categories-heading" class="section-title">Category solve rates</h3>
                    <p class="section-caption">Share of players who found each group</p>
                  </div>
                  <div class="cat-list">
                    ${categoryStats.map(
                      (item) => html`
                        <div class="cat-row">
                          <div class="cat-row-top">
                            <div class="cat-identity">
                              <span
                                class="tier-swatch tier-${item.category.difficulty}"
                                aria-hidden="true"
                              ></span>
                              <span class="cat-name ${item.isUnlocked ? "" : "cat-name--masked"}">
                                ${
                                  item.isUnlocked
                                    ? fromBase64(item.category.title)
                                    : `${item.tier.name} (${item.tier.label}) — Hidden`
                                }
                              </span>
                            </div>
                            <span class="cat-numbers">${formatPercent(item.solveRate)}</span>
                          </div>
                          <div class="cat-bar-track" aria-hidden="true">
                            <div
                              class="cat-bar-fill tier-${item.category.difficulty}"
                              style="width: ${(item.solveRate * 100).toFixed(1)}%"
                            ></div>
                          </div>
                          <div class="cat-meta">
                            ${item.tier.name}
                            ${
                              item.percentile !== undefined
                                ? ` · ${formatOrdinal(item.percentile)} percentile`
                                : ""
                            }
                            ${
                              item.foundFirstRate !== null
                                ? ` · ${formatPercent(item.foundFirstRate)} found first`
                                : ""
                            }
                          </div>
                        </div>
                      `,
                    )}
                  </div>
                </section>
              `
            : null
        }
        ${
          commonMistakes.length > 0
            ? html`
                <section class="section" aria-labelledby="bot-herrings-heading">
                  <div class="section-header">
                    <h3 id="bot-herrings-heading" class="section-title">Most common mistakes</h3>
                    <p class="section-caption">Top red herrings &amp; near-misses</p>
                  </div>
                  <div class="herring-list">
                    ${commonMistakes.map(
                      (entry) => html`
                        <div class="herring-row">
                          <div class="row-top">
                            <div class="dots-and-words">
                              ${this.#renderSquares(entry.cards, solvedSet, allowSpoilers)}
                              <span class="word-list">
                                ${entry.cards.map((c) => c.word).join(", ")}
                              </span>
                            </div>
                            <span class="row-stat">${formatPercent(entry.pct)} of players</span>
                          </div>
                          ${
                            entry.label && allowSpoilers
                              ? html`
                                  <div class="row-detail">
                                    Likely connection: ${entry.label} · ${formatCount(entry.count)}
                                    players
                                  </div>
                                `
                              : html`
                                  <div class="row-detail">
                                    ${formatCount(entry.count)} players tried this combination
                                  </div>
                                `
                          }
                        </div>
                      `,
                    )}
                  </div>
                </section>
              `
            : null
        }
        ${
          turns.length > 0
            ? html`
                <section class="section" aria-labelledby="bot-turns-heading">
                  <div class="section-header">
                    <h3 id="bot-turns-heading" class="section-title">Your game, turn by turn</h3>
                    <p class="section-caption">Compared against players at the same board state</p>
                  </div>
                  <div class="turn-list">
                    ${turns.map((turn) => {
                      const showOutcomeTier =
                        turn.solvedCategory &&
                        (allowSpoilers || solvedSet.has(turn.solvedCategory.id));
                      return html`
                        <div class="turn-row">
                          <div class="row-top">
                            <div class="dots-and-words">
                              <span class="row-stat">#${turn.turnNumber}</span>
                              ${this.#renderSquares(turn.cards, solvedSet, allowSpoilers)}
                              <span class="word-list">
                                ${turn.cards.map((c) => c.word).join(", ")}
                              </span>
                            </div>
                            <span
                              class=${
                                turn.outcome === "solved"
                                  ? "outcome-solved"
                                  : turn.outcome === "one-away"
                                    ? "outcome-one-away"
                                    : "outcome-miss"
                              }
                            >
                              ${
                                turn.outcome === "solved" && turn.solvedCategory
                                  ? showOutcomeTier
                                    ? `Found ${TIER_META[turn.solvedCategory.difficulty]?.name ?? ""}`
                                    : "Found group"
                                  : turn.outcome === "one-away"
                                    ? "One away"
                                    : "Miss"
                              }
                            </span>
                          </div>
                          <div class="row-detail">
                            ${
                              turn.sameGuessPct !== null
                                ? `${formatPercent(turn.sameGuessPct, turn.sameGuessPct < 0.01 ? 1 : 0)} of players at this stage made this guess`
                                : "Rare guess at this board state"
                            }
                            ${
                              turn.winRateFromMove !== null
                                ? ` · ${formatPercent(turn.winRateFromMove)} went on to win`
                                : ""
                            }
                            ${
                              turn.redHerringLabel && allowSpoilers
                                ? ` · Trap: ${turn.redHerringLabel}`
                                : ""
                            }
                          </div>
                          ${
                            turn.topMove &&
                            turn.topMove.code !== turn.code &&
                            (allowSpoilers ||
                              (turn.topMove.solvedCategory !== null &&
                                solvedSet.has(turn.topMove.solvedCategory.id)))
                              ? html`
                                  <div class="row-detail">
                                    Most common move here (${formatPercent(turn.topMove.pct)}):
                                    ${turn.topMove.cards.map((c) => c.word).join(", ")}
                                  </div>
                                `
                              : null
                          }
                        </div>
                      `;
                    })}
                  </div>
                </section>
              `
            : openingMoves.length > 0
              ? html`
                  <section class="section" aria-labelledby="bot-opening-heading">
                    <div class="section-header">
                      <h3 id="bot-opening-heading" class="section-title">How players started</h3>
                      <p class="section-caption">Most common first guesses</p>
                    </div>
                    <div class="turn-list">
                      ${openingMoves.map(
                        (move, idx) => html`
                          <div class="turn-row">
                            <div class="row-top">
                              <div class="dots-and-words">
                                <span class="row-stat">#${idx + 1}</span>
                                ${this.#renderSquares(move.cards, solvedSet, allowSpoilers)}
                                <span class="word-list">
                                  ${
                                    allowSpoilers
                                      ? move.cards.map((c) => c.word).join(", ")
                                      : "Hidden until spoilers are revealed"
                                  }
                                </span>
                              </div>
                              <span class="row-stat">${formatPercent(move.pct)}</span>
                            </div>
                            <div class="row-detail">
                              ${formatPercent(move.winRate)} eventual win rate
                              ${
                                allowSpoilers && move.solvedCat
                                  ? ` · Solves ${fromBase64(move.solvedCat.title)}`
                                  : allowSpoilers && move.label
                                    ? ` · Red herring: ${move.label}`
                                    : ""
                              }
                            </div>
                          </div>
                        `,
                      )}
                    </div>
                  </section>
                `
              : null
        }

        <div class="bot-footer">
          <span>Data from NYT Connections Bot</span>
          <button type="button" class="action-btn" @click=${this.#close}>← Back to Puzzle</button>
        </div>
      </div>
    `;
  }
}

customElements.define("connections-bot-view", ConnectionsBotView);

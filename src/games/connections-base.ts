import { css, html, type PropertyDeclarations, type TemplateResult } from "lit";
import * as db from "../lib/db.ts";
import { fromBase64 } from "../lib/utils.ts";
import {
  type Card,
  type Category,
  type ConnectionsPlayState,
  type PlayRecord,
  type Puzzle as PuzzleData,
  PuzzleStatus,
} from "../types.ts";
import { AsyncLoaderController, GameElement, gameBaseStyles } from "./base.ts";

interface LoadedConnectionsData {
  puzzle: PuzzleData;
  play: PlayRecord<ConnectionsPlayState> | undefined;
}

type FeedbackTone = "neutral" | "info" | "success" | "warning";

interface FeedbackMessage {
  text: string;
  tone: FeedbackTone;
}

const DIFFICULTY_LABELS = ["Straightforward", "Moderate", "Tricky", "Devious"] as const;

const shuffleArray = <T>(items: T[]): T[] => {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

/**
 * Shared Lit base class for Connections variants (4x4 daily and 3x3 weekly).
 * Each variant exposes its own custom element tag name and grid/group sizing.
 */
export abstract class ConnectionsBaseGame extends GameElement {
  abstract readonly groupSize: number;
  abstract readonly gridColumns: number;
  protected abstract fetchPuzzleForDate(date: string): Promise<PuzzleData>;

  static override properties: PropertyDeclarations = {
    cards: { state: true },
    guessedCategories: { state: true },
    selectedIds: { state: true },
    guesses: { state: true },
    mistakes: { state: true },
    feedback: { state: true },
    confirmingReset: { state: true },
  };

  declare cards: Card[];
  declare guessedCategories: Category[];
  declare selectedIds: number[];
  declare guesses: string[];
  declare mistakes: number;
  declare feedback: FeedbackMessage | null;
  declare confirmingReset: boolean;

  #loader = new AsyncLoaderController<LoadedConnectionsData>(this);
  #puzzle: PuzzleData | null = null;
  #startedAt: string | null = null;

  static override styles = [
    gameBaseStyles,
    css`
      .board {
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
      }

      .meta-bar {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.75rem;
        font-size: 0.85rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      .meta-date {
        font-weight: 700;
        color: var(--text-primary);
      }

      .feedback {
        min-height: 1.5rem;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 0.875rem;
        font-weight: 600;
        text-align: center;
        color: var(--text-muted);
        transition: opacity 150ms ease;
      }

      .feedback--success {
        color: var(--status-success);
      }

      .feedback--warning {
        color: var(--status-warning);
      }

      .feedback--info {
        color: var(--text-primary);
      }

      .categories {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }

      .category-banner {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.2rem;
        padding: 0.9rem 1rem;
        border-radius: var(--radius-md);
        text-align: center;
        animation: reveal 180ms cubic-bezier(0.16, 1, 0.3, 1);
      }

      .category-tier {
        font-size: 0.72rem;
        font-weight: 600;
        opacity: 0.8;
      }

      .category-title {
        margin: 0;
        font-size: 0.95rem;
        font-weight: 700;
        letter-spacing: 0.01em;
      }

      .category-words {
        margin: 0;
        font-size: 0.85rem;
        font-weight: 500;
        opacity: 0.92;
      }

      .category-0 {
        background: var(--tier-0-bg);
        color: var(--tier-0-text);
      }

      .category-1 {
        background: var(--tier-1-bg);
        color: var(--tier-1-text);
      }

      .category-2 {
        background: var(--tier-2-bg);
        color: var(--tier-2-text);
      }

      .category-3 {
        background: var(--tier-3-bg);
        color: var(--tier-3-text);
      }

      .cards-grid {
        display: grid;
        grid-template-columns: repeat(var(--grid-columns, 4), minmax(0, 1fr));
        grid-auto-rows: minmax(68px, 1fr);
        gap: 0.5rem;
      }

      .card-tile {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0.5rem 0.375rem;
        border-radius: var(--radius-md);
        border: 1px solid var(--border-hairline);
        background: var(--bg-surface);
        color: var(--text-primary);
        font: inherit;
        font-weight: 700;
        font-size: clamp(0.72rem, 2.2vw, 0.9rem);
        line-height: 1.2;
        text-align: center;
        overflow-wrap: anywhere;
        cursor: pointer;
        user-select: none;
        transition:
          transform 150ms cubic-bezier(0.16, 1, 0.3, 1),
          background-color 150ms ease,
          border-color 150ms ease,
          color 150ms ease;
      }

      .card-tile:hover {
        background: var(--bg-surface-hover);
      }

      .card-tile:active {
        transform: scale(0.96);
      }

      .card-tile:focus-visible {
        outline: 2px solid var(--focus-ring);
        outline-offset: 2px;
      }

      .card-tile--selected {
        background: var(--accent-bg);
        border-color: var(--accent-bg);
        color: var(--accent-text);
      }

      .card-tile--selected:hover {
        background: var(--accent-bg);
        opacity: 0.92;
      }

      .controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        padding-top: 0.25rem;
      }

      .reset-confirm {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-wrap: wrap;
        gap: 0.5rem;
        padding: 0.75rem 1rem;
        border-radius: var(--radius-md);
        border: 1px solid var(--border-hairline);
        background: var(--bg-surface);
        font-size: 0.875rem;
      }

      .victory-summary {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.75rem;
        padding: 1.25rem 1rem;
        border-top: 1px solid var(--border-hairline);
        text-align: center;
      }

      .victory-title {
        margin: 0;
        font-size: 1.05rem;
        font-weight: 700;
      }

      .victory-meta {
        margin: 0;
        font-size: 0.875rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      @keyframes reveal {
        from {
          opacity: 0;
          transform: translateY(-4px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .category-banner,
        .card-tile,
        .feedback {
          animation: none;
          transition: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.cards = [];
    this.guessedCategories = [];
    this.selectedIds = [];
    this.guesses = [];
    this.mistakes = 0;
    this.feedback = null;
    this.confirmingReset = false;
  }

  protected get currentPuzzle(): PuzzleData | null {
    return this.#puzzle;
  }

  protected onDateChanged(): void {
    // Optional subclass hook when a new puzzle date begins loading.
  }

  protected renderExtraControl(): TemplateResult | null {
    return null;
  }

  protected renderAlternateView(): TemplateResult | null {
    return null;
  }

  protected override async loadDate(date: string): Promise<void> {
    this.onDateChanged();
    this.selectedIds = [];
    this.feedback = null;
    this.confirmingReset = false;
    this.#startedAt = null;

    const loaded = await this.#loader.run(async () => {
      const puzzle = await this.fetchPuzzleForDate(date);
      const play = await db.getPlay<ConnectionsPlayState>(this.gameId, date);
      return { puzzle, play };
    });

    if (!loaded) return;

    this.#puzzle = loaded.puzzle;
    const saved = loaded.play;
    this.#startedAt = saved?.started_at ?? null;
    this.guesses = saved?.state.guesses ?? [];
    this.mistakes = saved?.state.mistakes ?? 0;

    const solvedIdSet = new Set(saved?.state.solvedCategoryIds ?? []);
    const solvedCategories: Category[] = [];
    for (const cid of saved?.state.solvedCategoryIds ?? []) {
      const cat = loaded.puzzle.categories.find((c) => c.id === cid);
      if (cat) solvedCategories.push(cat);
    }

    this.guessedCategories = solvedCategories;
    this.cards = loaded.puzzle.categories
      .filter((category) => !solvedIdSet.has(category.id))
      .flatMap((category) => category.cards)
      .toSorted((a, b) => a.position - b.position);
  }

  async #persistPlay(): Promise<void> {
    if (!this.#puzzle || !this.date) return;

    const maxScore = this.#puzzle.categories.length;
    const score = this.guessedCategories.length;
    const completed = maxScore > 0 && score === maxScore;
    const status = completed
      ? PuzzleStatus.Completed
      : this.guesses.length > 0
        ? PuzzleStatus.InProgress
        : PuzzleStatus.NotAttempted;

    const nowIso = new Date().toISOString();
    if (!this.#startedAt) {
      this.#startedAt = nowIso;
    }

    const record: PlayRecord<ConnectionsPlayState> = {
      game_id: this.gameId,
      print_date: this.date,
      status,
      won: completed,
      attempts: this.guesses.length,
      score,
      max_score: maxScore,
      started_at: this.#startedAt,
      completed_at: completed ? nowIso : null,
      state: {
        guesses: [...this.guesses],
        solvedCategoryIds: this.guessedCategories.map((c) => c.id),
        mistakes: this.mistakes,
      },
    };

    await db.savePlay(record);
    this.emitProgress(status, { score, maxScore, won: completed });
  }

  #toggleCard(cardId: number): void {
    this.confirmingReset = false;
    if (this.selectedIds.includes(cardId)) {
      this.selectedIds = this.selectedIds.filter((id) => id !== cardId);
      return;
    }
    if (this.selectedIds.length >= this.groupSize) return;
    this.selectedIds = [...this.selectedIds, cardId];
  }

  #shuffleCards = (): void => {
    this.cards = shuffleArray(this.cards);
  };

  #deselectAll = (): void => {
    this.selectedIds = [];
  };

  async #submitGuess(): Promise<void> {
    if (!this.#puzzle || this.selectedIds.length !== this.groupSize) return;

    const guessStr = [...this.selectedIds].map(String).sort().join(",");

    if (this.guesses.includes(guessStr)) {
      this.feedback = { text: "Already guessed that combination.", tone: "info" };
      return;
    }

    const selectedCards = this.selectedIds
      .map((id) => this.cards.find((card) => card.id === id))
      .filter((card): card is Card => card !== undefined);

    const grouped = Map.groupBy(selectedCards, (card) => card.categoryId);
    this.guesses = [...this.guesses, guessStr];

    if (grouped.size === 1) {
      const categoryId = grouped.keys().next().value;
      const solvedCategory = this.#puzzle.categories.find((c) => c.id === categoryId);
      if (!solvedCategory || categoryId === undefined) return;

      this.guessedCategories = [...this.guessedCategories, solvedCategory];
      this.cards = this.cards.filter((card) => card.categoryId !== solvedCategory.id);
      this.selectedIds = [];

      const isComplete = this.guessedCategories.length === this.#puzzle.categories.length;
      this.feedback = {
        text: isComplete ? "Puzzle complete!" : `Found: ${fromBase64(solvedCategory.title)}`,
        tone: "success",
      };

      await this.#persistPlay();
      return;
    }

    this.mistakes += 1;

    if (grouped.size === 2) {
      const hasSingleton = Array.from(grouped.values()).some((items) => items.length === 1);
      this.feedback = hasSingleton
        ? { text: "One away.", tone: "warning" }
        : { text: "Not quite — split across two groups.", tone: "neutral" };
    } else {
      this.feedback = { text: "Not quite. Try another grouping.", tone: "neutral" };
    }

    await this.#persistPlay();
  }

  async #confirmReset(): Promise<void> {
    if (!this.#puzzle) return;
    await db.deletePlay(this.gameId, this.date);

    this.guessedCategories = [];
    this.selectedIds = [];
    this.guesses = [];
    this.mistakes = 0;
    this.#startedAt = null;
    this.confirmingReset = false;
    this.feedback = { text: "Puzzle reset.", tone: "info" };
    this.cards = this.#puzzle.categories
      .flatMap((category) => category.cards)
      .toSorted((a, b) => a.position - b.position);

    this.emitProgress(PuzzleStatus.NotAttempted, {
      score: 0,
      maxScore: this.#puzzle.categories.length,
      won: false,
    });
  }

  override render(): TemplateResult {
    if (!this.date) {
      return html`
        <div class="state-panel">
          <p class="state-message">Choose a date from the archive to start playing.</p>
        </div>
      `;
    }

    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return this.renderLoadingState(`Loading puzzle for ${this.date}...`);
    }

    if (this.#loader.status === "error" || !this.#puzzle) {
      return this.renderErrorState(
        this.#loader.errorMessage || `No puzzle available for ${this.date}.`,
        () => {
          void this.loadDate(this.date);
        },
      );
    }

    const alternateView = this.renderAlternateView();
    if (alternateView) {
      return alternateView;
    }

    const totalCategories = this.#puzzle.categories.length;
    const isComplete = totalCategories > 0 && this.guessedCategories.length === totalCategories;
    const guessCount = this.guesses.length;

    return html`
      <div class="board" style="--grid-columns: ${this.gridColumns}">
        <div class="meta-bar">
          <span class="meta-date">${this.#puzzle.printDate}</span>
          <span>
            ${this.#puzzle.author ? `${this.#puzzle.author} · ` : ""}${guessCount}
            ${guessCount === 1 ? "guess" : "guesses"}
          </span>
        </div>

        <div
          class="feedback ${this.feedback ? `feedback--${this.feedback.tone}` : ""}"
          role="status"
          aria-live="polite"
        >
          ${this.feedback?.text ?? ""}
        </div>

        ${
          this.guessedCategories.length > 0
            ? html`
                <div class="categories" aria-label="Solved categories">
                  ${this.guessedCategories.map(
                    (category) => html`
                      <div class="category-banner category-${category.difficulty}">
                        <span class="category-tier">
                          ${DIFFICULTY_LABELS[category.difficulty] ?? `Tier ${category.difficulty + 1}`}
                        </span>
                        <h3 class="category-title">${fromBase64(category.title)}</h3>
                        <p class="category-words">
                          ${category.cards.map((c) => fromBase64(c.content)).join(", ")}
                        </p>
                      </div>
                    `,
                  )}
                </div>
              `
            : null
        }
        ${
          !isComplete
            ? html`
                <div class="cards-grid" role="group" aria-label="Puzzle words">
                  ${this.cards.map((card) => {
                    const selected = this.selectedIds.includes(card.id);
                    return html`
                      <button
                        type="button"
                        class="card-tile ${selected ? "card-tile--selected" : ""}"
                        aria-pressed=${selected ? "true" : "false"}
                        @click=${() => this.#toggleCard(card.id)}
                      >
                        ${fromBase64(card.content)}
                      </button>
                    `;
                  })}
                </div>

                <div class="controls">
                  <button type="button" class="action-btn" @click=${this.#shuffleCards}>
                    Shuffle
                  </button>
                  <button
                    type="button"
                    class="action-btn"
                    ?disabled=${this.selectedIds.length === 0}
                    @click=${this.#deselectAll}
                  >
                    Deselect
                  </button>
                  <button
                    type="button"
                    class="action-btn action-btn--primary"
                    ?disabled=${this.selectedIds.length !== this.groupSize}
                    @click=${() => void this.#submitGuess()}
                  >
                    Guess
                  </button>
                  <button
                    type="button"
                    class="action-btn"
                    ?disabled=${guessCount === 0}
                    @click=${() => {
                      this.confirmingReset = true;
                    }}
                  >
                    Reset
                  </button>
                  ${this.renderExtraControl()}
                </div>
              `
            : html`
                <div class="victory-summary">
                  <p class="victory-title">All ${totalCategories} categories solved</p>
                  <p class="victory-meta">
                    Completed in ${guessCount} ${guessCount === 1 ? "guess" : "guesses"} ·
                    ${this.mistakes} ${this.mistakes === 1 ? "mistake" : "mistakes"}
                  </p>
                  <div class="controls">
                    ${this.renderExtraControl()}
                    <button
                      type="button"
                      class="action-btn"
                      @click=${() => {
                        this.confirmingReset = true;
                      }}
                    >
                      Play Again
                    </button>
                  </div>
                </div>
              `
        }
        ${
          this.confirmingReset
            ? html`
                <div class="reset-confirm" role="alertdialog" aria-label="Confirm puzzle reset">
                  <span>Clear saved guesses for this puzzle?</span>
                  <button
                    type="button"
                    class="action-btn action-btn--danger"
                    @click=${() => void this.#confirmReset()}
                  >
                    Confirm Reset
                  </button>
                  <button
                    type="button"
                    class="action-btn"
                    @click=${() => {
                      this.confirmingReset = false;
                    }}
                  >
                    Cancel
                  </button>
                </div>
              `
            : null
        }
      </div>
    `;
  }
}

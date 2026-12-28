import { css, html, type PropertyDeclarations, type TemplateResult } from "lit";
import { fetchFourByThreePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { fromBase64 } from "../lib/utils.ts";
import {
  type ConnectionsPlayState,
  type FourByThreeDefinition,
  type FourByThreePuzzle,
  type GameId,
  type PlayRecord,
  PuzzleStatus,
} from "../types.ts";
import { AsyncLoaderController, GameElement, gameBaseStyles } from "./base.ts";

interface BoardTile {
  id: number;
  word: string;
  isHub: boolean;
  categoryId: number | null;
}

interface DecodedCategory {
  id: number;
  difficulty: number;
  title: string;
  words: [string, string];
  cardIds: [number, number];
  definitions?: FourByThreeDefinition;
}

interface LoadedFourByThreeData {
  puzzle: FourByThreePuzzle;
  play: PlayRecord<ConnectionsPlayState> | undefined;
}

type FeedbackTone = "neutral" | "info" | "success" | "warning";

interface FeedbackMessage {
  text: string;
  tone: FeedbackTone;
}

const HUB_TILE_ID = 0;
const GROUP_SIZE = 3;
const DIFFICULTY_LABELS = ["Straightforward", "Moderate", "Tricky", "Devious"] as const;

const shuffleArray = <T>(items: T[]): T[] => {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const seededShuffle = <T>(items: T[], seedStr: string): T[] => {
  let seed = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    seed ^= seedStr.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    seed = Math.imul(seed, 1664525) + 1013904223;
    const j = (seed >>> 0) % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

export class FourByThreeGame extends GameElement {
  readonly gameId: GameId = "daily-four-by-three";

  static override properties: PropertyDeclarations = {
    tiles: { state: true },
    solvedCategories: { state: true },
    selectedIds: { state: true },
    guesses: { state: true },
    mistakes: { state: true },
    feedback: { state: true },
    confirmingReset: { state: true },
    showNotes: { state: true },
  };

  declare tiles: BoardTile[];
  declare solvedCategories: DecodedCategory[];
  declare selectedIds: number[];
  declare guesses: string[];
  declare mistakes: number;
  declare feedback: FeedbackMessage | null;
  declare confirmingReset: boolean;
  declare showNotes: boolean;

  #loader = new AsyncLoaderController<LoadedFourByThreeData>(this);
  #puzzle: FourByThreePuzzle | null = null;
  #hubWord = "";
  #allCategories: DecodedCategory[] = [];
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
        flex-wrap: wrap;
        gap: 0.5rem 0.75rem;
        font-size: 0.85rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
      }

      .meta-date {
        font-weight: 700;
        color: var(--text-primary);
      }

      .rule-hint {
        margin: 0;
        font-size: 0.84rem;
        color: var(--text-muted);
        text-align: center;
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
        opacity: 0.82;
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
        opacity: 0.94;
      }

      .hub-word-em {
        font-weight: 700;
        text-decoration: underline;
        text-underline-offset: 2px;
      }

      .category-notes {
        margin-top: 0.5rem;
        padding-top: 0.5rem;
        border-top: 1px solid currentColor;
        border-top-color: color-mix(in srgb, currentColor 22%, transparent);
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        font-size: 0.78rem;
        line-height: 1.4;
        text-align: left;
        opacity: 0.92;
      }

      .category-notes p {
        margin: 0;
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
        grid-template-columns: repeat(3, minmax(0, 1fr));
        grid-auto-rows: minmax(72px, 1fr);
        gap: 0.5rem;
      }

      .card-tile {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.2rem;
        padding: 0.55rem 0.45rem;
        border-radius: var(--radius-md);
        border: 1px solid var(--border-hairline);
        background: var(--bg-surface);
        color: var(--text-primary);
        font: inherit;
        font-weight: 700;
        font-size: clamp(0.76rem, 2.3vw, 0.92rem);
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

      .card-tile--hub-known {
        border: 1.5px dashed var(--border-strong);
        background: var(--bg-canvas);
      }

      .card-tile--selected {
        background: var(--accent-bg);
        border: 1.5px solid var(--accent-bg);
        color: var(--accent-text);
      }

      .card-tile--selected:hover {
        background: var(--accent-bg);
        opacity: 0.92;
      }

      .hub-caption {
        font-size: 0.68rem;
        font-weight: 600;
        color: var(--text-muted);
      }

      .card-tile--selected .hub-caption {
        color: var(--accent-text);
        opacity: 0.84;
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

      .completion-note {
        text-align: center;
        font-size: 0.9rem;
        font-weight: 600;
        color: var(--status-success);
        padding: 0.25rem 0;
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
        .category-banner {
          animation: none;
        }
        .card-tile,
        .feedback {
          transition: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.tiles = [];
    this.solvedCategories = [];
    this.selectedIds = [];
    this.guesses = [];
    this.mistakes = 0;
    this.feedback = null;
    this.confirmingReset = false;
    this.showNotes = false;
  }

  protected override async loadDate(date: string): Promise<void> {
    this.selectedIds = [];
    this.feedback = null;
    this.confirmingReset = false;
    this.showNotes = false;

    const data = await this.#loader.run(async () => {
      const [puzzle, play] = await Promise.all([
        fetchFourByThreePuzzle(date),
        db.getPlay<ConnectionsPlayState>(this.gameId, date),
      ]);
      return { puzzle, play };
    });

    if (!data) return;
    this.#hydrate(data.puzzle, data.play);
  }

  #decodePuzzle(puzzle: FourByThreePuzzle): {
    hubWord: string;
    categories: DecodedCategory[];
    allTiles: BoardTile[];
  } {
    const hubWord = fromBase64(puzzle.hubWord);
    const categories: DecodedCategory[] = [];
    const allTiles: BoardTile[] = [
      {
        id: HUB_TILE_ID,
        word: hubWord,
        isHub: true,
        categoryId: null,
      },
    ];

    let nextTileId = 1;
    for (const cat of puzzle.categories) {
      const w1 = fromBase64(cat.words[0]);
      const w2 = fromBase64(cat.words[1]);
      const id1 = nextTileId++;
      const id2 = nextTileId++;

      categories.push({
        id: cat.id,
        difficulty: cat.difficulty,
        title: fromBase64(cat.title),
        words: [w1, w2],
        cardIds: [id1, id2],
        definitions: cat.definitions
          ? {
              hubDefinition: fromBase64(cat.definitions.hubDefinition),
              firstWordDefinition: fromBase64(cat.definitions.firstWordDefinition),
              secondWordDefinition: fromBase64(cat.definitions.secondWordDefinition),
            }
          : undefined,
      });

      allTiles.push(
        { id: id1, word: w1, isHub: false, categoryId: cat.id },
        { id: id2, word: w2, isHub: false, categoryId: cat.id },
      );
    }

    return {
      hubWord,
      categories,
      allTiles: seededShuffle(allTiles, puzzle.printDate),
    };
  }

  #hydrate(puzzle: FourByThreePuzzle, play: PlayRecord<ConnectionsPlayState> | undefined): void {
    const decoded = this.#decodePuzzle(puzzle);
    this.#puzzle = puzzle;
    this.#hubWord = decoded.hubWord;
    this.#allCategories = decoded.categories;
    this.#startedAt = play?.started_at ?? new Date().toISOString();

    const solvedIds = play?.state.solvedCategoryIds ?? [];
    const solvedSet = new Set(solvedIds);

    this.solvedCategories = solvedIds
      .map((id) => decoded.categories.find((c) => c.id === id))
      .filter((c): c is DecodedCategory => c !== undefined);

    const isComplete = this.solvedCategories.length === decoded.categories.length;
    this.tiles = isComplete
      ? []
      : decoded.allTiles.filter((tile) => tile.isHub || !solvedSet.has(tile.categoryId ?? -1));

    this.guesses = play?.state.guesses ?? [];
    this.mistakes = play?.state.mistakes ?? 0;
    this.selectedIds = [];
    this.feedback = null;
    this.confirmingReset = false;
    this.showNotes = false;
  }

  #toggleTile(tileId: number): void {
    if (this.solvedCategories.length === this.#allCategories.length) return;
    if (this.selectedIds.includes(tileId)) {
      this.selectedIds = this.selectedIds.filter((id) => id !== tileId);
      return;
    }
    if (this.selectedIds.length >= GROUP_SIZE) return;
    this.selectedIds = [...this.selectedIds, tileId];
    this.feedback = null;
  }

  #shuffleTiles = (): void => {
    this.tiles = shuffleArray(this.tiles);
  };

  #deselectAll = (): void => {
    this.selectedIds = [];
    this.feedback = null;
  };

  #toggleNotes = (): void => {
    this.showNotes = !this.showNotes;
  };

  async #persistPlay(
    nextGuesses: string[],
    nextSolved: DecodedCategory[],
    nextMistakes: number,
  ): Promise<void> {
    if (!this.#puzzle) return;
    const total = this.#allCategories.length;
    const isCompleted = nextSolved.length === total;
    const status = isCompleted
      ? PuzzleStatus.Completed
      : nextGuesses.length > 0
        ? PuzzleStatus.InProgress
        : PuzzleStatus.NotAttempted;
    const now = new Date().toISOString();

    const record: PlayRecord<ConnectionsPlayState> = {
      game_id: this.gameId,
      print_date: this.date,
      status,
      won: isCompleted,
      attempts: nextGuesses.length,
      score: nextSolved.length,
      max_score: total,
      started_at: this.#startedAt ?? now,
      completed_at: isCompleted ? now : null,
      state: {
        guesses: nextGuesses,
        solvedCategoryIds: nextSolved.map((c) => c.id),
        mistakes: nextMistakes,
      },
    };

    await db.savePlay(record);
    this.emitProgress(status, {
      score: record.score,
      maxScore: record.max_score,
      won: record.won,
    });
  }

  #submitGuess = async (): Promise<void> => {
    if (!this.#puzzle || this.selectedIds.length !== GROUP_SIZE) return;

    const sortedIds = [...this.selectedIds].sort((a, b) => a - b);
    const guessKey = sortedIds.join(",");

    if (this.guesses.includes(guessKey)) {
      this.feedback = { text: "Already guessed", tone: "info" };
      return;
    }

    const nextGuesses = [...this.guesses, guessKey];
    const solvedIds = new Set(this.solvedCategories.map((c) => c.id));
    const unsolvedCategories = this.#allCategories.filter((c) => !solvedIds.has(c.id));

    const matchedCategory = unsolvedCategories.find((cat) => {
      const target = [HUB_TILE_ID, cat.cardIds[0], cat.cardIds[1]].sort((a, b) => a - b);
      return target.every((id, idx) => id === sortedIds[idx]);
    });

    if (matchedCategory) {
      const nextSolved = [...this.solvedCategories, matchedCategory];
      const nextSolvedIds = new Set(nextSolved.map((c) => c.id));
      const isComplete = nextSolved.length === this.#allCategories.length;

      this.guesses = nextGuesses;
      this.solvedCategories = nextSolved;
      this.selectedIds = [];
      this.tiles = isComplete
        ? []
        : this.tiles.filter((tile) => tile.isHub || !nextSolvedIds.has(tile.categoryId ?? -1));

      if (isComplete) {
        this.feedback = { text: "All four categories solved!", tone: "success" };
      } else if (nextSolved.length === 1) {
        this.feedback = {
          text: `Found! "${this.#hubWord}" stays on the board as the shared hub word.`,
          tone: "success",
        };
      } else {
        this.feedback = { text: matchedCategory.title, tone: "success" };
      }

      await this.#persistPlay(nextGuesses, nextSolved, this.mistakes);
      return;
    }

    // Check "One away": 2 of the 3 selected tiles belong to the same unsolved category ({hub, w1, w2}).
    const selectedSet = new Set(sortedIds);
    const isOneAway = unsolvedCategories.some((cat) => {
      const members = [HUB_TILE_ID, cat.cardIds[0], cat.cardIds[1]];
      const overlap = members.filter((id) => selectedSet.has(id)).length;
      return overlap === GROUP_SIZE - 1;
    });

    const nextMistakes = this.mistakes + 1;
    this.guesses = nextGuesses;
    this.mistakes = nextMistakes;
    this.feedback = isOneAway
      ? { text: "One away...", tone: "warning" }
      : { text: "Not a match", tone: "neutral" };

    await this.#persistPlay(nextGuesses, this.solvedCategories, nextMistakes);
  };

  #requestReset = (): void => {
    this.confirmingReset = true;
  };

  #cancelReset = (): void => {
    this.confirmingReset = false;
  };

  #confirmReset = async (): Promise<void> => {
    if (!this.#puzzle) return;
    await db.deletePlay(this.gameId, this.date);
    this.emitProgress(PuzzleStatus.NotAttempted, {
      score: 0,
      maxScore: this.#allCategories.length,
      won: false,
    });
    this.#hydrate(this.#puzzle, undefined);
  };

  #retryLoad = (): void => {
    if (this.date) {
      void this.loadDate(this.date);
    }
  };

  override render(): TemplateResult {
    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return this.renderLoadingState(`Loading Four by Three for ${this.date || "today"}...`);
    }

    if (this.#loader.status === "error" || !this.#puzzle) {
      return this.renderErrorState(
        this.#loader.errorMessage || "Unable to load puzzle.",
        this.#retryLoad,
      );
    }

    const totalCategories = this.#allCategories.length;
    const isComplete = this.solvedCategories.length === totalCategories;
    const hubDiscovered = this.solvedCategories.length > 0;
    const hasProgress = this.guesses.length > 0 || this.solvedCategories.length > 0;
    const hasNotes = this.solvedCategories.some((c) => Boolean(c.definitions));
    const feedbackClass = this.feedback ? `feedback feedback--${this.feedback.tone}` : "feedback";

    return html`
      <div class="board">
        <div class="meta-bar">
          <div>
            <span class="meta-date">${this.#puzzle.printDate}</span>
            ${this.#puzzle.author ? html` <span>· By ${this.#puzzle.author}</span>` : null}
          </div>
          <div>
            <span>Solved ${this.solvedCategories.length}/${totalCategories}</span>
            <span> · </span>
            <span>Mistakes ${this.mistakes}</span>
          </div>
        </div>

        ${
          !isComplete
            ? html`
                <p class="rule-hint">
                  ${
                    hubDiscovered
                      ? `Find the remaining groups of 3 using "${this.#hubWord}" in each.`
                      : "Find 4 groups of 3 words — one shared hub word belongs to all 4."
                  }
                </p>
              `
            : null
        }

        <div class=${feedbackClass} role="status" aria-live="polite">
          ${this.feedback?.text ?? ""}
        </div>

        ${
          this.solvedCategories.length > 0
            ? html`
                <div class="categories">
                  ${this.solvedCategories.map((cat) => {
                    const tierIndex = Math.min(Math.max(cat.difficulty, 0), 3);
                    const tierLabel = DIFFICULTY_LABELS[tierIndex] ?? "";
                    return html`
                      <div class="category-banner category-${tierIndex}">
                        <span class="category-tier">${tierLabel}</span>
                        <h3 class="category-title">${cat.title}</h3>
                        <p class="category-words">
                          <span class="hub-word-em">${this.#hubWord}</span>, ${cat.words[0]},
                          ${cat.words[1]}
                        </p>
                        ${
                          this.showNotes && cat.definitions
                            ? html`
                                <div class="category-notes">
                                  <p>
                                    <strong>${this.#hubWord}:</strong>
                                    ${cat.definitions.hubDefinition}
                                  </p>
                                  <p>
                                    <strong>${cat.words[0]}:</strong>
                                    ${cat.definitions.firstWordDefinition}
                                  </p>
                                  <p>
                                    <strong>${cat.words[1]}:</strong>
                                    ${cat.definitions.secondWordDefinition}
                                  </p>
                                </div>
                              `
                            : null
                        }
                      </div>
                    `;
                  })}
                </div>
              `
            : null
        }
        ${
          isComplete
            ? html`
                <div class="completion-note">
                  Solved in ${this.guesses.length}
                  ${this.guesses.length === 1 ? "guess" : "guesses"} · ${this.mistakes}
                  ${this.mistakes === 1 ? "mistake" : "mistakes"} · Hub: ${this.#hubWord}
                </div>
              `
            : html`
                <div class="cards-grid" role="group" aria-label="Four by Three words">
                  ${this.tiles.map((tile) => {
                    const isSelected = this.selectedIds.includes(tile.id);
                    const isKnownHub = tile.isHub && hubDiscovered;
                    const tileClasses = [
                      "card-tile",
                      isKnownHub ? "card-tile--hub-known" : "",
                      isSelected ? "card-tile--selected" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");

                    return html`
                      <button
                        type="button"
                        class=${tileClasses}
                        aria-pressed=${isSelected ? "true" : "false"}
                        aria-label=${isKnownHub ? `${tile.word}, shared hub word` : tile.word}
                        @click=${() => this.#toggleTile(tile.id)}
                      >
                        <span>${tile.word}</span>
                        ${isKnownHub ? html`<span class="hub-caption">Shared hub</span>` : null}
                      </button>
                    `;
                  })}
                </div>
              `
        }
        ${
          this.confirmingReset
            ? html`
                <div class="reset-confirm" role="region" aria-label="Confirm puzzle reset">
                  <span>Reset progress for this puzzle?</span>
                  <button
                    type="button"
                    class="action-btn action-btn--danger"
                    @click=${this.#confirmReset}
                  >
                    Reset Puzzle
                  </button>
                  <button type="button" class="action-btn" @click=${this.#cancelReset}>
                    Cancel
                  </button>
                </div>
              `
            : html`
                <div class="controls">
                  ${
                    !isComplete
                      ? html`
                          <button type="button" class="action-btn" @click=${this.#shuffleTiles}>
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
                            ?disabled=${this.selectedIds.length !== GROUP_SIZE}
                            @click=${this.#submitGuess}
                          >
                            Submit
                          </button>
                        `
                      : null
                  }
                  ${
                    hasNotes
                      ? html`
                          <button type="button" class="action-btn" @click=${this.#toggleNotes}>
                            ${this.showNotes ? "Hide Notes" : "Show Notes"}
                          </button>
                        `
                      : null
                  }
                  ${
                    hasProgress
                      ? html`
                          <button type="button" class="action-btn" @click=${this.#requestReset}>
                            Reset
                          </button>
                        `
                      : null
                  }
                </div>
              `
        }
      </div>
    `;
  }
}

customElements.define("four-by-three-game", FourByThreeGame);

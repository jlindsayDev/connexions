import { html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { fetchFourByThreePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { fromBase64, seededShuffle } from "../lib/utils.ts";
import fourByThreeCss from "../styles/four-by-three.css?inline";
import { cssSheet, sharedStyles } from "../styles/index.ts";
import {
  type ConnectionsPlayState,
  type FourByThreeDefinition,
  type FourByThreePuzzle,
  type GameId,
  type PlayRecord,
  PuzzleStatus,
} from "../types.ts";
import {
  AsyncLoaderController,
  DIFFICULTY_LABELS,
  type FeedbackMessage,
  GameElement,
} from "./base.ts";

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

const HUB_TILE_ID = 0;
const GROUP_SIZE = 3;

export class FourByThreeGame extends GameElement {
  readonly gameId: GameId = "daily-four-by-three";

  static override styles = [sharedStyles, cssSheet(fourByThreeCss)];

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
      { id: HUB_TILE_ID, word: hubWord, isHub: true, categoryId: null },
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

    return { hubWord, categories, allTiles: seededShuffle(allTiles, puzzle.printDate) };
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

  /* Shuffle and Deselect handlers paused while evaluating mobile controls:
  #shuffleTiles = (): void => {
    this.tiles = shuffleArray(this.tiles);
  };

  #deselectAll = (): void => {
    this.selectedIds = [];
    this.feedback = null;
  };
  */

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

    const selectedSet = new Set(sortedIds);
    const isOneAway = unsolvedCategories.some((cat) => {
      const members = [HUB_TILE_ID, cat.cardIds[0], cat.cardIds[1]];
      return members.filter((id) => selectedSet.has(id)).length === GROUP_SIZE - 1;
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
    if (this.date) void this.loadDate(this.date);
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

    return html`
      <div class="board">
        ${this.renderMetaBar(
          this.#puzzle.printDate,
          `Solved ${this.solvedCategories.length}/${totalCategories} · Mistakes ${this.mistakes}`,
          this.#puzzle.author ? `By ${this.#puzzle.author}` : undefined,
        )}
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
            : nothing
        }
        ${this.renderFeedback(this.feedback)}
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
                            : nothing
                        }
                      </div>
                    `;
                  })}
                </div>
              `
            : nothing
        }
        ${
          !isComplete
            ? html`
                <div class="cards-grid" role="group" aria-label="Four by Three words">
                  ${this.tiles.map((tile) => {
                    const isSelected = this.selectedIds.includes(tile.id);
                    const isKnownHub = tile.isHub && hubDiscovered;
                    return html`
                      <button
                        type="button"
                        class=${classMap({
                          "card-tile": true,
                          "card-tile--hub-known": isKnownHub,
                          "card-tile--selected": isSelected,
                        })}
                        aria-pressed=${isSelected ? "true" : "false"}
                        aria-label=${isKnownHub ? `${tile.word}, shared hub word` : tile.word}
                        @click=${() => this.#toggleTile(tile.id)}
                      >
                        <span>${tile.word}</span>
                        ${isKnownHub ? html`<span class="hub-caption">Shared hub</span>` : nothing}
                      </button>
                    `;
                  })}
                </div>
              `
            : this.renderVictorySummary(
                "All 4 categories solved",
                `${this.guesses.length} ${this.guesses.length === 1 ? "guess" : "guesses"} · ${this.mistakes} ${this.mistakes === 1 ? "mistake" : "mistakes"} · Hub: ${this.#hubWord}`,
                html`
                  ${
                    hasNotes
                      ? html`
                          <button type="button" class="action-btn" @click=${this.#toggleNotes}>
                            ${this.showNotes ? "Hide Notes" : "Show Notes"}
                          </button>
                        `
                      : nothing
                  }
                  <button type="button" class="action-btn" @click=${this.#requestReset}>
                    Play Again
                  </button>
                `,
              )
        }
        ${
          this.confirmingReset
            ? this.renderResetConfirm(
                "Reset progress for this puzzle?",
                this.#confirmReset,
                this.#cancelReset,
                "Reset Puzzle",
              )
            : !isComplete
              ? html`
                  <div class="controls controls--thumb">
                    <!-- Shuffle and Deselect commented out while evaluating thumb-zone controls
                    <button type="button" class="action-btn" @click=\${this.#shuffleTiles}>
                      Shuffle
                    </button>
                    <button
                      type="button"
                      class="action-btn"
                      ?disabled=\${this.selectedIds.length === 0}
                      @click=\${this.#deselectAll}
                    >
                      Deselect
                    </button>
                    -->
                    <button
                      type="button"
                      class="action-btn action-btn--primary"
                      ?disabled=${this.selectedIds.length !== GROUP_SIZE}
                      @click=${this.#submitGuess}
                    >
                      Submit
                    </button>
                    ${
                      hasNotes
                        ? html`
                            <button type="button" class="action-btn" @click=${this.#toggleNotes}>
                              ${this.showNotes ? "Hide Notes" : "Show Notes"}
                            </button>
                          `
                        : nothing
                    }
                    ${
                      hasProgress
                        ? html`
                            <button type="button" class="action-btn" @click=${this.#requestReset}>
                              Reset
                            </button>
                          `
                        : nothing
                    }
                  </div>
                `
              : nothing
        }
      </div>
    `;
  }
}

customElements.define("four-by-three-game", FourByThreeGame);

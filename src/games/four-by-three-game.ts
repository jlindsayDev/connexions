import { html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { copyToClipboard, fetchFourByThreePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { deleteRemotePlay, pushPlayAfterMove, syncPlayOnLoad } from "../lib/sync.ts";
import {
  fromBase64,
  getFourByThreePuzzleNumber,
  seededShuffle,
  TIER_EMOJIS,
} from "../lib/utils.ts";
import fourByThreeCss from "../styles/four-by-three.css?inline";
import { cssSheet, sharedStyles } from "../styles/index.ts";
import {
  type FourByThreeDefinition,
  type FourByThreePlayState,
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
  play: PlayRecord<FourByThreePlayState> | undefined;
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
    shareCopied: { state: true },
  };

  declare tiles: BoardTile[];
  declare solvedCategories: DecodedCategory[];
  declare selectedIds: number[];
  declare guesses: string[];
  declare mistakes: number;
  declare feedback: FeedbackMessage | null;
  declare confirmingReset: boolean;
  declare showNotes: boolean;
  declare shareCopied: boolean;

  #loader = new AsyncLoaderController<LoadedFourByThreeData>(this);
  #puzzle: FourByThreePuzzle | null = null;
  #hubWord = "";
  #allCategories: DecodedCategory[] = [];
  #startedAt: string | null = null;
  #shareResetTimer: ReturnType<typeof setTimeout> | null = null;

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
    this.shareCopied = false;
  }

  override disconnectedCallback(): void {
    if (this.#shareResetTimer !== null) {
      clearTimeout(this.#shareResetTimer);
      this.#shareResetTimer = null;
    }
    super.disconnectedCallback();
  }

  protected override async loadDate(date: string): Promise<void> {
    this.selectedIds = [];
    this.feedback = null;
    this.confirmingReset = false;
    this.showNotes = false;
    this.shareCopied = false;

    const data = await this.#loader.run(async () => {
      const [puzzle, localPlay] = await Promise.all([
        fetchFourByThreePuzzle(date),
        db.getPlay<FourByThreePlayState>(this.gameId, date),
      ]);
      const play = await syncPlayOnLoad(this.gameId, date, localPlay);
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

  #hydrate(puzzle: FourByThreePuzzle, play: PlayRecord<FourByThreePlayState> | undefined): void {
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
    const remainingTiles = isComplete
      ? []
      : decoded.allTiles.filter((tile) => tile.isHub || !solvedSet.has(tile.categoryId ?? -1));
    this.tiles =
      this.solvedCategories.length > 0 ? this.#centerHubTile(remainingTiles) : remainingTiles;

    this.guesses = play?.state.guesses ?? [];
    this.mistakes = play?.state.mistakes ?? 0;
    this.selectedIds = [];
    this.feedback = null;
    this.confirmingReset = false;
    this.showNotes = false;
    this.shareCopied = false;
  }

  #centerHubTile(tiles: BoardTile[]): BoardTile[] {
    const hubTile = tiles.find((tile) => tile.isHub);
    if (!hubTile) return tiles;
    const others = tiles.filter((tile) => !tile.isHub);
    const mid = Math.floor(others.length / 2);
    return [...others.slice(0, mid), hubTile, ...others.slice(mid)];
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

    const record: PlayRecord<FourByThreePlayState> = {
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
    void pushPlayAfterMove(record);
  }

  #submitGuess = async (): Promise<void> => {
    if (!this.#puzzle || this.selectedIds.length !== GROUP_SIZE) return;

    const sortedIds = this.selectedIds.toSorted((a, b) => a - b);
    const guessKey = sortedIds.join(",");

    if (this.guesses.includes(guessKey)) {
      this.feedback = { text: "Already guessed", tone: "info" };
      return;
    }

    const nextGuesses = [...this.guesses, guessKey];
    const solvedIds = new Set(this.solvedCategories.map((c) => c.id));
    const unsolvedCategories = this.#allCategories.filter((c) => !solvedIds.has(c.id));

    const matchedCategory = unsolvedCategories.find((cat) => {
      const target = [HUB_TILE_ID, cat.cardIds[0], cat.cardIds[1]].toSorted((a, b) => a - b);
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
        : this.#centerHubTile(
            this.tiles.filter((tile) => tile.isHub || !nextSolvedIds.has(tile.categoryId ?? -1)),
          );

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
    void deleteRemotePlay(this.gameId, this.date);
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

  #buildShareText(): string {
    if (!this.#puzzle) return "";

    const tileTierById = new Map<number, number>();
    for (const cat of this.#allCategories) {
      const tier = Math.min(Math.max(cat.difficulty, 0), 3);
      tileTierById.set(cat.cardIds[0], tier);
      tileTierById.set(cat.cardIds[1], tier);
    }

    const emojiRows = this.guesses.map((guessStr) => {
      const ids = guessStr
        .split(",")
        .map((part) => Number.parseInt(part, 10))
        .filter((id) => !Number.isNaN(id));

      const matched = this.#allCategories.find((cat) => {
        const target = [HUB_TILE_ID, cat.cardIds[0], cat.cardIds[1]].toSorted((a, b) => a - b);
        const sorted = ids.toSorted((a, b) => a - b);
        return target.length === sorted.length && target.every((id, idx) => id === sorted[idx]);
      });

      if (matched) {
        const tier = Math.min(Math.max(matched.difficulty, 0), 3);
        return (TIER_EMOJIS[tier] ?? "⬜").repeat(GROUP_SIZE);
      }

      return ids
        .map((id) => {
          if (id === HUB_TILE_ID) return "⬜";
          const tier = tileTierById.get(id);
          return tier !== undefined ? (TIER_EMOJIS[tier] ?? "⬜") : "⬜";
        })
        .join("");
    });

    const puzzleNumber = getFourByThreePuzzleNumber(this.#puzzle.printDate);
    const puzzleLine =
      puzzleNumber !== null
        ? `Puzzle #${puzzleNumber} (${this.#puzzle.printDate})`
        : this.#puzzle.printDate;

    return ["Four by Three", puzzleLine, ...emojiRows].join("\n");
  }

  #shareResults = async (): Promise<void> => {
    const text = this.#buildShareText();
    if (!text) return;
    const copied = await copyToClipboard(text);
    if (copied) {
      this.shareCopied = true;
      this.feedback = { text: "Results copied to clipboard.", tone: "success" };
      if (this.#shareResetTimer !== null) {
        clearTimeout(this.#shareResetTimer);
      }
      this.#shareResetTimer = setTimeout(() => {
        this.shareCopied = false;
        this.#shareResetTimer = null;
      }, 2000);
    } else {
      this.feedback = { text: "Unable to copy results to clipboard.", tone: "warning" };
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
    const hasNotes = this.solvedCategories.some((c) => Boolean(c.definitions));
    const displayTiles = hubDiscovered ? this.#centerHubTile(this.tiles) : this.tiles;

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
                <div
                  class=${classMap({
                    "cards-grid": true,
                    "cards-grid--hub-center": hubDiscovered,
                    "cards-grid--count-7": hubDiscovered && displayTiles.length === 7,
                    "cards-grid--count-5": hubDiscovered && displayTiles.length === 5,
                    "cards-grid--count-3": hubDiscovered && displayTiles.length === 3,
                  })}
                  role="group"
                  aria-label="Four by Three words"
                >
                  ${displayTiles.map((tile) => {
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
                        ${this.renderCardWord(tile.word)}
                        ${isKnownHub ? html`<span class="hub-caption">Shared hub</span>` : nothing}
                      </button>
                    `;
                  })}
                </div>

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
                    Guess
                  </button>
                </div>
              `
            : html`
                ${this.renderVictorySummary(
                  "All 4 categories solved",
                  `${this.guesses.length} ${this.guesses.length === 1 ? "guess" : "guesses"} · ${this.mistakes} ${this.mistakes === 1 ? "mistake" : "mistakes"} · Hub: ${this.#hubWord}`,
                  html`
                    <button
                      type="button"
                      class="action-btn action-btn--primary"
                      @click=${this.#shareResults}
                    >
                      ${this.shareCopied ? "Copied!" : "Share"}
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
                    <button type="button" class="action-btn" @click=${this.#requestReset}>
                      Play Again
                    </button>
                  `,
                )}
                ${
                  this.confirmingReset
                    ? this.renderResetConfirm(
                        "Clear saved progress and play again?",
                        this.#confirmReset,
                        this.#cancelReset,
                        "Play Again",
                      )
                    : nothing
                }
              `
        }
      </div>
    `;
  }
}

customElements.define("four-by-three-game", FourByThreeGame);

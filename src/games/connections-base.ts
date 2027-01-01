import { html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { copyToClipboard } from "../lib/client.ts";
import { resolveConnectionsPlayState, resolvePositionGuess } from "../lib/connections-state.ts";
import * as db from "../lib/db.ts";
import { deleteRemotePlay, pushPlayAfterMove, syncPlayOnLoad } from "../lib/sync.ts";
import { fromBase64, TIER_EMOJIS } from "../lib/utils.ts";
import { sharedStyles } from "../styles/index.ts";
import {
  type Card,
  type Category,
  type ConnectionsDifficulty,
  type ConnectionsPlayState,
  type PlayRecord,
  type Puzzle as PuzzleData,
  PuzzleStatus,
} from "../types.ts";
import {
  AsyncLoaderController,
  DIFFICULTY_LABELS,
  type FeedbackMessage,
  GameElement,
} from "./base.ts";

interface LoadedConnectionsData {
  puzzle: PuzzleData;
  play: PlayRecord<ConnectionsPlayState> | undefined;
}

const DIFFICULTY_MODES: readonly {
  id: ConnectionsDifficulty;
  label: string;
  hint: string;
}[] = [
  {
    id: "easy",
    label: "Easy",
    hint: "Easy: wrong guesses highlight cards with their category color.",
  },
  {
    id: "normal",
    label: "Normal",
    hint: "Normal: shows One Away and Even Split hints.",
  },
  {
    id: "hard",
    label: "Hard",
    hint: "Hard: hides One Away and Even Split hints.",
  },
];

/**
 * Shared Lit base class for Daily Connections (4x4) and Weekly Connections (3x3).
 * Both variants share identical styles, components, difficulty modes, hints,
 * share formatting, and ID-free position/difficulty play state persistence.
 */
export abstract class ConnectionsBaseGame extends GameElement {
  abstract readonly shareTitle: string;
  abstract readonly groupSize: number;
  abstract readonly gridColumns: number;
  protected abstract fetchPuzzleForDate(date: string): Promise<PuzzleData>;

  static override styles = [sharedStyles];

  static override properties: PropertyDeclarations = {
    cards: { state: true },
    guessedCategories: { state: true },
    selectedPositions: { state: true },
    guesses: { state: true },
    mistakes: { state: true },
    difficulty: { state: true },
    feedback: { state: true },
    confirmingReset: { state: true },
    shareCopied: { state: true },
  };

  declare cards: Card[];
  declare guessedCategories: Category[];
  declare selectedPositions: number[];
  declare guesses: string[];
  declare mistakes: number;
  declare difficulty: ConnectionsDifficulty;
  declare feedback: FeedbackMessage | null;
  declare confirmingReset: boolean;
  declare shareCopied: boolean;

  #loader = new AsyncLoaderController<LoadedConnectionsData>(this);
  #puzzle: PuzzleData | null = null;
  #positionToDifficulty = new Map<number, number>();
  #startedAt: string | null = null;
  #shareResetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.cards = [];
    this.guessedCategories = [];
    this.selectedPositions = [];
    this.guesses = [];
    this.mistakes = 0;
    this.difficulty = "normal";
    this.feedback = null;
    this.confirmingReset = false;
    this.shareCopied = false;
  }

  override disconnectedCallback(): void {
    if (this.#shareResetTimer !== null) {
      clearTimeout(this.#shareResetTimer);
      this.#shareResetTimer = null;
    }
    super.disconnectedCallback();
  }

  protected get currentPuzzle(): PuzzleData | null {
    return this.#puzzle;
  }

  protected onDateChanged(): void {
    // Optional subclass hook when a new puzzle date begins loading.
  }

  protected renderExtraControl(): TemplateResult | typeof nothing {
    return nothing;
  }

  protected renderAlternateView(): TemplateResult | null {
    return null;
  }

  protected override async loadDate(date: string): Promise<void> {
    this.onDateChanged();
    this.selectedPositions = [];
    this.difficulty = "normal";
    this.feedback = null;
    this.confirmingReset = false;
    this.shareCopied = false;
    this.#startedAt = null;

    const loaded = await this.#loader.run(async () => {
      const [puzzle, localPlay] = await Promise.all([
        this.fetchPuzzleForDate(date),
        db.getPlay<ConnectionsPlayState>(this.gameId, date),
      ]);
      const play = await syncPlayOnLoad(this.gameId, date, localPlay);
      return { puzzle, play };
    });

    if (!loaded) return;

    this.#puzzle = loaded.puzzle;
    this.#positionToDifficulty = new Map<number, number>();
    for (const category of loaded.puzzle.categories) {
      for (const card of category.cards) {
        this.#positionToDifficulty.set(card.position, category.difficulty);
      }
    }

    const saved = loaded.play;
    this.#startedAt = saved?.started_at ?? null;
    this.mistakes = saved?.state.mistakes ?? 0;
    this.difficulty = saved?.state.difficulty ?? "normal";

    const resolved = resolveConnectionsPlayState(loaded.puzzle, saved?.state);
    this.guesses = resolved.guesses;
    this.guessedCategories = resolved.solvedCategories;

    const solvedDifficultySet = new Set(resolved.solvedDifficulties);
    this.cards = loaded.puzzle.categories
      .filter((category) => !solvedDifficultySet.has(category.difficulty))
      .flatMap((category) => category.cards)
      .toSorted((a, b) => a.position - b.position);

    // Rewrite any healed pre-v4 play record into the clean ID-free format once.
    if (saved && resolved.healed) {
      void this.#persistPlay();
    }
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
        solvedDifficulties: this.guessedCategories.map((c) => c.difficulty),
        mistakes: this.mistakes,
        difficulty: this.difficulty,
      },
    };

    await db.savePlay(record);
    this.emitProgress(status, { score, maxScore, won: completed });
    void pushPlayAfterMove(record);
  }

  #setDifficulty(mode: ConnectionsDifficulty): void {
    if (this.guesses.length > 0) return;
    this.difficulty = mode;
    const selected = DIFFICULTY_MODES.find((entry) => entry.id === mode);
    this.feedback = selected ? { text: selected.hint, tone: "info" } : null;
  }

  #getHintedPositions(): Set<number> {
    const hinted = new Set<number>();
    if (!this.#puzzle || this.difficulty !== "easy" || this.guesses.length === 0) return hinted;
    for (const guessStr of this.guesses) {
      for (const { card } of resolvePositionGuess(this.#puzzle, guessStr)) {
        hinted.add(card.position);
      }
    }
    return hinted;
  }

  #toggleCard(position: number): void {
    this.confirmingReset = false;
    if (this.selectedPositions.includes(position)) {
      this.selectedPositions = this.selectedPositions.filter((pos) => pos !== position);
      return;
    }
    if (this.selectedPositions.length >= this.groupSize) return;
    this.selectedPositions = [...this.selectedPositions, position];
  }

  #submitGuess = async (): Promise<void> => {
    if (!this.#puzzle || this.selectedPositions.length !== this.groupSize) return;

    const guessStr = this.selectedPositions.toSorted((a, b) => a - b).join(",");
    if (this.guesses.includes(guessStr)) {
      this.feedback = { text: "Already guessed that combination.", tone: "info" };
      return;
    }

    const selectedEntries = resolvePositionGuess(this.#puzzle, guessStr);
    if (selectedEntries.length !== this.groupSize) return;

    const grouped = Map.groupBy(selectedEntries, (entry) => entry.category.difficulty);
    this.guesses = [...this.guesses, guessStr];

    if (grouped.size === 1) {
      const solvedDifficulty = grouped.keys().next().value;
      const solvedCategory = this.#puzzle.categories.find((c) => c.difficulty === solvedDifficulty);
      if (!solvedCategory || solvedDifficulty === undefined) return;

      const solvedPositions = new Set(solvedCategory.cards.map((c) => c.position));
      this.guessedCategories = [...this.guessedCategories, solvedCategory];
      this.cards = this.cards.filter((card) => !solvedPositions.has(card.position));
      this.selectedPositions = [];

      const isComplete = this.guessedCategories.length === this.#puzzle.categories.length;
      this.feedback = {
        text: isComplete ? "Puzzle complete!" : `Found: ${fromBase64(solvedCategory.title)}`,
        tone: "success",
      };

      await this.#persistPlay();
      return;
    }

    this.mistakes += 1;

    if (this.difficulty === "hard") {
      this.feedback = { text: "Not quite. Try another grouping.", tone: "neutral" };
    } else if (grouped.size === 2) {
      const hasSingleton = grouped.values().some((items) => items.length === 1);
      this.feedback = hasSingleton
        ? { text: "One away.", tone: "warning" }
        : { text: "Even split.", tone: "neutral" };
    } else {
      this.feedback = { text: "Not quite. Try another grouping.", tone: "neutral" };
    }

    await this.#persistPlay();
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

    this.guessedCategories = [];
    this.selectedPositions = [];
    this.guesses = [];
    this.mistakes = 0;
    this.difficulty = "normal";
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
  };

  #retryLoad = (): void => {
    void this.loadDate(this.date);
  };

  #buildShareText(): string {
    if (!this.#puzzle) return "";

    const puzzle = this.#puzzle;
    const emojiRows = this.guesses.map((guessStr) =>
      resolvePositionGuess(puzzle, guessStr)
        .map(({ category }) => TIER_EMOJIS[category.difficulty] ?? "⬜")
        .join(""),
    );

    const puzzleLine =
      this.#puzzle.sourceId > 0
        ? `Puzzle #${this.#puzzle.sourceId} (${this.#puzzle.printDate})`
        : this.#puzzle.printDate;

    return [this.shareTitle, puzzleLine, ...emojiRows].join("\n");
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
    if (!this.date) {
      return this.renderEmptyDateState();
    }

    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return this.renderLoadingState(`Loading puzzle for ${this.date}...`);
    }

    if (this.#loader.status === "error" || !this.#puzzle) {
      return this.renderErrorState(
        this.#loader.errorMessage || `No puzzle available for ${this.date}.`,
        this.#retryLoad,
      );
    }

    const alternateView = this.renderAlternateView();
    if (alternateView) return alternateView;

    const totalCategories = this.#puzzle.categories.length;
    const isComplete = totalCategories > 0 && this.guessedCategories.length === totalCategories;
    const guessCount = this.guesses.length;
    const canSelectDifficulty = !isComplete && guessCount === 0;
    const difficultyLabel =
      DIFFICULTY_MODES.find((entry) => entry.id === this.difficulty)?.label ?? "Normal";
    const metaParts: string[] = [];
    if (this.#puzzle.author) metaParts.push(this.#puzzle.author);
    if (guessCount > 0 && this.difficulty !== "normal") metaParts.push(difficultyLabel);
    metaParts.push(`${guessCount} ${guessCount === 1 ? "guess" : "guesses"}`);
    const rightMeta = metaParts.join(" · ");

    const hintedPositions = this.#getHintedPositions();
    const victoryMeta = `Completed in ${guessCount} ${guessCount === 1 ? "guess" : "guesses"} · ${this.mistakes} ${this.mistakes === 1 ? "mistake" : "mistakes"}${this.difficulty !== "normal" ? ` · ${difficultyLabel}` : ""}`;

    return html`
      <div class="board" style="--grid-columns: ${this.gridColumns}">
        ${this.renderMetaBar(this.#puzzle.printDate, rightMeta)}
        ${
          canSelectDifficulty
            ? html`
                <div class="difficulty-bar">
                  <span class="difficulty-label" id="difficulty-label">Difficulty</span>
                  <div
                    class="difficulty-group"
                    role="radiogroup"
                    aria-labelledby="difficulty-label"
                  >
                    ${DIFFICULTY_MODES.map(
                      (mode) => html`
                        <button
                          type="button"
                          role="radio"
                          class=${classMap({
                            "difficulty-option": true,
                            "difficulty-option--active": this.difficulty === mode.id,
                          })}
                          aria-checked=${this.difficulty === mode.id ? "true" : "false"}
                          title=${mode.hint}
                          @click=${() => this.#setDifficulty(mode.id)}
                        >
                          ${mode.label}
                        </button>
                      `,
                    )}
                  </div>
                </div>
              `
            : nothing
        }
        ${this.renderFeedback(this.feedback)}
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
            : nothing
        }
        ${
          !isComplete
            ? html`
                <div class="cards-grid" role="group" aria-label="Puzzle words">
                  ${this.cards.map((card) => {
                    const selected = this.selectedPositions.includes(card.position);
                    const hintedTier = hintedPositions.has(card.position)
                      ? this.#positionToDifficulty.get(card.position)
                      : undefined;
                    const hintLabel =
                      hintedTier !== undefined
                        ? `${DIFFICULTY_LABELS[hintedTier] ?? `Tier ${hintedTier + 1}`} category`
                        : undefined;
                    return html`
                      <button
                        type="button"
                        class=${classMap({
                          "card-tile": true,
                          "card-tile--selected": selected,
                          "card-tile--hint-0": hintedTier === 0,
                          "card-tile--hint-1": hintedTier === 1,
                          "card-tile--hint-2": hintedTier === 2,
                          "card-tile--hint-3": hintedTier === 3,
                        })}
                        aria-pressed=${selected ? "true" : "false"}
                        title=${hintLabel ?? nothing}
                        @click=${() => this.#toggleCard(card.position)}
                      >
                        ${this.renderCardWord(fromBase64(card.content))}
                      </button>
                    `;
                  })}
                </div>

                <div class="controls controls--thumb">
                  <button
                    type="button"
                    class="action-btn action-btn--primary"
                    ?disabled=${this.selectedPositions.length !== this.groupSize}
                    @click=${this.#submitGuess}
                  >
                    Guess
                  </button>
                </div>
              `
            : html`
                ${this.renderVictorySummary(
                  `All ${totalCategories} categories solved`,
                  victoryMeta,
                  html`
                    <button
                      type="button"
                      class="action-btn action-btn--primary"
                      @click=${this.#shareResults}
                    >
                      ${this.shareCopied ? "Copied!" : "Share"}
                    </button>
                    ${this.renderExtraControl()}
                    <button type="button" class="action-btn" @click=${this.#requestReset}>
                      Play Again
                    </button>
                  `,
                )}
                ${
                  this.confirmingReset
                    ? this.renderResetConfirm(
                        "Clear saved guesses and play again?",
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

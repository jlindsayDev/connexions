import { html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { fetchWordlePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { deleteRemotePlay, pushPlayAfterMove, syncPlayOnLoad } from "../lib/sync.ts";
import { fromBase64 } from "../lib/utils.ts";
import {
  computeRemainingSolutionCounts,
  isValidWordleSolution,
  validateHardModeGuess,
} from "../lib/wordle-words.ts";
import {
  type GameId,
  type PlayRecord,
  PuzzleStatus,
  type WordlePlayState,
  type WordlePuzzle,
} from "../types.ts";
import { AsyncLoaderController } from "./base.ts";
import {
  buildKeyboardStates,
  evaluateWord,
  formatWordleEmojiRow,
  WordleBaseGame,
} from "./wordle-base.ts";

interface LoadedWordleData {
  puzzle: WordlePuzzle;
  play: PlayRecord<WordlePlayState> | undefined;
}

const MAX_GUESSES = 6;
const WIN_PRAISE = [
  "Genius!",
  "Magnificent!",
  "Impressive!",
  "Splendid!",
  "Great!",
  "Phew!",
] as const;

const NUMBER_FORMATTER = new Intl.NumberFormat("en-US");
const PLURAL_RULES = new Intl.PluralRules("en-US");

const WORDLE_MODES: readonly { hardMode: boolean; label: string; hint: string }[] = [
  {
    hardMode: true,
    label: "Hard",
    hint: "Hard: revealed hints must be used in all subsequent guesses.",
  },
  {
    hardMode: false,
    label: "Normal",
    hint: "Normal: any valid solution word may be guessed.",
  },
];

const formatRemainingLabel = (count: number): string => {
  const noun = PLURAL_RULES.select(count) === "one" ? "solution" : "solutions";
  return `${NUMBER_FORMATTER.format(count)} valid ${noun} remaining`;
};

export class WordleGame extends WordleBaseGame {
  readonly gameId: GameId = "daily-wordle";

  static override properties: PropertyDeclarations = {
    ...WordleBaseGame.properties,
    guesses: { state: true },
    won: { state: true },
    hardMode: { state: true },
  };

  declare guesses: string[];
  declare won: boolean;
  declare hardMode: boolean;

  #loader = new AsyncLoaderController<LoadedWordleData>(this);
  #puzzle: WordlePuzzle | null = null;
  #solution = "";
  #startedAt: string | null = null;

  constructor() {
    super();
    this.guesses = [];
    this.won = false;
    this.hardMode = true;
  }

  get #isComplete(): boolean {
    return this.won || this.guesses.length >= MAX_GUESSES;
  }

  protected override async loadDate(date: string): Promise<void> {
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
    this.clearShareCopied();
    this.#startedAt = null;

    const loaded = await this.#loader.run(async () => {
      const [puzzle, localPlay] = await Promise.all([
        fetchWordlePuzzle(date),
        db.getPlay<WordlePlayState>(this.gameId, date),
      ]);
      const play = await syncPlayOnLoad(this.gameId, date, localPlay);
      return { puzzle, play };
    });

    if (!loaded) return;

    this.#puzzle = loaded.puzzle;
    this.#solution = fromBase64(loaded.puzzle.solution).toUpperCase();

    const saved = loaded.play;
    this.#startedAt = saved?.started_at ?? null;

    if (saved) {
      this.guesses = saved.state.guesses.slice(0, MAX_GUESSES);
      this.won = saved.state.won || this.guesses.includes(this.#solution);
      this.hardMode = saved.state.hardMode ?? true;
    } else {
      this.guesses = [];
      this.won = false;
      this.hardMode = true;
    }
  }

  protected override isGameActive(): boolean {
    return this.#puzzle !== null && this.#loader.status === "playing";
  }

  protected override canAcceptGuessInput(): boolean {
    return this.isGameActive() && !this.#isComplete;
  }

  #setHardMode(hardMode: boolean): void {
    if (this.guesses.length > 0 || this.hardMode === hardMode) return;
    this.hardMode = hardMode;
    this.feedback = "";
  }

  protected override async submitCurrentInput(): Promise<void> {
    if (!this.#puzzle || !this.#solution || this.#isComplete) return;

    const guess = this.currentInput.toUpperCase();
    if (this.guesses.includes(guess)) {
      this.feedback = "Already guessed that word.";
      return;
    }

    if (!isValidWordleSolution(guess, this.#solution)) {
      this.feedback = "Not a valid solution word.";
      return;
    }

    if (this.hardMode && this.guesses.length > 0) {
      const priorEvaluated = this.guesses.map((word) => ({
        word,
        states: evaluateWord(word, this.#solution),
      }));
      const violation = validateHardModeGuess(guess, priorEvaluated);
      if (violation) {
        this.feedback = violation;
        return;
      }
    }

    const nextGuesses = [...this.guesses, guess];
    const solved = guess === this.#solution;

    this.guesses = nextGuesses;
    this.won = solved;
    this.currentInput = "";

    if (solved) {
      this.feedback = WIN_PRAISE[nextGuesses.length - 1] ?? "Solved!";
    } else if (nextGuesses.length >= MAX_GUESSES) {
      this.feedback = `Answer: ${this.#solution}`;
    } else {
      this.feedback = "";
    }

    await this.#persistPlay();
  }

  async #persistPlay(): Promise<void> {
    if (!this.#puzzle || !this.date) return;

    const attempts = this.guesses.length;
    const completed = this.#isComplete;
    const status = completed
      ? PuzzleStatus.Completed
      : attempts > 0
        ? PuzzleStatus.InProgress
        : PuzzleStatus.NotAttempted;
    const score = this.won ? attempts : 0;

    const nowIso = new Date().toISOString();
    if (!this.#startedAt) {
      this.#startedAt = nowIso;
    }

    const record: PlayRecord<WordlePlayState> = {
      game_id: this.gameId,
      print_date: this.date,
      status,
      won: this.won,
      attempts,
      score,
      max_score: MAX_GUESSES,
      started_at: this.#startedAt,
      completed_at: completed ? nowIso : null,
      state: {
        guesses: this.guesses,
        won: this.won,
        hardMode: this.hardMode,
      },
    };

    await db.savePlay(record);
    this.emitProgress(status, { score, maxScore: MAX_GUESSES, won: this.won });
    void pushPlayAfterMove(record);
  }

  #buildShareText(): string {
    const edition =
      this.#puzzle?.daysSinceLaunch !== null && this.#puzzle?.daysSinceLaunch !== undefined
        ? NUMBER_FORMATTER.format(this.#puzzle.daysSinceLaunch)
        : (this.#puzzle?.printDate ?? this.date);
    const hardSuffix = this.hardMode ? "*" : "";
    const result = this.won
      ? `${this.guesses.length}/${MAX_GUESSES}${hardSuffix}`
      : `X/${MAX_GUESSES}${hardSuffix}`;
    const rows = this.guesses.map((guess) =>
      formatWordleEmojiRow(evaluateWord(guess, this.#solution)),
    );
    return [`Wordle ${edition} ${result}`, "", ...rows].join("\n");
  }

  #handleShare = (): void => {
    void this.copyShareText(this.#buildShareText());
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

    this.guesses = [];
    this.won = false;
    this.hardMode = true;
    this.currentInput = "";
    this.feedback = "";
    this.#startedAt = null;
    this.confirmingReset = false;
    this.clearShareCopied();

    this.emitProgress(PuzzleStatus.NotAttempted, {
      score: 0,
      maxScore: MAX_GUESSES,
      won: false,
    });
  };

  #retryLoad = (): void => {
    void this.loadDate(this.date);
  };

  override render(): TemplateResult {
    if (!this.date) {
      return this.renderEmptyDateState();
    }

    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return this.renderLoadingState(`Loading Wordle for ${this.date}...`);
    }

    if (this.#loader.status === "error" || !this.#puzzle || !this.#solution) {
      return this.renderErrorState(
        this.#loader.errorMessage || `No Wordle puzzle available for ${this.date}.`,
        this.#retryLoad,
      );
    }

    const evaluatedGuesses = this.guesses.map((word) => ({
      word,
      states: evaluateWord(word, this.#solution),
    }));
    const remainingCounts = computeRemainingSolutionCounts(evaluatedGuesses, this.#solution);
    const keyStates = buildKeyboardStates(evaluatedGuesses);
    const complete = this.#isComplete;
    const canChooseMode = this.guesses.length === 0 && !complete;

    const editionSuffix =
      this.#puzzle.daysSinceLaunch !== null
        ? `#${NUMBER_FORMATTER.format(this.#puzzle.daysSinceLaunch)}`
        : undefined;
    const modeLabel = this.hardMode ? "Hard" : "Normal";
    const rightParts = [
      this.#puzzle.author,
      !canChooseMode ? modeLabel : "",
      `${this.guesses.length}/${MAX_GUESSES}`,
    ].filter(Boolean);

    const feedbackText =
      this.feedback || (complete && !this.won ? `Answer: ${this.#solution}` : "");
    const feedbackTone = this.won
      ? "success"
      : complete
        ? "info"
        : feedbackText
          ? "warning"
          : "neutral";

    const victoryTitle = this.won
      ? (WIN_PRAISE[this.guesses.length - 1] ?? "Puzzle solved")
      : `Answer: ${this.#solution}`;
    const victoryMeta = this.won
      ? `Solved in ${this.guesses.length} ${this.guesses.length === 1 ? "guess" : "guesses"} · ${modeLabel} mode`
      : `Out of guesses (${MAX_GUESSES}/${MAX_GUESSES}) · ${modeLabel} mode`;

    return html`
      <div class="board">
        ${this.renderMetaBar(this.#puzzle.printDate, rightParts.join(" · "), editionSuffix)}
        ${
          canChooseMode
            ? html`
                <div class="difficulty-bar">
                  <span class="difficulty-label" id="wordle-mode-label">Mode</span>
                  <div
                    class="difficulty-group wordle-mode-group"
                    role="radiogroup"
                    aria-labelledby="wordle-mode-label"
                  >
                    ${WORDLE_MODES.map(
                      (mode) => html`
                        <button
                          type="button"
                          role="radio"
                          class=${classMap({
                            "difficulty-option": true,
                            "difficulty-option--active": this.hardMode === mode.hardMode,
                          })}
                          aria-checked=${this.hardMode === mode.hardMode ? "true" : "false"}
                          title=${mode.hint}
                          @click=${() => this.#setHardMode(mode.hardMode)}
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

        <div class="wordle-grid" role="region" aria-label="Wordle guess grid">
          ${Array.from({ length: MAX_GUESSES }, (_, rowIdx) => {
            const evaluated = evaluatedGuesses[rowIdx];
            if (evaluated) {
              const remaining = remainingCounts[rowIdx] ?? 0;
              const isWinningRow = this.won && rowIdx === evaluatedGuesses.length - 1;
              const remainingLabel = formatRemainingLabel(remaining);
              return html`
                <div class="wordle-row">
                  ${this.renderLetterRow(
                    evaluated.word,
                    evaluated.states,
                    `Guess ${rowIdx + 1}: ${evaluated.word}`,
                  )}
                  <span
                    class=${classMap({
                      "remaining-count": true,
                      "remaining-count--narrow": !isWinningRow && remaining === 1,
                      "remaining-count--solved": isWinningRow,
                    })}
                    title=${remainingLabel}
                    aria-label=${remainingLabel}
                  >
                    ${remaining}
                  </span>
                </div>
              `;
            }
            if (rowIdx === this.guesses.length && !complete) {
              return html`
                <div class="wordle-row">
                  ${this.renderLetterRow(this.currentInput, null, `Current guess ${rowIdx + 1}`)}
                </div>
              `;
            }
            return html`
              <div class="wordle-row">
                ${this.renderLetterRow("", null, `Empty row ${rowIdx + 1}`)}
              </div>
            `;
          })}
        </div>

        ${this.renderFeedback({ text: feedbackText, tone: feedbackTone })}
        ${!complete ? this.renderKeyboard(keyStates) : nothing}
        ${
          complete
            ? this.renderVictorySummary(
                victoryTitle,
                victoryMeta,
                html`
                  <button
                    type="button"
                    class="action-btn action-btn--primary"
                    @click=${this.#handleShare}
                  >
                    ${this.shareCopied ? "Copied!" : "Share"}
                  </button>
                  <button type="button" class="action-btn" @click=${this.#requestReset}>
                    Play Again
                  </button>
                `,
              )
            : nothing
        }
        ${
          this.confirmingReset
            ? this.renderResetConfirm(
                "Clear saved progress for this puzzle?",
                this.#confirmReset,
                this.#cancelReset,
              )
            : nothing
        }
      </div>
    `;
  }
}

customElements.define("wordle-game", WordleGame);

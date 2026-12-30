import { html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { fetchWordleInOnePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { fromBase64 } from "../lib/utils.ts";
import { cssSheet, sharedStyles } from "../styles/index.ts";
import wordleCss from "../styles/wordle-in-one.css?inline";
import {
  type GameId,
  type PlayRecord,
  PuzzleStatus,
  type WordleInOnePlayState,
  type WordleInOnePuzzle,
  type WordleInOneRoundAttempt,
} from "../types.ts";
import { AsyncLoaderController, GameElement } from "./base.ts";

type LetterState = "correct" | "present" | "absent" | "empty";

interface LoadedWordleInOneData {
  puzzle: WordleInOnePuzzle;
  play: PlayRecord<WordleInOnePlayState> | undefined;
}

const WORD_LENGTH = 5;

const KEYBOARD_ROWS: readonly (readonly string[])[] = [
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
  ["ENTER", "Z", "X", "C", "V", "B", "N", "M", "⌫"],
];

const STATE_PRIORITY: Record<LetterState, number> = {
  empty: 0,
  absent: 1,
  present: 2,
  correct: 3,
};

const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" });
const splitGraphemes = (word: string): string[] =>
  Array.from(GRAPHEME_SEGMENTER.segment(word), ({ segment }) => segment);

/**
 * Standard two-pass Wordle evaluation handling duplicate letters accurately.
 */
const evaluateWord = (guess: string, solution: string): LetterState[] => {
  const guessChars = splitGraphemes(guess.toUpperCase());
  const solChars = splitGraphemes(solution.toUpperCase());
  const result: LetterState[] = Array<LetterState>(WORD_LENGTH).fill("absent");
  const remaining: Record<string, number> = {};

  for (let i = 0; i < WORD_LENGTH; i++) {
    if (guessChars[i] === solChars[i]) {
      result[i] = "correct";
    } else {
      const ch = solChars[i];
      remaining[ch] = (remaining[ch] ?? 0) + 1;
    }
  }

  for (let i = 0; i < WORD_LENGTH; i++) {
    if (result[i] === "correct") continue;
    const ch = guessChars[i];
    if ((remaining[ch] ?? 0) > 0) {
      result[i] = "present";
      remaining[ch] -= 1;
    }
  }

  return result;
};

export class WordleInOneGame extends GameElement {
  readonly gameId: GameId = "weekly-wordle";

  static override styles = [sharedStyles, cssSheet(wordleCss)];

  static override properties: PropertyDeclarations = {
    rounds: { state: true },
    currentRound: { state: true },
    currentInput: { state: true },
    feedback: { state: true },
    confirmingReset: { state: true },
  };

  declare rounds: WordleInOneRoundAttempt[];
  declare currentRound: number;
  declare currentInput: string;
  declare feedback: string;
  declare confirmingReset: boolean;

  #loader = new AsyncLoaderController<LoadedWordleInOneData>(this);
  #puzzle: WordleInOnePuzzle | null = null;
  #solutions: string[] = [];
  #startedAt: string | null = null;
  #listeners: AbortController | null = null;

  constructor() {
    super();
    this.rounds = [];
    this.currentRound = 0;
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#listeners = new AbortController();
    window.addEventListener("keydown", this.#handleKeydown, {
      signal: this.#listeners.signal,
    });
  }

  override disconnectedCallback(): void {
    this.#listeners?.abort();
    this.#listeners = null;
    super.disconnectedCallback();
  }

  protected override async loadDate(date: string): Promise<void> {
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
    this.#startedAt = null;

    const loaded = await this.#loader.run(async () => {
      const [puzzle, play] = await Promise.all([
        fetchWordleInOnePuzzle(date),
        db.getPlay<WordleInOnePlayState>(this.gameId, date),
      ]);
      return { puzzle, play };
    });

    if (!loaded) return;

    this.#puzzle = loaded.puzzle;
    this.#solutions = loaded.puzzle.rounds.map((r) => fromBase64(r.solution).toUpperCase());

    const saved = loaded.play;
    this.#startedAt = saved?.started_at ?? null;

    if (saved && saved.state.rounds.length === loaded.puzzle.rounds.length) {
      this.rounds = saved.state.rounds;
      const firstUnplayed = this.rounds.findIndex((r) => r.guess === null);
      this.currentRound =
        firstUnplayed >= 0
          ? firstUnplayed
          : Math.min(saved.state.currentRound, this.rounds.length - 1);
    } else {
      this.rounds = loaded.puzzle.rounds.map((r) => ({
        start: r.start.toUpperCase(),
        guess: null,
        solved: false,
      }));
      this.currentRound = 0;
    }
  }

  #handleKeydown = (e: KeyboardEvent): void => {
    if (!this.#puzzle || this.#loader.status !== "playing") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const active = this.rounds[this.currentRound];
    if (!active) return;

    if (active.guess !== null) {
      if (e.key === "Enter") {
        const nextOpen = this.rounds.findIndex((r) => r.guess === null);
        if (nextOpen >= 0) {
          e.preventDefault();
          this.#selectRound(nextOpen);
        }
      }
      return;
    }

    if (e.key === "Backspace") {
      e.preventDefault();
      this.#handleKeyPress("⌫");
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.#handleKeyPress("ENTER");
    } else if (/^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      this.#handleKeyPress(e.key.toUpperCase());
    }
  };

  #handleKeyPress(key: string): void {
    const active = this.rounds[this.currentRound];
    if (!active || active.guess !== null) return;

    this.confirmingReset = false;

    if (key === "⌫") {
      this.currentInput = this.currentInput.slice(0, -1);
      this.feedback = "";
      return;
    }

    if (key === "ENTER") {
      if (this.currentInput.length !== WORD_LENGTH) {
        this.feedback = "Enter a 5-letter word.";
        return;
      }
      void this.#submitRoundGuess();
      return;
    }

    if (this.currentInput.length < WORD_LENGTH && /^[A-Z]$/.test(key)) {
      this.currentInput += key;
      this.feedback = "";
    }
  }

  async #submitRoundGuess(): Promise<void> {
    const active = this.rounds[this.currentRound];
    const solution = this.#solutions[this.currentRound];
    if (!this.#puzzle || !active || !solution || active.guess !== null) return;

    const guess = this.currentInput.toUpperCase();
    const solved = guess === solution;

    this.rounds = this.rounds.map((r, idx) =>
      idx === this.currentRound ? { ...r, guess, solved } : r,
    );
    this.currentInput = "";
    this.feedback = solved ? "Solved in one!" : `Answer: ${solution}`;

    await this.#persistPlay();
  }

  async #persistPlay(): Promise<void> {
    if (!this.#puzzle || !this.date) return;

    const maxScore = this.rounds.length;
    const attempts = this.rounds.filter((r) => r.guess !== null).length;
    const score = this.rounds.filter((r) => r.solved).length;
    const completed = maxScore > 0 && attempts === maxScore;
    const status = completed
      ? PuzzleStatus.Completed
      : attempts > 0
        ? PuzzleStatus.InProgress
        : PuzzleStatus.NotAttempted;
    const won = completed && score > 0;

    const nowIso = new Date().toISOString();
    if (!this.#startedAt) {
      this.#startedAt = nowIso;
    }

    const record: PlayRecord<WordleInOnePlayState> = {
      game_id: this.gameId,
      print_date: this.date,
      status,
      won,
      attempts,
      score,
      max_score: maxScore,
      started_at: this.#startedAt,
      completed_at: completed ? nowIso : null,
      state: {
        currentRound: this.currentRound,
        rounds: this.rounds,
      },
    };

    await db.savePlay(record);
    this.emitProgress(status, { score, maxScore, won });
  }

  #selectRound(index: number): void {
    this.currentRound = index;
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
  }

  #requestReset = (): void => {
    this.confirmingReset = true;
  };

  #cancelReset = (): void => {
    this.confirmingReset = false;
  };

  #confirmReset = async (): Promise<void> => {
    if (!this.#puzzle) return;
    await db.deletePlay(this.gameId, this.date);

    this.rounds = this.#puzzle.rounds.map((r) => ({
      start: r.start.toUpperCase(),
      guess: null,
      solved: false,
    }));
    this.currentRound = 0;
    this.currentInput = "";
    this.feedback = "";
    this.#startedAt = null;
    this.confirmingReset = false;

    this.emitProgress(PuzzleStatus.NotAttempted, {
      score: 0,
      maxScore: this.rounds.length,
      won: false,
    });
  };

  #retryLoad = (): void => {
    void this.loadDate(this.date);
  };

  #getKeyboardStates(
    startWord: string,
    solution: string,
    guess: string | null,
  ): Map<string, LetterState> {
    const map = new Map<string, LetterState>();
    const apply = (word: string, states: LetterState[]) => {
      for (let i = 0; i < word.length; i++) {
        const ch = word[i];
        const next = states[i];
        const prev = map.get(ch) ?? "empty";
        if (STATE_PRIORITY[next] > STATE_PRIORITY[prev]) {
          map.set(ch, next);
        }
      }
    };

    apply(startWord, evaluateWord(startWord, solution));
    if (guess) apply(guess, evaluateWord(guess, solution));
    return map;
  }

  override render(): TemplateResult {
    if (!this.date) {
      return this.renderEmptyDateState(
        "Choose a Wednesday edition from the archive to start playing.",
      );
    }

    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return this.renderLoadingState(`Loading Wordle in 1 for ${this.date}...`);
    }

    if (this.#loader.status === "error" || !this.#puzzle || this.rounds.length === 0) {
      return this.renderErrorState(
        this.#loader.errorMessage || `No Wordle in 1 edition available for ${this.date}.`,
        this.#retryLoad,
      );
    }

    const round = this.rounds[this.currentRound];
    const solution = this.#solutions[this.currentRound];
    const startStates = evaluateWord(round.start, solution);
    const guessStates = round.guess ? evaluateWord(round.guess, solution) : null;
    const keyStates = this.#getKeyboardStates(round.start, solution, round.guess);

    const attempts = this.rounds.filter((r) => r.guess !== null).length;
    const score = this.rounds.filter((r) => r.solved).length;
    const allCompleted = attempts === this.rounds.length;
    const nextUnplayedIndex = this.rounds.findIndex((r) => r.guess === null);

    const feedbackText =
      this.feedback ||
      (round.guess
        ? round.solved
          ? "Solved in one!"
          : `Answer: ${solution}`
        : this.#puzzle.tagline);
    const feedbackTone = round.guess && round.solved ? "success" : round.guess ? "info" : "neutral";

    return html`
      <div class="board">
        ${this.renderMetaBar(
          this.#puzzle.printDate,
          `${this.#puzzle.author ? `${this.#puzzle.author} · ` : ""}Round ${this.currentRound + 1} of ${this.rounds.length} · ${score}/${this.rounds.length}`,
        )}

        <div class="round-nav" role="tablist" aria-label="Puzzle rounds">
          ${this.rounds.map((r, idx) => {
            const isActive = idx === this.currentRound;
            const glyph = r.guess === null ? "" : r.solved ? "✓" : "×";
            return html`
              <button
                type="button"
                role="tab"
                class=${classMap({
                  "round-step": true,
                  "round-step--active": isActive,
                  "round-step--solved": r.guess !== null && r.solved,
                  "round-step--missed": r.guess !== null && !r.solved,
                })}
                aria-selected=${isActive ? "true" : "false"}
                @click=${() => this.#selectRound(idx)}
              >
                <span>R${idx + 1}</span>
                ${glyph ? html`<span aria-hidden="true">${glyph}</span>` : nothing}
              </button>
            `;
          })}
        </div>

        <div class="rows">
          <span class="row-label">Clue word</span>
          <div class="letter-row" aria-label="Clue row: ${round.start}">
            ${splitGraphemes(round.start).map(
              (letter, idx) => html`
                <div
                  class="tile tile--${startStates[idx]}"
                  aria-label="${letter}, ${startStates[idx]}"
                >
                  ${letter}
                </div>
              `,
            )}
          </div>

          <span class="row-label">Your guess</span>
          <div class="letter-row" aria-label="Your guess row">
            ${Array.from({ length: WORD_LENGTH }, (_, idx) => {
              const letter = round.guess ? round.guess[idx] : (this.currentInput[idx] ?? "");
              const stateClass = guessStates
                ? `tile--${guessStates[idx]}`
                : letter
                  ? "tile--filled"
                  : "";
              return html`
                <div class="tile ${stateClass}" aria-label=${letter || "blank"}>${letter}</div>
              `;
            })}
          </div>
        </div>

        ${this.renderFeedback({ text: feedbackText, tone: feedbackTone })}
        ${
          round.guess !== null && nextUnplayedIndex >= 0
            ? html`
                <div class="controls">
                  <button
                    type="button"
                    class="action-btn action-btn--primary"
                    @click=${() => this.#selectRound(nextUnplayedIndex)}
                  >
                    Next Round (R${nextUnplayedIndex + 1})
                  </button>
                </div>
              `
            : nothing
        }
        ${
          round.guess === null
            ? html`
                <div class="keyboard" role="group" aria-label="Letter keyboard">
                  ${KEYBOARD_ROWS.map(
                    (row) => html`
                      <div class="key-row">
                        ${row.map((key) => {
                          const isWide = key === "ENTER" || key === "⌫";
                          const state = !isWide ? keyStates.get(key) : undefined;
                          const stateClass = state && state !== "empty" ? `key--${state}` : "";
                          return html`
                            <button
                              type="button"
                              class="key ${isWide ? "key--wide" : ""} ${stateClass}"
                              aria-label=${key === "⌫" ? "Backspace" : key}
                              @click=${() => this.#handleKeyPress(key)}
                            >
                              ${key}
                            </button>
                          `;
                        })}
                      </div>
                    `,
                  )}
                </div>
              `
            : nothing
        }
        ${
          allCompleted
            ? html`
                <div class="summary">
                  <div class="summary-header">
                    <h3 class="summary-title">Weekly edition complete</h3>
                    <span class="summary-score">${score} / ${this.rounds.length} solved</span>
                  </div>
                  <div class="summary-list">
                    ${this.rounds.map(
                      (r, idx) => html`
                        <div class="summary-row">
                          <span>R${idx + 1} · ${r.start}</span>
                          <span class="summary-words">
                            ${r.solved ? `✓ ${this.#solutions[idx]}` : `× ${r.guess} → ${this.#solutions[idx]}`}
                          </span>
                        </div>
                      `,
                    )}
                  </div>
                  <div class="controls">
                    <button type="button" class="action-btn" @click=${this.#requestReset}>
                      Play Again
                    </button>
                  </div>
                </div>
              `
            : attempts > 0
              ? html`
                  <div class="controls">
                    <button type="button" class="action-btn" @click=${this.#requestReset}>
                      Reset Edition
                    </button>
                  </div>
                `
              : nothing
        }
        ${
          this.confirmingReset
            ? this.renderResetConfirm(
                "Clear saved rounds for this edition?",
                this.#confirmReset,
                this.#cancelReset,
              )
            : nothing
        }
      </div>
    `;
  }
}

customElements.define("wordle-in-one-game", WordleInOneGame);

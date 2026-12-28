import { css, html, type PropertyDeclarations, type TemplateResult } from "lit";
import { fetchWordleInOnePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { fromBase64 } from "../lib/utils.ts";
import {
  type GameId,
  type PlayRecord,
  PuzzleStatus,
  type WordleInOnePlayState,
  type WordleInOnePuzzle,
  type WordleInOneRoundAttempt,
} from "../types.ts";
import { AsyncLoaderController, GameElement, gameBaseStyles } from "./base.ts";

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

/**
 * Standard two-pass Wordle evaluation handling duplicate letters accurately.
 */
const evaluateWord = (guess: string, solution: string): LetterState[] => {
  const guessChars = guess.toUpperCase().split("");
  const solChars = solution.toUpperCase().split("");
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

  static override styles = [
    gameBaseStyles,
    css`
      .board {
        display: flex;
        flex-direction: column;
        gap: 1rem;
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

      .round-nav {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 0.375rem;
      }

      .round-step {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 0.25rem;
        min-height: 40px;
        padding: 0.25rem 0.5rem;
        border-radius: var(--radius-md);
        border: 1px solid var(--border-hairline);
        background: var(--bg-canvas);
        color: var(--text-muted);
        font: inherit;
        font-size: 0.8rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        cursor: pointer;
        transition:
          background-color 150ms ease,
          border-color 150ms ease,
          color 150ms ease;
      }

      .round-step:hover {
        background: var(--bg-surface-hover);
      }

      .round-step:focus-visible {
        outline: 2px solid var(--focus-ring);
        outline-offset: 2px;
      }

      .round-step--active {
        border-color: var(--accent-bg);
        color: var(--text-primary);
        background: var(--bg-surface);
      }

      .round-step--solved {
        background: var(--wordle-correct-bg);
        border-color: var(--wordle-correct-bg);
        color: var(--wordle-correct-text);
      }

      .round-step--missed {
        background: var(--wordle-absent-bg);
        border-color: var(--wordle-absent-bg);
        color: var(--wordle-absent-text);
      }

      .rows {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.5rem;
      }

      .row-label {
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--text-muted);
      }

      .letter-row {
        display: grid;
        grid-template-columns: repeat(5, minmax(48px, 60px));
        gap: 0.45rem;
      }

      .tile {
        display: flex;
        align-items: center;
        justify-content: center;
        aspect-ratio: 1;
        border-radius: var(--radius-md);
        border: 1.5px solid var(--border-hairline);
        background: var(--bg-canvas);
        color: var(--text-primary);
        font-size: 1.5rem;
        font-weight: 700;
        text-transform: uppercase;
        user-select: none;
        transition:
          transform 140ms cubic-bezier(0.16, 1, 0.3, 1),
          background-color 150ms ease,
          border-color 150ms ease;
      }

      .tile--filled {
        border-color: var(--border-strong);
      }

      .tile--correct {
        background: var(--wordle-correct-bg);
        border-color: var(--wordle-correct-bg);
        color: var(--wordle-correct-text);
      }

      .tile--present {
        background: var(--wordle-present-bg);
        border-color: var(--wordle-present-bg);
        color: var(--wordle-present-text);
      }

      .tile--absent {
        background: var(--wordle-absent-bg);
        border-color: var(--wordle-absent-bg);
        color: var(--wordle-absent-text);
      }

      .feedback {
        min-height: 1.5rem;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 0.9rem;
        font-weight: 600;
        text-align: center;
        color: var(--text-primary);
      }

      .round-actions {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
      }

      .keyboard {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        padding-top: 0.25rem;
      }

      .key-row {
        display: flex;
        justify-content: center;
        gap: 0.3rem;
      }

      .key {
        flex: 1 1 0;
        max-width: 44px;
        min-height: 46px;
        padding: 0 0.25rem;
        border: 0;
        border-radius: 8px;
        background: var(--bg-surface);
        color: var(--text-primary);
        font: inherit;
        font-size: 0.85rem;
        font-weight: 700;
        cursor: pointer;
        user-select: none;
        transition:
          transform 120ms cubic-bezier(0.16, 1, 0.3, 1),
          background-color 150ms ease,
          opacity 150ms ease;
      }

      .key--wide {
        flex: 1.5 1 0;
        max-width: 68px;
        font-size: 0.78rem;
      }

      .key:hover:not(:disabled) {
        background: var(--bg-surface-hover);
      }

      .key:active:not(:disabled) {
        transform: scale(0.95);
      }

      .key:focus-visible {
        outline: 2px solid var(--focus-ring);
        outline-offset: 2px;
      }

      .key:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }

      .key--correct {
        background: var(--wordle-correct-bg);
        color: var(--wordle-correct-text);
      }

      .key--present {
        background: var(--wordle-present-bg);
        color: var(--wordle-present-text);
      }

      .key--absent {
        background: var(--wordle-absent-bg);
        color: var(--wordle-absent-text);
      }

      .summary {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding-top: 1rem;
        border-top: 1px solid var(--border-hairline);
      }

      .summary-header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .summary-title {
        margin: 0;
        font-size: 1rem;
        font-weight: 700;
      }

      .summary-score {
        font-size: 0.9rem;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }

      .summary-list {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
      }

      .summary-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.5rem 0.75rem;
        border-radius: var(--radius-md);
        background: var(--bg-surface);
        font-size: 0.85rem;
        font-variant-numeric: tabular-nums;
      }

      .summary-words {
        font-weight: 700;
        letter-spacing: 0.04em;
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

      @media (prefers-reduced-motion: reduce) {
        .round-step,
        .tile,
        .key {
          transition: none;
        }
      }
    `,
  ];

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
    window.addEventListener("keydown", this.#handleKeydown);
  }

  override disconnectedCallback(): void {
    window.removeEventListener("keydown", this.#handleKeydown);
    super.disconnectedCallback();
  }

  protected override async loadDate(date: string): Promise<void> {
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
    this.#startedAt = null;

    const loaded = await this.#loader.run(async () => {
      const puzzle = await fetchWordleInOnePuzzle(date);
      const play = await db.getPlay<WordleInOnePlayState>(this.gameId, date);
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

    const nextRounds = this.rounds.map((r, idx) =>
      idx === this.currentRound ? { ...r, guess, solved } : r,
    );
    this.rounds = nextRounds;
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

  async #confirmReset(): Promise<void> {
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
  }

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
    if (guess) {
      apply(guess, evaluateWord(guess, solution));
    }
    return map;
  }

  override render(): TemplateResult {
    if (!this.date) {
      return html`
        <div class="state-panel">
          <p class="state-message">Choose a Wednesday edition from the archive to start playing.</p>
        </div>
      `;
    }

    if (this.#loader.status === "loading" || this.#loader.status === "idle") {
      return this.renderLoadingState(`Loading Wordle in 1 for ${this.date}...`);
    }

    if (this.#loader.status === "error" || !this.#puzzle || this.rounds.length === 0) {
      return this.renderErrorState(
        this.#loader.errorMessage || `No Wordle in 1 edition available for ${this.date}.`,
        () => {
          void this.loadDate(this.date);
        },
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

    return html`
      <div class="board">
        <div class="meta-bar">
          <span class="meta-date">${this.#puzzle.printDate}</span>
          <span>
            ${this.#puzzle.author ? `${this.#puzzle.author} · ` : ""}Round ${this.currentRound + 1}
            of ${this.rounds.length} · ${score}/${this.rounds.length}
          </span>
        </div>

        <div class="round-nav" role="tablist" aria-label="Puzzle rounds">
          ${this.rounds.map((r, idx) => {
            const isActive = idx === this.currentRound;
            const statusClass =
              r.guess === null ? "" : r.solved ? "round-step--solved" : "round-step--missed";
            const glyph = r.guess === null ? "" : r.solved ? "✓" : "×";
            return html`
              <button
                type="button"
                role="tab"
                class="round-step ${statusClass} ${isActive ? "round-step--active" : ""}"
                aria-selected=${isActive ? "true" : "false"}
                @click=${() => this.#selectRound(idx)}
              >
                <span>R${idx + 1}</span>
                ${glyph ? html`<span aria-hidden="true">${glyph}</span>` : null}
              </button>
            `;
          })}
        </div>

        <div class="rows">
          <span class="row-label">Clue word</span>
          <div class="letter-row" aria-label="Clue row: ${round.start}">
            ${round.start
              .split("")
              .map(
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

        <div class="feedback" role="status" aria-live="polite">
          ${
            this.feedback ||
            (round.guess
              ? round.solved
                ? "Solved in one!"
                : `Answer: ${solution}`
              : this.#puzzle.tagline)
          }
        </div>

        ${
          round.guess !== null && nextUnplayedIndex >= 0
            ? html`
                <div class="round-actions">
                  <button
                    type="button"
                    class="action-btn action-btn--primary"
                    @click=${() => this.#selectRound(nextUnplayedIndex)}
                  >
                    Next Round (R${nextUnplayedIndex + 1})
                  </button>
                </div>
              `
            : null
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
            : null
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
                  <div class="round-actions">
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
            : attempts > 0
              ? html`
                  <div class="round-actions">
                    <button
                      type="button"
                      class="action-btn"
                      @click=${() => {
                        this.confirmingReset = true;
                      }}
                    >
                      Reset Edition
                    </button>
                  </div>
                `
              : null
        }
        ${
          this.confirmingReset
            ? html`
                <div class="reset-confirm" role="alertdialog" aria-label="Confirm puzzle reset">
                  <span>Clear saved rounds for this edition?</span>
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

customElements.define("wordle-in-one-game", WordleInOneGame);

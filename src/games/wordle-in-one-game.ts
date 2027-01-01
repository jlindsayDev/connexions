import { html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { fetchWordleInOnePuzzle } from "../lib/client.ts";
import * as db from "../lib/db.ts";
import { deleteRemotePlay, pushPlayAfterMove, syncPlayOnLoad } from "../lib/sync.ts";
import { fromBase64 } from "../lib/utils.ts";
import {
  type GameId,
  type PlayRecord,
  PuzzleStatus,
  type WordleInOnePlayState,
  type WordleInOnePuzzle,
  type WordleInOneRoundAttempt,
} from "../types.ts";
import { AsyncLoaderController } from "./base.ts";
import { buildKeyboardStates, evaluateWord, WordleBaseGame } from "./wordle-base.ts";

interface LoadedWordleInOneData {
  puzzle: WordleInOnePuzzle;
  play: PlayRecord<WordleInOnePlayState> | undefined;
}

export class WordleInOneGame extends WordleBaseGame {
  readonly gameId: GameId = "weekly-wordle";

  static override properties: PropertyDeclarations = {
    ...WordleBaseGame.properties,
    rounds: { state: true },
    currentRound: { state: true },
  };

  declare rounds: WordleInOneRoundAttempt[];
  declare currentRound: number;

  #loader = new AsyncLoaderController<LoadedWordleInOneData>(this);
  #puzzle: WordleInOnePuzzle | null = null;
  #solutions: string[] = [];
  #startedAt: string | null = null;

  constructor() {
    super();
    this.rounds = [];
    this.currentRound = 0;
  }

  protected override async loadDate(date: string): Promise<void> {
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
    this.clearShareCopied();
    this.#startedAt = null;

    const loaded = await this.#loader.run(async () => {
      const [puzzle, localPlay] = await Promise.all([
        fetchWordleInOnePuzzle(date),
        db.getPlay<WordleInOnePlayState>(this.gameId, date),
      ]);
      const play = await syncPlayOnLoad(this.gameId, date, localPlay);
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

  protected override isGameActive(): boolean {
    return this.#puzzle !== null && this.#loader.status === "playing";
  }

  protected override canAcceptGuessInput(): boolean {
    const active = this.rounds[this.currentRound];
    return Boolean(active && active.guess === null);
  }

  protected override handleCompletedEnter(): boolean {
    const nextOpen = this.rounds.findIndex((r) => r.guess === null);
    if (nextOpen < 0) return false;
    this.#selectRound(nextOpen);
    return true;
  }

  protected override async submitCurrentInput(): Promise<void> {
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
    void pushPlayAfterMove(record);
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
    void deleteRemotePlay(this.gameId, this.date);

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
    const keyEntries = [{ word: round.start, states: startStates }];
    if (round.guess && guessStates) {
      keyEntries.push({ word: round.guess, states: guessStates });
    }
    const keyStates = buildKeyboardStates(keyEntries);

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
          ${this.renderLetterRow(round.start, startStates, `Clue row: ${round.start}`)}

          <span class="row-label">Your guess</span>
          ${this.renderLetterRow(round.guess ?? this.currentInput, guessStates, "Your guess row")}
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
        ${round.guess === null ? this.renderKeyboard(keyStates) : nothing}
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

import { html, type PropertyDeclarations, type TemplateResult } from "lit";
import { copyToClipboard } from "../lib/client.ts";
import { cssSheet, sharedStyles } from "../styles/index.ts";
import wordleCss from "../styles/wordle.css?inline";
import { GameElement } from "./base.ts";

export type LetterState = "correct" | "present" | "absent" | "empty";

export const WORD_LENGTH = 5;

export const KEYBOARD_ROWS: readonly (readonly string[])[] = [
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
  ["ENTER", "Z", "X", "C", "V", "B", "N", "M", "⌫"],
];

export const STATE_PRIORITY: Record<LetterState, number> = {
  empty: 0,
  absent: 1,
  present: 2,
  correct: 3,
};

export const WORDLE_EMOJIS: Record<Exclude<LetterState, "empty">, string> = {
  correct: "🟩",
  present: "🟨",
  absent: "⬜",
};

const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" });

export const splitGraphemes = (word: string): string[] =>
  Array.from(GRAPHEME_SEGMENTER.segment(word), ({ segment }) => segment);

/**
 * Standard two-pass Wordle evaluation handling duplicate letters accurately.
 */
export const evaluateWord = (guess: string, solution: string): LetterState[] => {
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

export const buildKeyboardStates = (
  entries: readonly { word: string; states: readonly LetterState[] }[],
): Map<string, LetterState> => {
  const map = new Map<string, LetterState>();
  for (const { word, states } of entries) {
    const chars = splitGraphemes(word.toUpperCase());
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const next = states[i] ?? "empty";
      const prev = map.get(ch) ?? "empty";
      if (STATE_PRIORITY[next] > STATE_PRIORITY[prev]) {
        map.set(ch, next);
      }
    }
  }
  return map;
};

export const formatWordleEmojiRow = (states: readonly LetterState[]): string =>
  states.map((state) => (state === "empty" ? WORDLE_EMOJIS.absent : WORDLE_EMOJIS[state])).join("");

/**
 * Shared abstract base class for Wordle-family games (Daily Wordle and Wordle in 1).
 * Centralizes shared styles, physical & on-screen keyboard handling, letter rows,
 * two-pass evaluation helpers, and clipboard sharing.
 */
export abstract class WordleBaseGame extends GameElement {
  static override styles = [sharedStyles, cssSheet(wordleCss)];

  static override properties: PropertyDeclarations = {
    currentInput: { state: true },
    feedback: { state: true },
    confirmingReset: { state: true },
    shareCopied: { state: true },
  };

  declare currentInput: string;
  declare feedback: string;
  declare confirmingReset: boolean;
  declare shareCopied: boolean;

  #listeners: AbortController | null = null;
  #shareTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.currentInput = "";
    this.feedback = "";
    this.confirmingReset = false;
    this.shareCopied = false;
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
    this.clearShareCopied();
    super.disconnectedCallback();
  }

  protected abstract isGameActive(): boolean;
  protected abstract canAcceptGuessInput(): boolean;
  protected abstract submitCurrentInput(): Promise<void> | void;

  /**
   * Optional hook invoked when Enter is pressed while guess input is locked
   * (e.g., advancing to the next open round in Wordle in 1).
   */
  protected handleCompletedEnter(): boolean {
    return false;
  }

  #handleKeydown = (e: KeyboardEvent): void => {
    if (!this.isGameActive()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
    ) {
      return;
    }

    if (!this.canAcceptGuessInput()) {
      if (e.key === "Enter" && this.handleCompletedEnter()) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "Backspace") {
      e.preventDefault();
      this.handleKeyPress("⌫");
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.handleKeyPress("ENTER");
    } else if (/^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      this.handleKeyPress(e.key.toUpperCase());
    }
  };

  protected handleKeyPress(key: string): void {
    if (!this.canAcceptGuessInput()) return;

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
      void this.submitCurrentInput();
      return;
    }

    if (this.currentInput.length < WORD_LENGTH && /^[A-Z]$/.test(key)) {
      this.currentInput += key;
      this.feedback = "";
    }
  }

  protected clearShareCopied(): void {
    if (this.#shareTimer !== null) {
      clearTimeout(this.#shareTimer);
      this.#shareTimer = null;
    }
    this.shareCopied = false;
  }

  protected async copyShareText(text: string): Promise<void> {
    const copied = await copyToClipboard(text);
    if (!copied) {
      this.feedback = "Unable to copy results to clipboard.";
      return;
    }
    this.clearShareCopied();
    this.shareCopied = true;
    this.#shareTimer = setTimeout(() => {
      this.shareCopied = false;
      this.#shareTimer = null;
    }, 2000);
  }

  protected renderLetterRow(
    word: string,
    states: readonly LetterState[] | null,
    ariaLabel: string,
  ): TemplateResult {
    const letters = splitGraphemes(word);
    return html`
      <div class="letter-row" aria-label=${ariaLabel}>
        ${Array.from({ length: WORD_LENGTH }, (_, idx) => {
          const letter = letters[idx] ?? "";
          const state = states?.[idx];
          const stateClass =
            state && state !== "empty" ? `tile--${state}` : letter ? "tile--filled" : "";
          const tileLabel = letter
            ? state && state !== "empty"
              ? `${letter}, ${state}`
              : letter
            : "blank";
          return html`<div class="tile ${stateClass}" aria-label=${tileLabel}>${letter}</div>`;
        })}
      </div>
    `;
  }

  protected renderKeyboard(keyStates: ReadonlyMap<string, LetterState>): TemplateResult {
    return html`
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
                    @click=${() => this.handleKeyPress(key)}
                  >
                    ${key}
                  </button>
                `;
              })}
            </div>
          `,
        )}
      </div>
    `;
  }
}

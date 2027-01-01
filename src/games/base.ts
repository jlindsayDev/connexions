import {
  html,
  LitElement,
  type PropertyDeclarations,
  type PropertyValues,
  type ReactiveController,
  type ReactiveControllerHost,
  type TemplateResult,
} from "lit";
import { classMap } from "lit/directives/class-map.js";
import { measureCardFitEms, onCardFontsReady } from "../lib/text-fit.ts";
import { sharedStyles } from "../styles/index.ts";
import type { GameId, GameLifecycleState, GameProgressDetail, PuzzleStatus } from "../types.ts";

export type FeedbackTone = "neutral" | "info" | "success" | "warning";

export interface FeedbackMessage {
  text: string;
  tone: FeedbackTone;
}

export const DIFFICULTY_LABELS = ["Straightforward", "Moderate", "Tricky", "Devious"] as const;

export const gameBaseStyles = sharedStyles;

/**
 * Reusable Lit ReactiveController for async puzzle loading with stale-request guards.
 */
export class AsyncLoaderController<T> implements ReactiveController {
  #host: ReactiveControllerHost;
  #requestVersion = 0;

  status: GameLifecycleState = "idle";
  data: T | null = null;
  errorMessage = "";

  constructor(host: ReactiveControllerHost) {
    this.#host = host;
    host.addController(this);
  }

  hostConnected(): void {
    // Lifecycle hook required by ReactiveController
  }

  async run(task: () => Promise<T>): Promise<T | null> {
    const version = ++this.#requestVersion;
    this.status = "loading";
    this.errorMessage = "";
    this.#host.requestUpdate();

    try {
      const result = await task();
      if (version !== this.#requestVersion) return null;
      this.data = result;
      this.status = "playing";
      this.#host.requestUpdate();
      return result;
    } catch (err) {
      if (version !== this.#requestVersion) return null;
      this.data = null;
      this.status = "error";
      this.errorMessage = err instanceof Error ? err.message : "Unable to load puzzle.";
      this.#host.requestUpdate();
      return null;
    }
  }

  reset(): void {
    this.#requestVersion++;
    this.status = "idle";
    this.data = null;
    this.errorMessage = "";
    this.#host.requestUpdate();
  }
}

/**
 * Abstract Lit base element shared by all game Web Components.
 * Provides common styles, lifecycle date loading, progress events, and shared UI templates.
 */
export abstract class GameElement extends LitElement {
  static override properties: PropertyDeclarations = {
    date: { type: String, reflect: true },
  };

  declare date: string;

  abstract readonly gameId: GameId;

  #fontAbort: AbortController | null = null;

  constructor() {
    super();
    this.date = "";
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#fontAbort = new AbortController();
    onCardFontsReady(() => this.requestUpdate(), this.#fontAbort.signal);
  }

  override disconnectedCallback(): void {
    this.#fontAbort?.abort();
    this.#fontAbort = null;
    super.disconnectedCallback();
  }

  protected abstract loadDate(date: string): Promise<void>;

  reload(): void {
    if (this.date) {
      void this.loadDate(this.date);
    }
  }

  protected override updated(changedProperties: PropertyValues<this>): void {
    if (changedProperties.has("date") && this.date) {
      void this.loadDate(this.date);
    }
  }

  protected renderCardWord(word: string): TemplateResult {
    const trimmed = word.trim();
    const wordEms = measureCardFitEms(trimmed);
    const isSingle = !/\s/.test(trimmed);
    return html`
      <span
        class=${classMap({ "card-word": true, "card-word--single": isSingle })}
        style="--word-ems: ${wordEms}"
      >
        ${trimmed}
      </span>
    `;
  }

  protected emitProgress(
    status: PuzzleStatus,
    meta?: { score?: number; maxScore?: number; won?: boolean },
  ): void {
    if (!this.date) return;
    const detail: GameProgressDetail = {
      gameId: this.gameId,
      date: this.date,
      status,
      ...meta,
    };
    this.dispatchEvent(
      new CustomEvent<GameProgressDetail>("game-progress", {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected renderEmptyDateState(
    message = "Choose a date from the archive to start playing.",
  ): TemplateResult {
    return html`
      <div class="state-panel">
        <p class="state-message">${message}</p>
      </div>
    `;
  }

  protected renderLoadingState(label = "Loading puzzle..."): TemplateResult {
    return html`
      <div class="state-panel" role="status" aria-live="polite">
        <p class="state-message">${label}</p>
      </div>
    `;
  }

  protected renderErrorState(message: string, onRetry: () => void): TemplateResult {
    return html`
      <div class="state-panel" role="alert">
        <p class="state-title">Puzzle unavailable</p>
        <p class="state-message">${message}</p>
        <button type="button" class="action-btn" @click=${onRetry}>Retry</button>
      </div>
    `;
  }

  protected renderMetaBar(
    dateLabel: string,
    rightContent: TemplateResult | string,
    leftSuffix?: string,
  ): TemplateResult {
    return html`
      <div class="meta-bar">
        <div>
          <time class="meta-date" datetime=${dateLabel}>${dateLabel}</time>
          ${leftSuffix ? html` <span>· ${leftSuffix}</span>` : null}
        </div>
        <div>${rightContent}</div>
      </div>
    `;
  }

  protected renderFeedback(feedback: FeedbackMessage | string | null): TemplateResult {
    const tone = typeof feedback === "object" && feedback ? feedback.tone : "neutral";
    const text = typeof feedback === "string" ? feedback : (feedback?.text ?? "");
    const classes = classMap({
      feedback: true,
      "feedback--success": tone === "success",
      "feedback--warning": tone === "warning",
      "feedback--info": tone === "info",
    });

    return html`<output class=${classes}>${text}</output>`;
  }

  protected renderResetConfirm(
    message: string,
    onConfirm: () => void,
    onCancel: () => void,
    confirmLabel = "Confirm Reset",
  ): TemplateResult {
    return html`
      <div class="reset-confirm" role="alertdialog" aria-label="Confirm puzzle reset">
        <span>${message}</span>
        <button type="button" class="action-btn action-btn--danger" @click=${onConfirm}>
          ${confirmLabel}
        </button>
        <button type="button" class="action-btn" @click=${onCancel}>Cancel</button>
      </div>
    `;
  }

  protected renderVictorySummary(
    title: string,
    meta: string,
    actions: TemplateResult,
  ): TemplateResult {
    return html`
      <div class="victory-summary">
        <p class="victory-title">${title}</p>
        <p class="victory-meta">${meta}</p>
        <div class="controls">${actions}</div>
      </div>
    `;
  }
}

import {
  css,
  html,
  LitElement,
  type PropertyDeclarations,
  type PropertyValues,
  type ReactiveController,
  type ReactiveControllerHost,
  type TemplateResult,
} from "lit";
import type { GameId, GameLifecycleState, GameProgressDetail, PuzzleStatus } from "../types.ts";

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

export const gameBaseStyles = css`
  :host {
    display: block;
    color: var(--text-primary);
  }

  .state-panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    min-height: 200px;
    padding: 2rem 1.25rem;
    text-align: center;
    border: 1px solid var(--border-hairline);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
  }

  .state-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 700;
    color: var(--text-primary);
  }

  .state-message {
    margin: 0;
    font-size: 0.9rem;
    color: var(--text-muted);
    max-width: 36ch;
    line-height: 1.5;
  }

  .action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0.625rem 1.25rem;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-strong);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font: inherit;
    font-size: 0.9rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      transform 150ms cubic-bezier(0.16, 1, 0.3, 1),
      background-color 150ms ease,
      border-color 150ms ease,
      opacity 150ms ease;
  }

  .action-btn:hover:not(:disabled) {
    background: var(--bg-surface-hover);
  }

  .action-btn:active:not(:disabled) {
    transform: scale(0.98);
  }

  .action-btn:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }

  .action-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .action-btn--primary {
    background: var(--accent-bg);
    border-color: var(--accent-bg);
    color: var(--accent-text);
  }

  .action-btn--primary:hover:not(:disabled) {
    opacity: 0.9;
    background: var(--accent-bg);
  }

  .action-btn--danger {
    border-color: var(--danger-border);
    color: var(--danger-text);
  }

  @media (prefers-reduced-motion: reduce) {
    .action-btn {
      transition: none;
    }
  }
`;

/**
 * Abstract Lit base element shared by all game Web Components
 * (Daily/Weekly Connections, Daily/Weekly Wordle).
 */
export abstract class GameElement extends LitElement {
  static override properties: PropertyDeclarations = {
    date: { type: String, reflect: true },
  };

  declare date: string;

  abstract readonly gameId: GameId;

  constructor() {
    super();
    this.date = "";
  }

  protected abstract loadDate(date: string): Promise<void>;

  protected override updated(changedProperties: PropertyValues<this>): void {
    if (changedProperties.has("date") && this.date) {
      void this.loadDate(this.date);
    }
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
}

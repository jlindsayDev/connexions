import {
  css,
  html,
  LitElement,
  type PropertyDeclarations,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import { DEFAULT_GAME_ID, GAME_REGISTRY, getGameDefinition } from "../games/registry.ts";
import { fetchGameStats, fetchMonthPlayStatuses } from "../lib/db.ts";
import { getLatestWednesday, getTodayString } from "../lib/utils.ts";
import type {
  DateSelectDetail,
  DayStatusMap,
  GameCadence,
  GameId,
  GameProgressDetail,
  GameStatsSummary,
} from "../types.ts";
import type { MonthChangeDetail } from "./calendar.ts";

const parseYearMonth = (isoDate: string): { year: number; month: number } => {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }
  return {
    year: Number.parseInt(match[1], 10),
    month: Number.parseInt(match[2], 10) - 1,
  };
};

const EMPTY_STATS: GameStatsSummary = {
  played: 0,
  completed: 0,
  won: 0,
  winRate: 0,
};

export class ConnexionsApp extends LitElement {
  static override properties: PropertyDeclarations = {
    activeGameId: { state: true },
    selectedDate: { state: true },
    calendarOpen: { state: true },
    dayStatuses: { state: true },
    gameStats: { state: true },
  };

  declare activeGameId: GameId;
  declare selectedDate: string;
  declare calendarOpen: boolean;
  declare dayStatuses: DayStatusMap;
  declare gameStats: GameStatsSummary;

  #viewedYear: number;
  #viewedMonth: number;
  #selectedByCadence: Record<GameCadence, string>;

  static override styles = css`
    :host {
      display: block;
      min-height: 100dvh;
    }

    .shell {
      display: flex;
      flex-direction: column;
      min-height: 100dvh;
      max-width: 560px;
      margin: 0 auto;
      padding: 1.25rem;
      gap: 1.5rem;
    }

    .top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      padding-bottom: 0.875rem;
      border-bottom: 1px solid var(--border-hairline);
    }

    .brand {
      margin: 0;
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      white-space: nowrap;
    }

    .header-action {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 0.5rem 0.9rem;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font: inherit;
      font-size: 0.85rem;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background-color 150ms ease,
        transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
    }

    .header-action:hover {
      background: var(--bg-surface-hover);
    }

    .header-action:focus-visible,
    .game-tab:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    .game-switcher {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.25rem;
      border-radius: var(--radius-md);
      background: var(--bg-surface);
      overflow-x: auto;
    }

    .game-tab {
      flex: 1 0 auto;
      min-height: 40px;
      padding: 0.5rem 0.875rem;
      border: 0;
      border-radius: calc(var(--radius-md) - 2px);
      background: transparent;
      color: var(--text-muted);
      font: inherit;
      font-size: 0.85rem;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background-color 150ms ease,
        color 150ms ease;
    }

    .game-tab--active {
      background: var(--bg-canvas);
      color: var(--text-primary);
    }

    .workspace {
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
      flex: 1;
    }

    .calendar-section {
      padding-bottom: 1.25rem;
      border-bottom: 1px solid var(--border-hairline);
    }

    .game-host {
      display: block;
    }

    .footer {
      padding-top: 1rem;
      border-top: 1px solid var(--border-hairline);
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.5rem 0.75rem;
      font-size: 0.8rem;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }

    @media (prefers-reduced-motion: reduce) {
      .header-action,
      .game-tab {
        transition: none;
      }
    }
  `;

  constructor() {
    super();
    const today = getTodayString();
    const latestWed = getLatestWednesday();
    this.#selectedByCadence = {
      daily: today,
      weekly: latestWed,
    };

    const initialGame = getGameDefinition(DEFAULT_GAME_ID);
    const initialDate = this.#selectedByCadence[initialGame.cadence];
    const { year, month } = parseYearMonth(initialDate);

    this.#viewedYear = year;
    this.#viewedMonth = month;
    this.activeGameId = DEFAULT_GAME_ID;
    this.selectedDate = initialDate;
    this.calendarOpen = true;
    this.dayStatuses = {};
    this.gameStats = EMPTY_STATS;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.#refreshGameData(this.activeGameId, this.#viewedYear, this.#viewedMonth);
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("activeGameId") || changed.has("selectedDate")) {
      this.#syncGameElement();
    }
  }

  async #refreshGameData(gameId: GameId, year: number, month: number): Promise<void> {
    this.#viewedYear = year;
    this.#viewedMonth = month;
    try {
      const [statuses, stats] = await Promise.all([
        fetchMonthPlayStatuses(gameId, year, month),
        fetchGameStats(gameId),
      ]);
      if (this.activeGameId === gameId) {
        this.dayStatuses = statuses;
        this.gameStats = stats;
      }
    } catch {
      if (this.activeGameId === gameId) {
        this.dayStatuses = {};
        this.gameStats = EMPTY_STATS;
      }
    }
  }

  async #refreshMonthStatuses(year: number, month: number): Promise<void> {
    this.#viewedYear = year;
    this.#viewedMonth = month;
    const gameId = this.activeGameId;
    try {
      const statuses = await fetchMonthPlayStatuses(gameId, year, month);
      if (this.activeGameId === gameId) {
        this.dayStatuses = statuses;
      }
    } catch {
      if (this.activeGameId === gameId) {
        this.dayStatuses = {};
      }
    }
  }

  async #refreshStats(gameId: GameId): Promise<void> {
    try {
      const stats = await fetchGameStats(gameId);
      if (this.activeGameId === gameId) {
        this.gameStats = stats;
      }
    } catch {
      // Keep previous stats on transient IndexedDB error.
    }
  }

  #syncGameElement(): void {
    const host = this.renderRoot.querySelector<HTMLElement>("#game-host");
    if (!host) return;

    const definition = getGameDefinition(this.activeGameId);
    const existing = host.firstElementChild;

    if (!existing || existing.tagName.toLowerCase() !== definition.tagName.toLowerCase()) {
      const nextGame = document.createElement(definition.tagName);
      nextGame.setAttribute("date", this.selectedDate);
      host.replaceChildren(nextGame);
    } else if (existing.getAttribute("date") !== this.selectedDate) {
      existing.setAttribute("date", this.selectedDate);
    }
  }

  #selectGame(nextId: GameId): void {
    if (nextId === this.activeGameId) return;
    const nextGame = getGameDefinition(nextId);
    const nextDate = this.#selectedByCadence[nextGame.cadence];
    const { year, month } = parseYearMonth(nextDate);

    this.activeGameId = nextId;
    this.selectedDate = nextDate;
    this.dayStatuses = {};
    void this.#refreshGameData(nextId, year, month);
  }

  #handleDateSelect = (e: CustomEvent<DateSelectDetail>): void => {
    const activeGame = getGameDefinition(this.activeGameId);
    this.#selectedByCadence[activeGame.cadence] = e.detail.date;
    this.selectedDate = e.detail.date;
  };

  #handleMonthChange = (e: CustomEvent<MonthChangeDetail>): void => {
    void this.#refreshMonthStatuses(e.detail.year, e.detail.month);
  };

  #handleGameProgress = (e: CustomEvent<GameProgressDetail>): void => {
    if (e.detail.gameId !== this.activeGameId) return;
    this.dayStatuses = {
      ...this.dayStatuses,
      [e.detail.date]: {
        status: e.detail.status,
        score: e.detail.score,
        maxScore: e.detail.maxScore,
        won: e.detail.won,
      },
    };
    void this.#refreshStats(this.activeGameId);
  };

  #toggleCalendar = (): void => {
    this.calendarOpen = !this.calendarOpen;
  };

  override render(): TemplateResult {
    const activeGame = getGameDefinition(this.activeGameId);
    const footerMeta =
      this.gameStats.played > 0
        ? `Played ${this.gameStats.played} · Won ${this.gameStats.won} · ${this.gameStats.winRate}%`
        : activeGame.description;

    return html`
      <div class="shell">
        <header class="top-bar">
          <h1 class="brand">Connexions</h1>
          <button
            type="button"
            class="header-action"
            aria-expanded=${this.calendarOpen ? "true" : "false"}
            @click=${this.#toggleCalendar}
          >
            ${this.calendarOpen ? "Hide Archive" : "Archive"}
          </button>
        </header>

        ${
          GAME_REGISTRY.length > 1
            ? html`
                <nav class="game-switcher" aria-label="Games">
                  ${GAME_REGISTRY.map(
                    (game) => html`
                      <button
                        type="button"
                        class="game-tab ${game.id === this.activeGameId ? "game-tab--active" : ""}"
                        aria-current=${game.id === this.activeGameId ? "page" : "false"}
                        @click=${() => this.#selectGame(game.id)}
                      >
                        ${game.label}
                      </button>
                    `,
                  )}
                </nav>
              `
            : null
        }

        <main class="workspace">
          ${
            this.calendarOpen
              ? html`
                  <section class="calendar-section" aria-label="Puzzle archive">
                    <puzzle-calendar
                      .mode=${activeGame.cadence}
                      .selectedDate=${this.selectedDate}
                      .dayStatuses=${this.dayStatuses}
                      @date-select=${this.#handleDateSelect}
                      @month-change=${this.#handleMonthChange}
                    ></puzzle-calendar>
                  </section>
                `
              : null
          }

          <section
            id="game-host"
            class="game-host"
            aria-label=${activeGame.label}
            @game-progress=${this.#handleGameProgress}
          ></section>
        </main>

        <footer class="footer">
          <span>${activeGame.label}</span>
          <span>${footerMeta}</span>
        </footer>
      </div>
    `;
  }
}

customElements.define("connexions-app", ConnexionsApp);

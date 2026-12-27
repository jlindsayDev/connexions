import { css, html, LitElement, type PropertyValues, type TemplateResult } from "lit";
import { DEFAULT_GAME_ID, GAME_REGISTRY, getGameDefinition } from "../games/registry.ts";
import { fetchMonthStatuses } from "../lib/db.ts";
import { padNums } from "../lib/utils.ts";
import type { DateSelectDetail, DayStatusMap, GameId, GameProgressDetail } from "../types.ts";
import type { MonthChangeDetail } from "./calendar.ts";

const formatToday = (): string => {
  const now = new Date();
  return padNums(now.getFullYear(), now.getMonth() + 1, now.getDate());
};

export class ConnexionsApp extends LitElement {
  static override properties = {
    activeGameId: { state: true },
    selectedDate: { state: true },
    calendarOpen: { state: true },
    dayStatuses: { state: true },
  };

  declare activeGameId: GameId;
  declare selectedDate: string;
  declare calendarOpen: boolean;
  declare dayStatuses: DayStatusMap;

  #viewedYear: number;
  #viewedMonth: number;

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
      gap: 0.75rem;
      font-size: 0.8rem;
      color: var(--text-muted);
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
    const now = new Date();
    this.#viewedYear = now.getFullYear();
    this.#viewedMonth = now.getMonth();
    this.activeGameId = DEFAULT_GAME_ID;
    this.selectedDate = formatToday();
    this.calendarOpen = true;
    this.dayStatuses = {};
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.#refreshMonthStatuses(this.#viewedYear, this.#viewedMonth);
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("activeGameId") || changed.has("selectedDate")) {
      this.#syncGameElement();
    }
  }

  async #refreshMonthStatuses(year: number, month: number): Promise<void> {
    this.#viewedYear = year;
    this.#viewedMonth = month;
    try {
      this.dayStatuses = await fetchMonthStatuses(year, month);
    } catch {
      this.dayStatuses = {};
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

  #handleDateSelect = (e: CustomEvent<DateSelectDetail>): void => {
    this.selectedDate = e.detail.date;
  };

  #handleMonthChange = (e: CustomEvent<MonthChangeDetail>): void => {
    void this.#refreshMonthStatuses(e.detail.year, e.detail.month);
  };

  #handleGameProgress = (e: CustomEvent<GameProgressDetail>): void => {
    this.dayStatuses = {
      ...this.dayStatuses,
      [e.detail.date]: e.detail.status,
    };
  };

  #toggleCalendar = (): void => {
    this.calendarOpen = !this.calendarOpen;
  };

  override render(): TemplateResult {
    const activeGame = getGameDefinition(this.activeGameId);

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
                        @click=${() => {
                          this.activeGameId = game.id;
                        }}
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
          <span>${activeGame.description}</span>
        </footer>
      </div>
    `;
  }
}

customElements.define("connexions-app", ConnexionsApp);

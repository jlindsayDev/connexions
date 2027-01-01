import { html, LitElement, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { DEFAULT_GAME_ID, GAME_REGISTRY, getGameDefinition } from "../games/registry.ts";
import { fetchGameStats, fetchMonthPlayStatuses } from "../lib/db.ts";
import { getSyncSnapshot, initSession, subscribeSync, type SyncSnapshot } from "../lib/sync.ts";
import { getLatestWednesday, getTodayString, shiftIsoDate } from "../lib/utils.ts";
import appShellCss from "../styles/app-shell.css?inline";
import { cssSheet, sharedStyles } from "../styles/index.ts";
import type {
  DateSelectDetail,
  DayStatusMap,
  GameCadence,
  GameDefinition,
  GameId,
  GameProgressDetail,
  GameStatsSummary,
} from "../types.ts";
import type { AccountDialog } from "./account-dialog.ts";
import type { MonthChangeDetail } from "./calendar.ts";

type MobileView = "hub" | "play";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const parseYearMonth = (isoDate: string): { year: number; month: number } => {
  const groups = isoDate.match(/^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/)?.groups;
  if (!groups) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }
  return {
    year: Number.parseInt(groups.year, 10),
    month: Number.parseInt(groups.month, 10) - 1,
  };
};

const parseRouteHash = (): { gameId: GameId; date: string } | null => {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return null;
  const [gamePart, datePart] = raw.split("/");
  if (!gamePart || !datePart || !ISO_DATE_RE.test(datePart)) return null;
  const known = GAME_REGISTRY.find((g) => g.id === gamePart);
  if (!known) return null;
  return { gameId: known.id, date: datePart };
};

const EMPTY_STATS: GameStatsSummary = {
  played: 0,
  completed: 0,
  won: 0,
  winRate: 0,
};

const GAMES_BY_CADENCE = Map.groupBy(GAME_REGISTRY, (game) => game.cadence);

const GAME_GROUPS: readonly { label: string; games: readonly GameDefinition[] }[] = [
  { label: "Daily", games: GAMES_BY_CADENCE.get("daily") ?? [] },
  { label: "Weekly", games: GAMES_BY_CADENCE.get("weekly") ?? [] },
].filter((group) => group.games.length > 0);

export class ConnexionsApp extends LitElement {
  static override styles = [sharedStyles, cssSheet(appShellCss)];

  static override properties: PropertyDeclarations = {
    activeGameId: { state: true },
    selectedDate: { state: true },
    mobileView: { state: true },
    dayStatuses: { state: true },
    gameStats: { state: true },
    syncState: { state: true },
  };

  declare activeGameId: GameId;
  declare selectedDate: string;
  declare mobileView: MobileView;
  declare dayStatuses: DayStatusMap;
  declare gameStats: GameStatsSummary;
  declare syncState: SyncSnapshot;

  #viewedYear: number;
  #viewedMonth: number;
  #selectedByCadence: Record<GameCadence, string>;
  #listeners: AbortController | null = null;
  #unsubscribeSync: (() => void) | null = null;

  constructor() {
    super();
    this.#selectedByCadence = {
      daily: getTodayString(),
      weekly: getLatestWednesday(),
    };

    const route = parseRouteHash();
    const initialGame = getGameDefinition(route?.gameId ?? DEFAULT_GAME_ID);
    const initialDate = route?.date ?? this.#selectedByCadence[initialGame.cadence];
    this.#selectedByCadence[initialGame.cadence] = initialDate;

    const { year, month } = parseYearMonth(initialDate);
    this.#viewedYear = year;
    this.#viewedMonth = month;
    this.activeGameId = initialGame.id;
    this.selectedDate = initialDate;
    this.mobileView = route ? "play" : "hub";
    this.dayStatuses = {};
    this.gameStats = EMPTY_STATS;
    this.syncState = getSyncSnapshot();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#listeners = new AbortController();
    window.addEventListener("popstate", this.#handlePopState, {
      signal: this.#listeners.signal,
    });
    this.#unsubscribeSync = subscribeSync((next, changeKind) => {
      this.syncState = next;
      if (changeKind !== "none") {
        void this.#refreshGameData(this.activeGameId, this.#viewedYear, this.#viewedMonth);
        if (changeKind === "bulk") {
          this.#reloadActiveGame();
        }
      }
    });
    void initSession();
    void this.#refreshGameData(this.activeGameId, this.#viewedYear, this.#viewedMonth);
  }

  override disconnectedCallback(): void {
    this.#listeners?.abort();
    this.#listeners = null;
    this.#unsubscribeSync?.();
    this.#unsubscribeSync = null;
    super.disconnectedCallback();
  }

  #reloadActiveGame(): void {
    const active = this.renderRoot.querySelector<HTMLElement & { reload?: () => void }>(
      ".game-stage > *",
    );
    active?.reload?.();
  }

  #openAccountDialog = (): void => {
    const dialog = this.renderRoot.querySelector<AccountDialog>("account-dialog");
    dialog?.open();
  };

  #handlePlaysImported = (): void => {
    void this.#refreshGameData(this.activeGameId, this.#viewedYear, this.#viewedMonth);
    this.#reloadActiveGame();
  };

  #handlePopState = (): void => {
    const route = parseRouteHash();
    if (!route) {
      this.mobileView = "hub";
      return;
    }
    const def = getGameDefinition(route.gameId);
    this.#selectedByCadence[def.cadence] = route.date;
    this.activeGameId = route.gameId;
    this.selectedDate = route.date;
    this.mobileView = "play";
    const { year, month } = parseYearMonth(route.date);
    void this.#refreshGameData(route.gameId, year, month);
  };

  #syncHash(mode: "push" | "replace", openPlay: boolean): void {
    const nextHash = openPlay ? `#${this.activeGameId}/${this.selectedDate}` : "";
    const targetUrl = `${window.location.pathname}${window.location.search}${nextHash}`;
    if (mode === "push") {
      window.history.pushState(null, "", targetUrl);
    } else {
      window.history.replaceState(null, "", targetUrl);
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

  #selectGame(nextId: GameId): void {
    if (nextId === this.activeGameId) return;
    const nextGame = getGameDefinition(nextId);
    const nextDate = this.#selectedByCadence[nextGame.cadence];
    const { year, month } = parseYearMonth(nextDate);

    this.activeGameId = nextId;
    this.selectedDate = nextDate;
    this.dayStatuses = {};
    if (this.mobileView === "play") {
      this.#syncHash("replace", true);
    }
    void this.#refreshGameData(nextId, year, month);
  }

  #handleGameSelectChange = (e: Event): void => {
    const select = e.currentTarget as HTMLSelectElement;
    this.#selectGame(select.value as GameId);
  };

  #openDate(date: string, enterPlayOnMobile: boolean): void {
    const activeGame = getGameDefinition(this.activeGameId);
    const { year, month } = parseYearMonth(date);
    const monthChanged = year !== this.#viewedYear || month !== this.#viewedMonth;

    this.#selectedByCadence[activeGame.cadence] = date;
    this.selectedDate = date;

    if (enterPlayOnMobile) {
      const wasHub = this.mobileView === "hub";
      this.mobileView = "play";
      this.#syncHash(wasHub ? "push" : "replace", true);
      window.scrollTo({ top: 0, behavior: "instant" });
    } else if (this.mobileView === "play") {
      this.#syncHash("replace", true);
    }

    if (monthChanged) {
      void this.#refreshMonthStatuses(year, month);
    }
  }

  #handleDateSelect = (e: CustomEvent<DateSelectDetail>): void => {
    this.#openDate(e.detail.date, true);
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

  #backToHub = (): void => {
    this.mobileView = "hub";
    this.#syncHash("replace", false);
  };

  #stepDate(direction: -1 | 1): void {
    const activeGame = getGameDefinition(this.activeGameId);
    const deltaDays = activeGame.cadence === "weekly" ? direction * 7 : direction;
    const maxDate = activeGame.cadence === "weekly" ? getLatestWednesday() : getTodayString();
    const candidate = shiftIsoDate(this.selectedDate, deltaDays);
    if (direction > 0 && candidate > maxDate) return;
    this.#openDate(candidate, false);
  }

  #stepPrev = (): void => {
    this.#stepDate(-1);
  };

  #stepNext = (): void => {
    this.#stepDate(1);
  };

  #renderActiveGame(): TemplateResult {
    switch (this.activeGameId) {
      case "daily-connections":
        return html`<connections-game .date=${this.selectedDate}></connections-game>`;
      case "daily-wordle":
        return html`<wordle-game .date=${this.selectedDate}></wordle-game>`;
      case "daily-four-by-three":
        return html`<four-by-three-game .date=${this.selectedDate}></four-by-three-game>`;
      case "weekly-connections":
        return html`<connections-3x3-game .date=${this.selectedDate}></connections-3x3-game>`;
      case "weekly-wordle":
        return html`<wordle-in-one-game .date=${this.selectedDate}></wordle-in-one-game>`;
      default:
        return html`<connections-game .date=${this.selectedDate}></connections-game>`;
    }
  }

  override render(): TemplateResult {
    const activeGame = getGameDefinition(this.activeGameId);
    const maxDate = activeGame.cadence === "weekly" ? getLatestWednesday() : getTodayString();
    const canStepNext = this.selectedDate < maxDate;
    const statsMeta =
      this.gameStats.played > 0
        ? `Played ${this.gameStats.played} · Won ${this.gameStats.won} · ${this.gameStats.winRate}%`
        : activeGame.description;

    return html`
      <div
        class=${classMap({
          "app-layout": true,
          "app-layout--hub": this.mobileView === "hub",
          "app-layout--play": this.mobileView === "play",
        })}
      >
        <aside class="hub-pane" aria-label="Game archive and selection">
          <header class="brand-bar">
            <h1 class="brand">Connexions</h1>
            <button
              type="button"
              class=${classMap({
                "account-trigger": true,
                "account-trigger--active": this.syncState.authenticated,
              })}
              aria-label=${
                this.syncState.authenticated
                  ? `Account & Sync (${this.syncState.user?.handle ?? "Signed in"})`
                  : "Account & Sync"
              }
              title=${
                this.syncState.authenticated
                  ? `Account & Sync (${this.syncState.user?.handle ?? "Signed in"})`
                  : "Account & Sync"
              }
              @click=${this.#openAccountDialog}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="8" r="4"></circle>
                <path d="M5 20a7 7 0 0 1 14 0"></path>
              </svg>
              ${
                this.syncState.authenticated
                  ? html`
                      <span
                        class=${classMap({
                          "account-dot": true,
                          "account-dot--expired":
                            this.syncState.user?.externalSync.status === "expired",
                        })}
                        aria-hidden="true"
                      ></span>
                    `
                  : nothing
              }
            </button>
          </header>

          ${
            GAME_REGISTRY.length > 1
              ? html`
                  <div class="game-picker">
                    <select
                      class="game-select"
                      aria-label="Choose a game"
                      .value=${this.activeGameId}
                      @change=${this.#handleGameSelectChange}
                    >
                      ${GAME_GROUPS.map(
                        (group) => html`
                          <optgroup label=${group.label}>
                            ${group.games.map(
                              (game) => html`
                                <option value=${game.id} ?selected=${game.id === this.activeGameId}>
                                  ${game.label}
                                </option>
                              `,
                            )}
                          </optgroup>
                        `,
                      )}
                    </select>
                  </div>
                `
              : nothing
          }

          <section aria-label="Puzzle archive">
            <puzzle-calendar
              .mode=${activeGame.cadence}
              .selectedDate=${this.selectedDate}
              .dayStatuses=${this.dayStatuses}
              @date-select=${this.#handleDateSelect}
              @month-change=${this.#handleMonthChange}
            ></puzzle-calendar>
          </section>

          <footer class="hub-footer">
            <span>${activeGame.label}</span>
            <span>${statsMeta}</span>
          </footer>
        </aside>

        <main class="play-pane" aria-label=${activeGame.label}>
          <div class="play-topbar">
            <button
              type="button"
              class="action-btn action-btn--subtle play-back"
              @click=${this.#backToHub}
            >
              &larr; Archive
            </button>

            <hgroup class="play-context">
              <h2 class="play-game-title">${activeGame.label}</h2>
              <p class="play-game-sub">${activeGame.description}</p>
            </hgroup>

            <div class="date-stepper" role="group" aria-label="Navigate puzzle dates">
              <button
                type="button"
                class="action-btn action-btn--subtle action-btn--icon"
                aria-label=${activeGame.cadence === "weekly" ? "Previous week" : "Previous day"}
                @click=${this.#stepPrev}
              >
                &lsaquo;
              </button>
              <time class="stepper-date" datetime=${this.selectedDate}>${this.selectedDate}</time>
              <button
                type="button"
                class="action-btn action-btn--subtle action-btn--icon"
                aria-label=${activeGame.cadence === "weekly" ? "Next week" : "Next day"}
                ?disabled=${!canStepNext}
                @click=${this.#stepNext}
              >
                &rsaquo;
              </button>
            </div>
          </div>

          <section class="game-stage" @game-progress=${this.#handleGameProgress}>
            ${this.#renderActiveGame()}
          </section>
        </main>
      </div>
      <account-dialog @plays-imported=${this.#handlePlaysImported}></account-dialog>
    `;
  }
}

customElements.define("connexions-app", ConnexionsApp);

import {
  css,
  html,
  LitElement,
  type PropertyDeclarations,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import { getLatestWednesday, getTodayString, getWednesdaysInMonth, padNums } from "../lib/utils.ts";
import {
  type DateSelectDetail,
  type DayStatusInfo,
  type DayStatusMap,
  type GameCadence,
  PuzzleStatus,
} from "../types.ts";

export interface MonthChangeDetail {
  year: number;
  month: number;
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

const formatWednesdayLabel = (isoDate: string): string => {
  const [y, m, d] = isoDate.split("-").map((part) => Number.parseInt(part, 10));
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
};

const formatWeeklyStatus = (info: DayStatusInfo | undefined): string => {
  if (!info || info.status === PuzzleStatus.NotAttempted) {
    return "Unplayed";
  }

  const hasScore = info.score !== undefined && info.maxScore !== undefined && info.maxScore > 0;
  const scorePart = hasScore ? ` · ${info.score}/${info.maxScore}` : "";

  if (info.status === PuzzleStatus.Completed) {
    const label = info.won === false ? "Finished" : "✓ Solved";
    return `${label}${scorePart}`;
  }

  return `In progress${scorePart}`;
};

export class PuzzleCalendar extends LitElement {
  static override properties: PropertyDeclarations = {
    mode: { type: String },
    selectedDate: { type: String, attribute: "selected-date" },
    dayStatuses: { attribute: false },
    year: { type: Number },
    month: { type: Number },
  };

  declare mode: GameCadence;
  declare selectedDate: string;
  declare dayStatuses: DayStatusMap;
  declare year: number;
  declare month: number;

  static override styles = css`
    :host {
      display: block;
      color: var(--text-primary);
    }

    .calendar-wrap {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }

    .nav {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .nav-group {
      display: flex;
      align-items: center;
      gap: 0.375rem;
    }

    .month-label {
      font-size: 0.95rem;
      font-weight: 700;
      letter-spacing: -0.01em;
      font-variant-numeric: tabular-nums;
      margin: 0;
    }

    .nav-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 44px;
      min-height: 44px;
      padding: 0 0.75rem;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font: inherit;
      font-size: 0.875rem;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background-color 150ms ease,
        transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
    }

    .nav-btn:hover {
      background: var(--bg-surface-hover);
    }

    .nav-btn:active {
      transform: scale(0.97);
    }

    .nav-btn:focus-visible,
    .day:focus-visible,
    .week-row:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    .grid {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
      gap: 0.375rem;
    }

    .dow {
      text-align: center;
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--text-muted);
      padding-bottom: 0.25rem;
    }

    .day {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.125rem;
      min-height: 44px;
      padding: 0.25rem;
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-md);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font: inherit;
      font-size: 0.875rem;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      transition:
        background-color 150ms ease,
        border-color 150ms ease,
        transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
    }

    .day:hover {
      background: var(--bg-surface-hover);
    }

    .day:active {
      transform: scale(0.96);
    }

    .day--today {
      border-color: var(--border-strong);
      font-weight: 700;
    }

    .day--selected {
      background: var(--accent-bg);
      border-color: var(--accent-bg);
      color: var(--accent-text);
      font-weight: 700;
    }

    .day--selected:hover {
      background: var(--accent-bg);
      opacity: 0.92;
    }

    .status-mark {
      font-size: 0.65rem;
      line-height: 1;
      height: 0.65rem;
      font-weight: 700;
      opacity: 0.85;
    }

    .status-bar {
      width: 12px;
      height: 2px;
      border-radius: 1px;
      background: currentColor;
      opacity: 0.6;
    }

    .weekly-list {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
    }

    .week-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      width: 100%;
      min-height: 48px;
      padding: 0.65rem 0.875rem;
      border: 1px solid var(--border-hairline);
      border-radius: var(--radius-md);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font: inherit;
      text-align: left;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      transition:
        background-color 150ms ease,
        border-color 150ms ease,
        transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
    }

    .week-row:hover {
      background: var(--bg-surface-hover);
    }

    .week-row:active {
      transform: scale(0.99);
    }

    .week-row--current {
      border-color: var(--border-strong);
    }

    .week-row--selected {
      background: var(--accent-bg);
      border-color: var(--accent-bg);
      color: var(--accent-text);
    }

    .week-row--selected:hover {
      background: var(--accent-bg);
      opacity: 0.94;
    }

    .week-primary {
      display: flex;
      align-items: baseline;
      gap: 0.5rem;
      min-width: 0;
    }

    .week-date {
      font-size: 0.9rem;
      font-weight: 700;
      white-space: nowrap;
    }

    .week-index {
      font-size: 0.78rem;
      font-weight: 500;
      color: var(--text-muted);
      white-space: nowrap;
    }

    .week-row--selected .week-index,
    .week-row--selected .week-status {
      color: var(--accent-text);
      opacity: 0.86;
    }

    .week-status {
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--text-muted);
      white-space: nowrap;
      text-align: right;
    }

    .week-status--solved {
      color: var(--status-success);
    }

    .week-status--progress {
      color: var(--text-primary);
    }

    .week-row--selected .week-status--solved,
    .week-row--selected .week-status--progress {
      color: var(--accent-text);
      opacity: 0.95;
    }

    .legend {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      font-size: 0.75rem;
      color: var(--text-muted);
      padding-top: 0.25rem;
    }

    .legend-items {
      display: flex;
      align-items: center;
      gap: 0.625rem;
    }

    @media (prefers-reduced-motion: reduce) {
      .nav-btn,
      .day,
      .week-row {
        transition: none;
      }
    }
  `;

  constructor() {
    super();
    const now = new Date();
    this.mode = "daily";
    this.selectedDate = "";
    this.dayStatuses = {};
    this.year = now.getFullYear();
    this.month = now.getMonth();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("selectedDate") && this.selectedDate) {
      const match = this.selectedDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (match) {
        const nextYear = Number.parseInt(match[1], 10);
        const nextMonth = Number.parseInt(match[2], 10) - 1;
        if (nextYear !== this.year || nextMonth !== this.month) {
          this.year = nextYear;
          this.month = nextMonth;
          this.#emitMonthChange();
        }
      }
    }
  }

  #emitMonthChange(): void {
    this.dispatchEvent(
      new CustomEvent<MonthChangeDetail>("month-change", {
        detail: { year: this.year, month: this.month },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #decrementMonth = (): void => {
    if (this.month === 0) {
      this.month = 11;
      this.year -= 1;
    } else {
      this.month -= 1;
    }
    this.#emitMonthChange();
  };

  #incrementMonth = (): void => {
    if (this.month === 11) {
      this.month = 0;
      this.year += 1;
    } else {
      this.month += 1;
    }
    this.#emitMonthChange();
  };

  #jumpToCurrent = (): void => {
    const targetDate = this.mode === "weekly" ? getLatestWednesday() : getTodayString();
    const [y, m] = targetDate.split("-").map((part) => Number.parseInt(part, 10));
    this.year = y;
    this.month = m - 1;
    this.#emitMonthChange();
    this.#selectDate(targetDate);
  };

  #selectDay(day: number): void {
    this.#selectDate(padNums(this.year, this.month + 1, day));
  }

  #selectDate(date: string): void {
    this.selectedDate = date;
    this.dispatchEvent(
      new CustomEvent<DateSelectDetail>("date-select", {
        detail: { date },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #renderStatusIndicator(status: PuzzleStatus | undefined): TemplateResult {
    if (status === PuzzleStatus.Completed) {
      return html`<span class="status-mark" aria-hidden="true">✓</span>`;
    }
    if (status === PuzzleStatus.InProgress) {
      return html`<span class="status-bar" aria-hidden="true"></span>`;
    }
    return html`<span class="status-mark" aria-hidden="true"></span>`;
  }

  #renderDailyGrid(monthName: string): TemplateResult {
    const firstDayIndex = new Date(this.year, this.month, 1).getDay();
    const daysInMonth = new Date(this.year, this.month + 1, 0).getDate();
    const todayStr = getTodayString();

    const emptySlots = Array.from({ length: firstDayIndex }, (_, idx) => idx);
    const days = Array.from({ length: daysInMonth }, (_, idx) => idx + 1);

    return html`
      <div class="grid" role="grid" aria-label="${monthName} ${this.year}">
        ${WEEKDAYS.map((day) => html`<div class="dow" role="columnheader">${day}</div>`)}
        ${emptySlots.map(() => html`<div aria-hidden="true"></div>`)}
        ${days.map((day) => {
          const dateStr = padNums(this.year, this.month + 1, day);
          const isSelected = this.selectedDate === dateStr;
          const isToday = dateStr === todayStr;
          const status = this.dayStatuses[dateStr]?.status;

          const statusLabel =
            status === PuzzleStatus.Completed
              ? ", completed"
              : status === PuzzleStatus.InProgress
                ? ", in progress"
                : "";

          const classes = ["day", isToday ? "day--today" : "", isSelected ? "day--selected" : ""]
            .filter(Boolean)
            .join(" ");

          return html`
            <button
              type="button"
              class=${classes}
              aria-pressed=${isSelected ? "true" : "false"}
              aria-label="${monthName} ${day}, ${this.year}${statusLabel}"
              @click=${() => this.#selectDay(day)}
            >
              <span>${day}</span>
              ${this.#renderStatusIndicator(status)}
            </button>
          `;
        })}
      </div>
    `;
  }

  #renderWeeklyList(monthName: string): TemplateResult {
    const wednesdays = getWednesdaysInMonth(this.year, this.month);
    const currentWednesday = getLatestWednesday();

    return html`
      <div class="weekly-list" role="list" aria-label="${monthName} ${this.year} weekly editions">
        ${wednesdays.map((dateStr, index) => {
          const isSelected = this.selectedDate === dateStr;
          const isCurrent = dateStr === currentWednesday;
          const info = this.dayStatuses[dateStr];
          const statusText = formatWeeklyStatus(info);

          const statusClass =
            info?.status === PuzzleStatus.Completed
              ? "week-status week-status--solved"
              : info?.status === PuzzleStatus.InProgress
                ? "week-status week-status--progress"
                : "week-status";

          const rowClasses = [
            "week-row",
            isCurrent ? "week-row--current" : "",
            isSelected ? "week-row--selected" : "",
          ]
            .filter(Boolean)
            .join(" ");

          return html`
            <button
              type="button"
              role="listitem"
              class=${rowClasses}
              aria-pressed=${isSelected ? "true" : "false"}
              aria-label="Week ${index + 1}, ${formatWednesdayLabel(dateStr)}, ${statusText}"
              @click=${() => this.#selectDate(dateStr)}
            >
              <span class="week-primary">
                <span class="week-date">${formatWednesdayLabel(dateStr)}</span>
                <span class="week-index"> Week ${index + 1}${isCurrent ? " · Latest" : ""} </span>
              </span>
              <span class=${statusClass}>${statusText}</span>
            </button>
          `;
        })}
      </div>
    `;
  }

  override render(): TemplateResult {
    const firstDay = new Date(this.year, this.month, 1);
    const monthName = firstDay.toLocaleString("default", { month: "long" });

    return html`
      <div class="calendar-wrap">
        <div class="nav">
          <div class="nav-group">
            <button
              type="button"
              class="nav-btn"
              aria-label="Previous month"
              @click=${this.#decrementMonth}
            >
              &larr;
            </button>
            <button
              type="button"
              class="nav-btn"
              aria-label="Next month"
              @click=${this.#incrementMonth}
            >
              &rarr;
            </button>
          </div>

          <h2 class="month-label">${monthName} ${this.year}</h2>

          <button type="button" class="nav-btn" @click=${this.#jumpToCurrent}>
            ${this.mode === "weekly" ? "This Week" : "Today"}
          </button>
        </div>

        ${this.mode === "weekly" ? this.#renderWeeklyList(monthName) : this.#renderDailyGrid(monthName)}

        <div class="legend">
          <span>${this.mode === "weekly" ? "Weekly drops · Wednesdays" : "Daily archive"}</span>
          <div class="legend-items">
            <span>✓ Solved</span>
            <span aria-hidden="true">·</span>
            <span>— In progress</span>
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define("puzzle-calendar", PuzzleCalendar);

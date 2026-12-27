import { css, html, LitElement, type PropertyValues, type TemplateResult } from "lit";
import { padNums } from "../lib/utils.ts";
import {
  type DateSelectDetail,
  type DayStatusMap,
  type GameCadence,
  PuzzleStatus,
} from "../types.ts";

export interface MonthChangeDetail {
  year: number;
  month: number;
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

const getTodayString = (): string => {
  const now = new Date();
  return padNums(now.getFullYear(), now.getMonth() + 1, now.getDate());
};

const getWeekStartDateString = (year: number, month: number, day: number): string => {
  const date = new Date(year, month, day);
  date.setDate(date.getDate() - date.getDay());
  return padNums(date.getFullYear(), date.getMonth() + 1, date.getDate());
};

export class PuzzleCalendar extends LitElement {
  static override properties = {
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
    .day:focus-visible {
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

    .day--in-week {
      background: var(--bg-surface);
      border-color: var(--border-strong);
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
      .day {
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

  #jumpToToday = (): void => {
    const now = new Date();
    this.year = now.getFullYear();
    this.month = now.getMonth();
    this.#emitMonthChange();
    const today =
      this.mode === "weekly"
        ? getWeekStartDateString(this.year, this.month, now.getDate())
        : padNums(this.year, this.month + 1, now.getDate());
    this.#selectDate(today);
  };

  #selectDay(day: number): void {
    const targetDate =
      this.mode === "weekly"
        ? getWeekStartDateString(this.year, this.month, day)
        : padNums(this.year, this.month + 1, day);
    this.#selectDate(targetDate);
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

  #renderStatusIndicator(status: PuzzleStatus | undefined): TemplateResult | null {
    if (status === PuzzleStatus.Completed) {
      return html`<span class="status-mark" aria-hidden="true">✓</span>`;
    }
    if (status === PuzzleStatus.InProgress) {
      return html`<span class="status-bar" aria-hidden="true"></span>`;
    }
    return html`<span class="status-mark" aria-hidden="true"></span>`;
  }

  override render(): TemplateResult {
    const firstDay = new Date(this.year, this.month, 1);
    const firstDayIndex = firstDay.getDay();
    const monthName = firstDay.toLocaleString("default", { month: "long" });
    const daysInMonth = new Date(this.year, this.month + 1, 0).getDate();
    const todayStr = getTodayString();

    const emptySlots = Array.from({ length: firstDayIndex }, (_, idx) => idx);
    const days = Array.from({ length: daysInMonth }, (_, idx) => idx + 1);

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

          <button type="button" class="nav-btn" @click=${this.#jumpToToday}>Today</button>
        </div>

        <div class="grid" role="grid" aria-label="${monthName} ${this.year}">
          ${WEEKDAYS.map((day) => html`<div class="dow" role="columnheader">${day}</div>`)}
          ${emptySlots.map(() => html`<div aria-hidden="true"></div>`)}
          ${days.map((day) => {
            const dateStr = padNums(this.year, this.month + 1, day);
            const weekAnchor = getWeekStartDateString(this.year, this.month, day);
            const isSelected =
              this.mode === "weekly"
                ? this.selectedDate === weekAnchor && dateStr === weekAnchor
                : this.selectedDate === dateStr;
            const isInSelectedWeek =
              this.mode === "weekly" &&
              Boolean(this.selectedDate) &&
              weekAnchor === this.selectedDate;
            const isToday = dateStr === todayStr;
            const statusKey = this.mode === "weekly" ? weekAnchor : dateStr;
            const status = this.dayStatuses[statusKey];

            const statusLabel =
              status === PuzzleStatus.Completed
                ? ", completed"
                : status === PuzzleStatus.InProgress
                  ? ", in progress"
                  : "";

            const classes = [
              "day",
              isToday ? "day--today" : "",
              isInSelectedWeek ? "day--in-week" : "",
              isSelected ? "day--selected" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return html`
              <button
                type="button"
                class=${classes}
                aria-pressed=${isSelected || isInSelectedWeek ? "true" : "false"}
                aria-label="${monthName} ${day}, ${this.year}${statusLabel}"
                @click=${() => this.#selectDay(day)}
              >
                <span>${day}</span>
                ${this.#renderStatusIndicator(status)}
              </button>
            `;
          })}
        </div>

        <div class="legend">
          <span>${this.mode === "weekly" ? "Weekly edition" : "Daily archive"}</span>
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

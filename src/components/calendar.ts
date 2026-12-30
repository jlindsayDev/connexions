import {
  html,
  LitElement,
  type PropertyDeclarations,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import { classMap } from "lit/directives/class-map.js";
import { getLatestWednesday, getTodayString, getWednesdaysInMonth, padNums } from "../lib/utils.ts";
import calendarCss from "../styles/calendar.css?inline";
import { cssSheet, sharedStyles } from "../styles/index.ts";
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

const WEDNESDAY_FORMATTER = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const MONTH_FORMATTER = new Intl.DateTimeFormat(undefined, { month: "long" });

const formatWednesdayLabel = (isoDate: string): string => {
  const [y, m, d] = isoDate.split("-").map((part) => Number.parseInt(part, 10));
  return WEDNESDAY_FORMATTER.format(new Date(y, m - 1, d));
};

const formatWeeklyStatus = (info: DayStatusInfo | undefined): string => {
  if (!info || info.status === PuzzleStatus.NotAttempted) return "Unplayed";

  const hasScore = info.score !== undefined && info.maxScore !== undefined && info.maxScore > 0;
  const scorePart = hasScore ? ` · ${info.score}/${info.maxScore}` : "";

  if (info.status === PuzzleStatus.Completed) {
    const label = info.won === false ? "Finished" : "✓ Solved";
    return `${label}${scorePart}`;
  }
  return `In progress${scorePart}`;
};

export class PuzzleCalendar extends LitElement {
  static override styles = [sharedStyles, cssSheet(calendarCss)];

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
      const groups = this.selectedDate.match(
        /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/,
      )?.groups;
      if (groups) {
        const nextYear = Number.parseInt(groups.year, 10);
        const nextMonth = Number.parseInt(groups.month, 10) - 1;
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

          return html`
            <button
              type="button"
              class=${classMap({
                day: true,
                "day--today": isToday,
                "day--selected": isSelected,
              })}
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

          return html`
            <button
              type="button"
              role="listitem"
              class=${classMap({
                "week-row": true,
                "week-row--current": isCurrent,
                "week-row--selected": isSelected,
              })}
              aria-pressed=${isSelected ? "true" : "false"}
              aria-label="Week ${index + 1}, ${formatWednesdayLabel(dateStr)}, ${statusText}"
              @click=${() => this.#selectDate(dateStr)}
            >
              <span class="week-primary">
                <time class="week-date" datetime=${dateStr}>${formatWednesdayLabel(dateStr)}</time>
                <span class="week-index">Week ${index + 1}${isCurrent ? " · Latest" : ""}</span>
              </span>
              <span
                class=${classMap({
                  "week-status": true,
                  "week-status--solved": info?.status === PuzzleStatus.Completed,
                  "week-status--progress": info?.status === PuzzleStatus.InProgress,
                })}
              >
                ${statusText}
              </span>
            </button>
          `;
        })}
      </div>
    `;
  }

  override render(): TemplateResult {
    const monthName = MONTH_FORMATTER.format(new Date(this.year, this.month, 1));

    return html`
      <div class="calendar-wrap">
        <div class="nav">
          <div class="nav-group">
            <button
              type="button"
              class="action-btn action-btn--subtle action-btn--icon"
              aria-label="Previous month"
              @click=${this.#decrementMonth}
            >
              &larr;
            </button>
            <button
              type="button"
              class="action-btn action-btn--subtle action-btn--icon"
              aria-label="Next month"
              @click=${this.#incrementMonth}
            >
              &rarr;
            </button>
          </div>

          <h2 class="month-label">${monthName} ${this.year}</h2>

          <button type="button" class="action-btn action-btn--subtle" @click=${this.#jumpToCurrent}>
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

/**
 * The summaries of past days, as they were known at any time since. When a day ends, its sums are
 * kept. What is learned later is kept as a correction, with the place of the request that brought
 * it: so a reading of what was known at some time takes the corrections up to then.
 */
import { lowerBound } from "./order.ts";
import type { CountedDays } from "./past.ts";
import { addSummary, RiskSums, summaryOn } from "./risk-sums.ts";
import type { DueSum, Summary } from "./risk-sums.ts";

/** The sums at the end of a day. They hold until the next day that is kept. */
export interface EndedDay {
  readonly day: number;
  readonly rows: readonly DueSum[];
}

/** What a late scan changes in the summary of one day. */
export interface DayCorrection {
  readonly seq: number;
  readonly change: Summary;
}

/** What a late flag changes: from `from` to `to`, these exposures were exploited already. */
export interface FlagCorrection {
  readonly seq: number;
  readonly from: number;
  readonly to: number;
  readonly rows: readonly DueSum[];
}

export class DaySums {
  readonly ended: EndedDay[] = [];
  /** In the order they were learned. */
  readonly dayCorrections: DayCorrection[] = [];
  readonly flagCorrections: FlagCorrection[] = [];
  readonly #correctionsByDay = new Map<number, DayCorrection[]>();

  end(day: number, rows: readonly DueSum[]): void {
    this.ended.push({ day, rows });
  }

  /** Keeps what a late flag changes, with exposures that count the same for the same days. */
  correctFlag(seq: number, days: readonly CountedDays[]): void {
    const spans = new Map<string, { from: number; to: number; sums: RiskSums }>();
    for (const { from, to, counted } of days) {
      const key = `${from}-${to}`;
      let span = spans.get(key);
      if (!span) spans.set(key, (span = { from, to, sums: new RiskSums() }));
      span.sums.count(1, counted);
    }
    for (const { from, to, sums } of spans.values()) {
      this.flagCorrections.push({ seq, from, to, rows: sums.rows() });
    }
  }

  correctDay(correction: DayCorrection): void {
    const { day, open_exposures, overdue, exploited_open, risk } = correction.change;
    if (!open_exposures && !overdue && !exploited_open && !risk) return;
    this.dayCorrections.push(correction);
    const known = this.#correctionsByDay.get(day);
    if (known) known.push(correction);
    else this.#correctionsByDay.set(day, [correction]);
  }

  /** The summary of a day that has ended, as known from the requests before `cut`. */
  summary(day: number, cut: number): Summary {
    let summary = summaryOn(day, this.ended[this.#placeOf(day)]?.rows ?? []);
    for (const { seq, change } of this.#correctionsByDay.get(day) ?? []) {
      if (seq < cut) summary = addSummary(summary, 1, change);
    }
    for (const { seq, from, to, rows } of this.flagCorrections) {
      if (seq < cut && from <= day && day <= to) {
        summary = addSummary(summary, 1, flagged(day, rows));
      }
    }
    return summary;
  }

  #placeOf(day: number): number {
    return lowerBound(this.ended, day + 1, (one, wanted) => one.day - wanted) - 1;
  }
}

/** What it adds that exposures are exploited which were counted as just open. */
function flagged(day: number, rows: readonly DueSum[]): Summary {
  const open = summaryOn(day, rows);
  return { ...open, open_exposures: 0, overdue: 0, exploited_open: open.open_exposures, risk: open.risk * 9 };
}

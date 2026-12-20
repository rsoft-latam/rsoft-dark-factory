/**
 * The fleet's open exposures added up by fix-by day, kept in step with every change. The summary
 * of any day from now on follows from these sums, however many exposures are open.
 */
import type { Advisory, Exposure } from "./model.ts";

/** The exposures with one fix-by day. The weight is that of a day on which none is overdue. */
export interface DueSum {
  readonly fix_by: number;
  readonly count: number;
  readonly exploited: number;
  readonly weight: number;
}

export interface Summary {
  readonly day: number;
  readonly open_exposures: number;
  readonly overdue: number;
  readonly exploited_open: number;
  readonly risk: number;
}

const EXPLOITED_FACTOR = 10;
const OVERDUE_FACTOR = 5;

export class RiskSums {
  readonly #byFixBy = new Map<number, DueSum>();
  #rows: readonly DueSum[] | null = null;

  /** Counts an open exposure in (`1`) or out (`-1`), at the weight it has at this moment. */
  count(sign: 1 | -1, exposure: Exposure, advisory: Advisory, criticality: number): void {
    const isExploited = advisory.exploited_day !== null;
    const weight = criticality * advisory.severity * (isExploited ? EXPLOITED_FACTOR : 1);
    const { fix_by } = exposure;
    const before = this.#byFixBy.get(fix_by) ?? { fix_by, count: 0, exploited: 0, weight: 0 };
    const count = before.count + sign;
    if (count === 0) this.#byFixBy.delete(fix_by);
    else {
      const exploited = before.exploited + (isExploited ? sign : 0);
      this.#byFixBy.set(fix_by, { fix_by, count, exploited, weight: before.weight + sign * weight });
    }
    this.#rows = null;
  }

  /** The sums as they are now. The same list until they change; later changes leave it alone. */
  rows(): readonly DueSum[] {
    this.#rows ??= [...this.#byFixBy.values()];
    return this.#rows;
  }
}

/** The summary of a day on which these exposures are open (section 11). */
export function summaryOn(day: number, rows: readonly DueSum[]): Summary {
  let [open_exposures, overdue, exploited_open, risk] = [0, 0, 0, 0];
  for (const { fix_by, count, exploited, weight } of rows) {
    const isOverdue = day > fix_by;
    open_exposures += count;
    exploited_open += exploited;
    if (isOverdue) overdue += count;
    risk += weight * (isOverdue ? OVERDUE_FACTOR : 1);
  }
  return { day, open_exposures, overdue, exploited_open, risk };
}

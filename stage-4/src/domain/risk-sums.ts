/**
 * The open exposures added up by fix-by day and by the last day of their acceptance. The summary
 * of a day follows from these sums, however many exposures are open.
 */

/** Exposures with one fix-by day. The weight is that of a day on which they are just open. */
export interface DueSum {
  readonly fix_by: number;
  /** They are accepted up to this day, or not at all. */
  readonly accepted_until: number | null;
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

/** What one exposure adds to the sums. */
export interface Counted {
  readonly fix_by: number;
  readonly accepted_until: number | null;
  readonly criticality: number;
  readonly severity: number;
  readonly isExploited: boolean;
}

const EXPLOITED_FACTOR = 10;
const OVERDUE_FACTOR = 5;

export class RiskSums {
  readonly #byDue = new Map<string, DueSum>();
  #rows: readonly DueSum[] | null = null;

  /** Counts an exposure in (`1`) or out (`-1`). */
  count(sign: 1 | -1, one: Counted): void {
    const { fix_by, accepted_until, isExploited } = one;
    const key = `${fix_by}/${accepted_until}`;
    const before = this.#byDue.get(key);
    const count = (before?.count ?? 0) + sign;
    if (count === 0) this.#byDue.delete(key);
    else {
      const weight = weightIn(one, false);
      this.#byDue.set(key, {
        fix_by,
        accepted_until,
        count,
        exploited: (before?.exploited ?? 0) + (isExploited ? sign : 0),
        weight: (before?.weight ?? 0) + sign * weight,
      });
    }
    this.#rows = null;
  }

  /** The sums as they are now. The same list until they change; later changes leave it alone. */
  rows(): readonly DueSum[] {
    this.#rows ??= [...this.#byDue.values()];
    return this.#rows;
  }
}

/** The weight of an exposure that is not accepted (section 11). */
export function weightIn({ criticality, severity, isExploited }: Counted, isOverdue: boolean): number {
  const factor = (isExploited ? EXPLOITED_FACTOR : 1) * (isOverdue ? OVERDUE_FACTOR : 1);
  return criticality * severity * factor;
}

/** A summary without any exposure, to add to. */
export function noSummary(day: number): { -readonly [Field in keyof Summary]: Summary[Field] } {
  return { day, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 };
}

/** The summary of a day on which these exposures are open (section 11). */
export function summaryOn(day: number, rows: readonly DueSum[]): Summary {
  let [open_exposures, overdue, exploited_open, risk] = [0, 0, 0, 0];
  for (const { fix_by, accepted_until, count, exploited, weight } of rows) {
    open_exposures += count;
    exploited_open += exploited;
    if (accepted_until !== null && accepted_until >= day) continue;
    const isOverdue = day > fix_by;
    if (isOverdue) overdue += count;
    risk += weight * (isOverdue ? OVERDUE_FACTOR : 1);
  }
  return { day, open_exposures, overdue, exploited_open, risk };
}

/** One summary with another added to it, or taken away. Both are of the same day. */
export function addSummary(one: Summary, sign: 1 | -1, other: Summary): Summary {
  return {
    day: one.day,
    open_exposures: one.open_exposures + sign * other.open_exposures,
    overdue: one.overdue + sign * other.overdue,
    exploited_open: one.exploited_open + sign * other.exploited_open,
    risk: one.risk + sign * other.risk,
  };
}

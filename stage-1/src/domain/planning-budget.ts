/**
 * How much of the recent time went into planning. Plans asked for together are made one after
 * another, so each one waits for those before it, and all must be answered within a second.
 */

/** The time the counts below look back on. */
const WINDOW_MS = 1_000;
/** Enough when nothing but the day changed: only a burst of plans asks for that. */
const SAME_STATE_MS = 300;
/** Enough whatever changed in between. Days played one request at a time stay far below. */
const ANY_STATE_MS = 700;

export class PlanningBudget {
  #spent: { readonly state: object; readonly end: number; readonly ms: number }[] = [];
  readonly #now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  /** Runs the work, and counts the time it takes as spent on that state. */
  measure<Result>(state: object, work: () => Result): Result {
    const start = this.#now();
    try {
      return work();
    } finally {
      const end = this.#now();
      this.#spent.push({ state, end, ms: end - start });
    }
  }

  /** Why no more time should go into a long plan for this state now, or null. */
  exhausted(state: object): string | null {
    const since = this.#now() - WINDOW_MS;
    this.#spent = this.#spent.filter((one) => one.end > since);
    const all = total(this.#spent);
    const same = total(this.#spent.filter((one) => one.state === state));
    if (same > SAME_STATE_MS) return `${same.toFixed(0)} ms of the last second on the same state`;
    if (all > ANY_STATE_MS) return `${all.toFixed(0)} ms of the last second`;
    return null;
  }
}

function total(spent: readonly { readonly ms: number }[]): number {
  return spent.reduce((sum, one) => sum + one.ms, 0);
}

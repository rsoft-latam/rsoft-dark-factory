/**
 * How long the service may go on making long plans while requests wait. Requests are handled
 * one after another, so the last of many sent together waits for all the others, and it too must
 * be answered within a second. A client that sends one request at a time never uses the budget
 * up: nothing waits, so it is renewed before every request.
 */
const BUDGET_MS = 100;

export class PlanningBudget {
  #spent = 0;
  readonly #now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  /** To be called when no request is waiting. */
  renew(): void {
    this.#spent = 0;
  }

  /** Runs the work and counts the time it takes. */
  measure<Result>(work: () => Result): Result {
    const start = this.#now();
    try {
      return work();
    } finally {
      this.#spent += this.#now() - start;
    }
  }

  get spent(): number {
    return this.#spent;
  }

  get isUsedUp(): boolean {
    return this.#spent > BUDGET_MS;
  }
}

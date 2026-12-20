/**
 * Puts complete requests in a line and lets them go one at a time. Between two of them the
 * process reads from its connections, so the line shows how many requests really are waiting.
 */

/** A new connection is accepted in one turn of the event loop and read in a later one. */
const TURNS_BEFORE_EMPTY = 3;

export class RequestQueue {
  readonly #waiting: (() => void)[] = [];
  readonly #onEmpty: () => void;
  #isMoving = false;
  #emptyTurns = 0;

  /** `onEmpty` is called each time every request was let go and no other has come in. */
  constructor(onEmpty: () => void) {
    this.#onEmpty = onEmpty;
  }

  /** Resolves when it is the caller's turn. The caller then works without giving way. */
  turn(): Promise<void> {
    return new Promise((go) => {
      this.#waiting.push(go);
      if (this.#isMoving) return;
      this.#isMoving = true;
      setImmediate(() => this.#move());
    });
  }

  #move(): void {
    const go = this.#waiting.shift();
    this.#emptyTurns = go ? 0 : this.#emptyTurns + 1;
    go?.();
    if (this.#emptyTurns === TURNS_BEFORE_EMPTY) {
      this.#isMoving = false;
      this.#emptyTurns = 0;
      this.#onEmpty();
      return;
    }
    setImmediate(() => this.#move());
  }
}

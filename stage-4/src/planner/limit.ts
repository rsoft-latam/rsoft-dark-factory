/** Asked many times while a full plan is made. Throws `GivenUp` once the time has expired. */
export type Pulse = () => void;

/** For plans without a time limit. */
export const noLimit: Pulse = () => {};

class GivenUp extends Error {}

export const pulseOf = (expired: () => boolean): Pulse => () => {
  if (expired()) throw new GivenUp();
};

/** What the work returns, or null when a pulse made it give up. */
export function unlessGivenUp<Result>(work: () => Result): Result | null {
  try {
    return work();
  } catch (error) {
    if (error instanceof GivenUp) return null;
    throw error;
  }
}

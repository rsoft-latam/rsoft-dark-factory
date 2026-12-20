import type { Shelf } from './catalog.ts';
import type { PlanAdvisory, PlanInput } from './types.ts';

/** How far behind the newest release versions are told apart when learning what gets hit. */
const DEPTHS = 24;
/** Before any exploitation has been seen: two imagined ones, two weeks after publication. */
const PRIOR_DELAY = 14;
const PRIOR_COUNT = 2;
/** The fitting rounds for the delay; it settles in a handful. */
const ROUNDS = 8;

/** What the history told so far says about the days to come. Nothing here is assumed about
 * the feed: rates and shares are counted from the advisories published up to the plan's day. */
export interface Forecast {
  /** The expected factor of spec §11 for exploitation, `ahead` days after the plan's day. */
  exploitation(advisory: PlanAdvisory, ahead: number): number;
  /** Expected severity x exploitation factor that new advisories add each day to the release
   * at each depth behind the newest one of the package, for criticality 1. Releases deeper
   * than the last entry are as that one. */
  growth(name: string): Float64Array;
}

/** Mean days from publication to exploitation, for an advisory that is ever exploited. The
 * delay is taken as exponential and fitted by expectation maximisation, so that advisories
 * that have not been flagged yet count for what their silence tells. */
function fitDelay(day: number, advisories: Iterable<PlanAdvisory>): number {
  let count = PRIOR_COUNT;
  let total = PRIOR_COUNT * PRIOR_DELAY;
  const silent: { age: number; chance: number }[] = [];
  for (const advisory of advisories) {
    if (advisory.exploited_day !== null) {
      count += 1;
      total += Math.max(1, advisory.exploited_day - advisory.published_day);
    } else if (advisory.likelihood > 0) {
      const age = Math.max(0, day - advisory.published_day);
      silent.push({ age, chance: advisory.likelihood / 1000 });
    }
  }
  let delay = total / count;
  for (let round = 0; round < ROUNDS; round += 1) {
    let expected = count;
    let sum = total;
    for (const { age, chance } of silent) {
      const later = stillToCome(chance, age, delay);
      expected += later;
      sum += later * (age + delay);
    }
    delay = sum / expected;
  }
  return delay;
}

/** The chance that an advisory silent for `age` days is exploited later. */
function stillToCome(chance: number, age: number, delay: number): number {
  const waiting = Math.exp(-age / delay);
  const silent = 1 - chance * (1 - waiting);
  return silent <= 0 ? 0 : (chance * waiting) / silent;
}

/** For each depth behind the newest release, the share of advisories that covered it when they
 * were published. Older releases are never taken for safer than newer ones. */
function shares(shelves: ReadonlyMap<string, Shelf>): Float64Array {
  const seen = new Float64Array(DEPTHS);
  const hit = new Float64Array(DEPTHS);
  for (const { releases, hazards } of shelves.values()) {
    for (const { advisory, covers } of hazards) {
      let depth = 0;
      for (let at = releases.length - 1; at >= 0 && depth < DEPTHS; at -= 1) {
        if (releases[at]!.day > advisory.published_day) continue;
        seen[depth]! += 1;
        hit[depth]! += covers[at]!;
        depth += 1;
      }
    }
  }
  const share = new Float64Array(DEPTHS);
  let least = 0;
  for (let depth = 0; depth < DEPTHS; depth += 1) {
    const prior = Math.min(0.6, 0.1 + depth * 0.1);
    least = Math.max(least, (hit[depth]! + 2 * prior) / (seen[depth]! + 2));
    share[depth] = least;
  }
  return share;
}

export function forecast(input: PlanInput, shelves: ReadonlyMap<string, Shelf>): Forecast {
  const { day, advisories } = input;
  const delay = fitDelay(day, advisories.values());
  const share = shares(shelves);
  const counts = new Map<string, number>();
  let burden = 0;
  for (const { package: name, severity, likelihood } of advisories.values()) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
    burden += severity * (1 + (9 * likelihood) / 1000);
  }
  const total = advisories.size;
  // One advisory's worth of the fleet-wide rate steadies the count of each package.
  const days = day + 1;
  const rate = total / days / Math.max(1, shelves.size);
  return {
    exploitation(advisory, ahead) {
      if (advisory.exploited_day !== null && advisory.exploited_day <= day) return 10;
      const age = Math.max(0, day - advisory.published_day);
      const later = stillToCome(advisory.likelihood / 1000, age, delay);
      return 1 + 9 * later * (1 - Math.exp(-ahead / delay));
    },
    growth(name) {
      if (total === 0) return new Float64Array(DEPTHS);
      const arrivals = ((counts.get(name) ?? 0) + 1) / (days + 1 / rate);
      return share.map((part) => arrivals * (burden / total) * part);
    },
  };
}

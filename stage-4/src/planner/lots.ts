import type { PackageKey } from '../versions/index.ts';
import { isOpen } from './catalog.ts';
import { Site } from './site.ts';
import type { Choices, Move } from './site.ts';
import type { Catalogue, Shelf } from './catalog.ts';
import { forecast } from './forecast.ts';
import type { Forecast } from './forecast.ts';
import { noLimit } from './limit.ts';
import type { Pulse } from './limit.ts';
import { outcomesOf } from './outcomes.ts';
import type { Outcomes } from './outcomes.ts';
import type { PlanDeployment, PlanInput } from './types.ts';

/** What a day ahead counts for, against the day before it. */
const FADE = 0.97;
/** How much of the forecast of new advisories is trusted. */
const TRUST = 0.5;
/** The same for what they will do to a release after a package has moved to it, where a slot is
 * shared: such a package soon moves again. */
const TRUST_AFTER_SHARED = 0.25;
/** Days a fix that an advisory names is expected to take until it is released. */
const DAYS_TO_RELEASE = 3;
/** The factor of spec §11 for an overdue exposure, less the 1 that counts anyway. */
const OVERDUE = 4;

/** Days from opening to the fix-by day (spec §9). */
const daysToFix = (severity: number): number =>
  (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);

/** How far ahead to look. */
export interface Outlook {
  /** The days ahead on which a slot may be used. */
  days: number;
  /** The days over which its saving is counted: for a package in `plain`, and for one whose
   * upgrades share a slot. */
  horizon: number;
  sharedHorizon: number;
  /** Counts every deployment as open on every day. */
  ignoreWindows?: boolean;
}

/** Upgrades that go together on a deployment: one package moved to one release, and whatever
 * that makes necessary. The same set on other deployments shares the slots, except in `plain`. */
export interface Lot {
  moves: readonly Move[];
  members: readonly PlanDeployment[];
  /** What making the moves on a day ahead saves until the horizon, by member and then by day.
   * Zero on days on which a plan may not upgrade it. */
  worth: Float64Array;
}

/** The lots, and what any further moves would save. */
export interface Offer {
  lots: Lot[];
  /** What the moves save on the deployment until the horizon. */
  saving(deployment: PlanDeployment, moves: readonly Move[]): number;
  /** The releases of a package that are worth moving to, the best first. */
  choicesFor(deployment: PlanDeployment): Choices;
}

/** How many releases of a package are considered, and how many upgrades in a set. */
const CHOICES = 6;
const MOST_MOVES = 5;
/** The steps the search for sets may take together. */
const STEPS = 20_000;

/** Running totals over the days up to a horizon, each day faded: entry `n` is the sum of the
 * first `n` days. */
interface Totals {
  horizon: number;
  ones: Float64Array;
  /** Of the day's own number. */
  ramp: Float64Array;
  /** Of each advisory's severity x exploitation, one advisory after the other. */
  load: Float64Array;
}

function totals(input: PlanInput, future: Forecast, horizon: number): Totals {
  const span = horizon + 1;
  const ones = new Float64Array(span);
  const ramp = new Float64Array(span);
  const load = new Float64Array(input.advisories.size * span);
  const fades = Array.from({ length: horizon }, (_, ahead) => FADE ** ahead);
  fades.forEach((fade, ahead) => {
    ones[ahead + 1] = ones[ahead]! + fade;
    ramp[ahead + 1] = ramp[ahead]! + fade * ahead;
  });
  let base = 0;
  for (const advisory of input.advisories.values()) {
    for (let ahead = 0; ahead < horizon; ahead += 1) {
      load[base + ahead + 1] = load[base + ahead]!
        + fades[ahead]! * advisory.severity * future.exploitation(advisory, ahead);
    }
    base += span;
  }
  return { horizon, ones, ramp, load };
}

/** A deployment behind a package's newest release. */
interface Runner {
  deployment: PlanDeployment;
  running: number;
  /** By advisory: in how many days its exposure is overdue, or would be if it opened today. */
  late: Int32Array;
  /** By advisory: the days for which its risk is still accepted; null when none is. */
  accepted: Int32Array | null;
  /** What the deployment's exposures of this package count: its criticality, times the chance
   * that the package is still as reported. */
  stake: number;
  /** 1 for each day ahead on which a plan may upgrade it. */
  open: Uint8Array;
  /** What every release would cost until the horizon. */
  cost: Float64Array;
}

/** Every lot that would save something. */
export function lots(
  input: PlanInput, catalogue: Catalogue, outlook: Outlook, pulse = noLimit,
): Offer {
  const { shelves } = catalogue;
  const future = forecast(input, shelves);
  const outcomes = outcomesOf(input, catalogue, pulse);
  const single = totals(input, future, outlook.horizon);
  const shared = totals(input, future, outlook.sharedHorizon);
  const growths = new Map<PackageKey, Float64Array>();
  const runners = behind(input, catalogue, outlook, outcomes, pulse);
  const byDeployment = new Map<PlanDeployment, Map<Shelf, Runner>>();
  const best = new Map<Shelf, readonly number[]>();
  for (const [name, all] of runners) {
    pulse();
    const shelf = shelves.get(name)!;
    const growth = future.growth(name);
    growths.set(name, growth);
    for (const runner of all) {
      runner.cost = costs(shelf, runner, shelf.shared ? shared : single, growth);
      let mine = byDeployment.get(runner.deployment);
      if (!mine) byDeployment.set(runner.deployment, mine = new Map());
      mine.set(shelf, runner);
    }
    if (shelf.shared) best.set(shelf, ranked(shelf, all));
  }

  const choicesFor = (deployment: PlanDeployment): Choices => {
    const mine = byDeployment.get(deployment);
    const known = new Map<Shelf, readonly number[]>();
    return (shelf, running) => {
      let choices = known.get(shelf);
      if (choices) return choices;
      const runner = mine?.get(shelf);
      choices = !runner ? [] : (best.get(shelf) ?? ranked(shelf, [runner])).filter((at) => at > running);
      if (choices.length > CHOICES) choices = choices.slice(0, CHOICES);
      known.set(shelf, choices);
      return choices;
    };
  };
  const saving = (deployment: PlanDeployment, moves: readonly Move[]): number => {
    const mine = byDeployment.get(deployment);
    let sum = 0;
    for (const { shelf, to } of moves) {
      const runner = mine?.get(shelf);
      if (runner) sum += runner.cost[runner.running]! - runner.cost[to]!;
    }
    return sum * outcomes.isThere(deployment.team_id, 0);
  };

  const effort = { left: STEPS, pulse };
  const found = new Map<string, { moves: readonly Move[]; members: PlanDeployment[] }>();
  const propose = (deployment: PlanDeployment, moves: readonly Move[]): void => {
    const sorted = [...moves].sort((a, b) => (a.shelf.name < b.shelf.name ? -1 : 1));
    const sharing = sorted[0]!.shelf.shared ? '' : deployment.deployment_id;
    const key = sorted.reduce((text, { shelf, to }) => `${text} ${shelf.name} ${to}`, sharing);
    const known = found.get(key);
    if (!known) found.set(key, { moves: sorted, members: [deployment] });
    else if (known.members.at(-1) !== deployment) known.members.push(deployment);
  };
  for (const [deployment, mine] of byDeployment) {
    pulse();
    const site = new Site(deployment, catalogue);
    const choices = choicesFor(deployment);
    for (const shelf of mine.keys()) {
      const index = site.indexOf(shelf.name);
      // The best release that it can move to with what that makes necessary, and the best that
      // it can move to alone.
      for (const most of [MOST_MOVES, 1]) {
        let moves: Move[] | null = null;
        for (const to of choices(shelf, site.running[index]!)) {
          moves = site.complete(index, to, most, choices, effort, () => true);
          if (moves && saving(deployment, moves) > 0) break;
          moves = null;
        }
        if (!moves) break;
        propose(deployment, moves);
        if (moves.length === 1) break;
      }
    }
  }

  const all: Lot[] = [];
  for (const { moves, members } of found.values()) {
    const worth = new Float64Array(members.length * outlook.days);
    members.forEach((deployment, m) => {
      pulse();
      const mine = byDeployment.get(deployment)!;
      const row = worth.subarray(m * outlook.days, (m + 1) * outlook.days);
      for (const { shelf, to } of moves) {
        save(shelf, mine.get(shelf)!, to, shelf.shared ? shared : single, growths.get(shelf.name)!, row);
      }
      for (let day = 0; day < row.length; day += 1) {
        row[day] = Math.max(0, row[day]!) * outcomes.isThere(deployment.team_id, day);
      }
    });
    all.push({ moves, members, worth });
  }
  return { lots: all, saving, choicesFor };
}

/** By package, the deployments that could move to a newer release in the days ahead. */
function behind(
  input: PlanInput, catalogue: Catalogue, outlook: Outlook, outcomes: Outcomes,
  pulse: Pulse,
): Map<PackageKey, Runner[]> {
  const order = new Map<string, number>();
  const fresh = new Int32Array(input.advisories.size);
  for (const { advisory_id, severity } of input.advisories.values()) {
    fresh[order.size] = daysToFix(severity) + 1;
    order.set(advisory_id, order.size);
  }
  const late = new Map<string, Int32Array>();
  const accepted = new Map<string, Int32Array>();
  for (const { deployment_id, advisory_id, fix_by, accepted_until } of input.exposures) {
    let mine = late.get(deployment_id);
    if (!mine) {
      pulse();
      late.set(deployment_id, mine = fresh.slice());
    }
    const at = order.get(advisory_id)!;
    mine[at] = Math.max(0, fix_by + 1 - input.day);
    if (accepted_until === null || accepted_until < input.day) continue;
    let until = accepted.get(deployment_id);
    if (!until) accepted.set(deployment_id, until = new Int32Array(order.size));
    until[at] = accepted_until + 1 - input.day;
  }
  const none = new Float64Array(0);
  const runners = new Map<PackageKey, Runner[]>();
  for (const deployment of input.deployments.values()) {
    pulse();
    const open = new Uint8Array(outlook.days);
    for (let ahead = 0; ahead < open.length; ahead += 1) {
      if (outlook.ignoreWindows || isOpen(deployment, input.day + ahead)) open[ahead] = 1;
    }
    if (!open.includes(1)) continue;
    const profile = catalogue.profileOf(deployment.packages);
    profile.shelves.forEach((shelf, i) => {
      const running = profile.running[i]!;
      if (running === shelf.releases.length - 1) return;
      const runner = {
        deployment, running, open, cost: none,
        late: late.get(deployment.deployment_id) ?? fresh,
        accepted: accepted.get(deployment.deployment_id) ?? null,
        stake: deployment.criticality * outcomes.isCurrent(deployment, shelf.name),
      };
      const known = runners.get(shelf.name);
      if (known) known.push(runner);
      else runners.set(shelf.name, [runner]);
    });
  }
  return runners;
}

/** The trusted growth of risk for the release at `at`. */
const growthAt = (shelf: Shelf, growth: Float64Array, at: number): number =>
  growth[Math.min(growth.length - 1, shelf.releases.length - 1 - at)]!;

/** What running each release would cost the deployment until the horizon. */
function costs(shelf: Shelf, runner: Runner, until: Totals, growth: Float64Array): Float64Array {
  const { horizon, load, ramp } = until;
  const count = shelf.releases.length;
  const cost = new Float64Array(count + 1);
  for (const { index, runs } of shelf.hazards) {
    if (runs.length === 0 || runs.at(-1)! <= runner.running) continue;
    const base = index * (horizon + 1);
    const whole = load[base + horizon]!;
    const from = Math.min(horizon, runner.accepted?.[index] ?? 0);
    const due = Math.min(horizon, Math.max(from, runner.late[index]!));
    const weight = whole - load[base + from]! + OVERDUE * (whole - load[base + due]!);
    for (let i = 0; i < runs.length; i += 2) {
      cost[runs[i]!]! += weight;
      cost[runs[i + 1]!]! -= weight;
    }
  }
  let sum = 0;
  for (let at = 0; at < count; at += 1) {
    sum += cost[at]!;
    cost[at] = runner.stake * (sum + TRUST * growthAt(shelf, growth, at) * ramp[horizon]!);
  }
  return cost;
}

/** The releases that save the party something, the one that saves most together first and the
 * newest of equals first; then, for where a set needs them, those that save nothing. */
function ranked(shelf: Shelf, party: readonly Runner[]): number[] {
  const count = shelf.releases.length;
  const saving = new Float64Array(count);
  for (const { running, cost } of party) {
    for (let at = running + 1; at < count; at += 1) {
      if (cost[at]! < cost[running]!) saving[at]! += cost[running]! - cost[at]!;
    }
  }
  const oldest = Math.min(...party.map(({ running }) => running));
  return Array.from({ length: count - 1 - oldest }, (_, i) => count - 1 - i)
    .filter((at) => !shelf.releases[at]!.yanked)
    .sort((a, b) => saving[b]! - saving[a]! || b - a);
}

/** Adds what moving the deployment to `target` saves, by the day on which it moves. */
function save(
  shelf: Shelf, runner: Runner, target: number, until: Totals, growth: Float64Array,
  worth: Float64Array,
): void {
  const { horizon, ones, ramp, load } = until;
  const { running, late, accepted, open, stake } = runner;
  const growthNow = TRUST * growthAt(shelf, growth, running);
  const growthThen = (shelf.shared ? TRUST_AFTER_SHARED : TRUST) * growthAt(shelf, growth, target);
  for (let day = 0; day < worth.length; day += 1) {
    if (open[day] === 0) continue;
    const after = ramp[horizon]! - ramp[day]!;
    worth[day]! += stake
      * (growthNow * after - growthThen * (after - day * (ones[horizon]! - ones[day]!)));
  }
  for (const { index, covers, awaited } of shelf.hazards) {
    const now = covers[running]!;
    const then = covers[target]!;
    if (now === then && (now === 0 || !awaited)) continue;
    const base = index * (horizon + 1);
    const whole = load[base + horizon]!;
    const from = Math.min(horizon, accepted?.[index] ?? 0);
    const due = Math.min(horizon, Math.max(from, late[index]!));
    for (let day = 0; day < worth.length; day += 1) {
      if (open[day] === 0) continue;
      const left = awaited && then === 1 ? Math.exp(-day / DAYS_TO_RELEASE) : then;
      worth[day]! += stake * (now - left) * (whole - load[base + Math.max(day, from)]!
        + OVERDUE * (whole - load[base + Math.max(day, due)]!));
    }
  }
}

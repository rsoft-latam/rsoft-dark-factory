import { catalogue, hazardsOf, isOpen } from './catalog.ts';
import type { Hazard } from './catalog.ts';
import { Draft } from './draft.ts';
import { Effort, allNewer } from './site.ts';
import type { Choices, Move, Site } from './site.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

/** The steps its searches may take together. */
const STEPS = 30_000;

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Entry {
  exposure: PlanExposure; weight: number; site: Site; index: number; hazard: Hazard;
  /** How many upgrades its deployment had when no single one was found for it, or -1. */
  triedAt: number;
  /** No set of upgrades closes it. That stays so: what is upgraded later only narrows the choice. */
  isHopeless: boolean;
}

/** The starting policy of stage 3, to the letter. */
export function startingPlan(input: PlanInput): Upgrade[] {
  const { day, slots } = input;
  const known = catalogue(input);
  const hazards = hazardsOf(known.shelves);
  const draft = new Draft(slots, known);
  const listed: Entry[] = [];
  for (const exposure of input.exposures) {
    const deployment = input.deployments.get(exposure.deployment_id)!;
    if (!isOpen(deployment, day)) continue;
    const hazard = hazards.get(exposure.advisory_id)!;
    const site = draft.site(deployment);
    const index = site.indexOf(exposure.package);
    if (!allNewer(site.shelves[index]!, site.running[index]!).some((at) => hazard.covers[at] === 0)) continue;
    const { severity, exploited_day } = hazard.advisory;
    const exploited = exploited_day !== null && exploited_day <= day;
    const weight = deployment.criticality * severity
      * (exploited ? 10 : 1) * (day > exposure.fix_by ? 5 : 1);
    listed.push({ exposure, weight, site, index, hazard, triedAt: -1, isHopeless: false });
  }
  listed.sort((a, b) => b.weight - a.weight
    || byCodeUnit(a.exposure.deployment_id, b.exposure.deployment_id)
    || byCodeUnit(a.exposure.advisory_id, b.exposure.advisory_id));

  const effort = new Effort(STEPS);
  for (;;) {
    while (walk(draft, listed)) { /* Again, as long as a walk adds an upgrade. */ }
    const set = firstSet(draft, listed, effort);
    if (!set) {
      effort.report(day);
      return draft.upgrades;
    }
    draft.add(set.site, set.moves);
  }
}

/** Adds single upgrades, each the oldest release that closes the exposure. */
function walk(draft: Draft, listed: readonly Entry[]): boolean {
  let added = false;
  for (const entry of listed) {
    const { site, index } = entry;
    if (site.moved[index] !== -1 || entry.triedAt === site.count) continue;
    if (draft.left <= 0 && !draft.moving.has(site.shelves[index]!)) continue;
    entry.triedAt = site.count;
    const move = single(draft, entry);
    if (!move) continue;
    draft.add(site, [move]);
    added = true;
  }
  return added;
}

function single(draft: Draft, { site, index, hazard }: Entry): Move | null {
  const shelf = site.shelves[index]!;
  for (const to of site.singles(index)) {
    const move = { shelf, to };
    if (hazard.covers[to] === 0 && draft.affords([move])) return move;
  }
  return null;
}

/** The first exposure that a set of upgrades closes, with the fewest upgrades that do. */
function firstSet(
  draft: Draft, listed: readonly Entry[], effort: Effort,
): { site: Site; moves: Move[] } | null {
  for (const entry of listed) {
    const { site, index } = entry;
    if (site.moved[index] !== -1 || entry.isHopeless) continue;
    if (draft.left <= 0 && !draft.moving.has(site.shelves[index]!)) continue;
    const targets = site.reachable(index, effort).filter((to) => entry.hazard.covers[to] === 0);
    // Whether there is any set at all is the shorter question, and mostly the answer is no.
    const some = (most: number): Move[] | null => {
      for (const to of targets) {
        const moves = site.complete(index, to, most, oldestFirst, effort, draft.affords);
        if (moves) return moves;
      }
      return null;
    };
    const any = some(site.shelves.length);
    if (any) {
      for (let most = 2; most < any.length; most += 1) {
        const fewer = some(most);
        if (fewer) return { site, moves: fewer };
      }
      return { site, moves: any };
    }
    if (effort.isSpent) return null;
    entry.isHopeless = true;
  }
  return null;
}

const oldestFirst: Choices = (shelf, running) => allNewer(shelf, running).toReversed();

import { catalogue, hazardsOf, isOpen } from './catalog.ts';
import type { Hazard } from './catalog.ts';
import { Draft, STEPS } from './draft.ts';
import { Effort, allNewer } from './site.ts';
import type { Choices, Move, Site } from './site.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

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
  const shelves = catalogue(input);
  const hazards = hazardsOf(shelves);
  const draft = new Draft(slots, shelves);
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
    while (walk(draft, listed, effort)) { /* Again, as long as a walk adds an upgrade. */ }
    const set = firstSet(draft, listed, effort);
    if (!set) return draft.upgrades;
    draft.add(set.site, set.moves);
  }
}

/** Adds single upgrades, each the oldest release that closes the exposure. */
function walk(draft: Draft, listed: readonly Entry[], effort: Effort): boolean {
  let added = false;
  for (const entry of listed) {
    const { site, index } = entry;
    if (site.moved[index] !== -1 || entry.triedAt === site.count) continue;
    entry.triedAt = site.count;
    const moves = closing(draft, entry, 1, effort);
    if (!moves) continue;
    draft.add(site, moves);
    added = true;
  }
  return added;
}

/** The first exposure that a set of upgrades closes, with the fewest upgrades that do. */
function firstSet(
  draft: Draft, listed: readonly Entry[], effort: Effort,
): { site: Site; moves: Move[] } | null {
  for (const entry of listed) {
    const { site, index } = entry;
    if (site.moved[index] !== -1 || entry.isHopeless) continue;
    for (let most = 2; most <= site.shelves.length; most += 1) {
      const moves = closing(draft, entry, most, effort);
      if (moves) return { site, moves };
    }
    entry.isHopeless = true;
  }
  return null;
}

function closing(draft: Draft, { site, index, hazard }: Entry, most: number, effort: Effort): Move[] | null {
  const newer = allNewer(site.shelves[index]!, site.running[index]!);
  for (let i = newer.length - 1; i >= 0; i -= 1) {
    if (hazard.covers[newer[i]!] === 1) continue;
    const moves = site.complete(index, newer[i]!, most, oldestFirst, effort, draft.affords);
    if (moves) return moves;
  }
  return null;
}

const oldestFirst: Choices = (shelf, running) => allNewer(shelf, running).toReversed();

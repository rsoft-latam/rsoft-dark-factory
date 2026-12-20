import { catalogue, firstFree, hazardsOf, isOpen } from './catalog.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The starting policy of stage 2, to the letter: spec §14 with slots that upgrades share. */
export function startingPlan(input: PlanInput): Upgrade[] {
  const { day, slots } = input;
  const shelves = catalogue(input);
  const hazards = hazardsOf(shelves);
  /** The oldest release that closes an advisory's exposures, by what is run; many run the same. */
  const oldest = Array.from({ length: input.advisories.size }, () => new Map<number, number>());
  const listed: { exposure: PlanExposure; weight: number; first: number }[] = [];
  for (const exposure of input.exposures) {
    const deployment = input.deployments.get(exposure.deployment_id)!;
    if (!isOpen(deployment, day)) continue;
    const hazard = hazards.get(exposure.advisory_id)!;
    const shelf = shelves.get(exposure.package)!;
    const running = shelf.position.get(exposure.version)!;
    let first = oldest[hazard.index]!.get(running);
    if (first === undefined) {
      first = firstFree(shelf, hazard, running);
      oldest[hazard.index]!.set(running, first);
    }
    if (first < 0) continue;
    const { severity, exploited_day } = hazard.advisory;
    const exploited = exploited_day !== null && exploited_day <= day;
    const weight = deployment.criticality * severity
      * (exploited ? 10 : 1) * (day > exposure.fix_by ? 5 : 1);
    listed.push({ exposure, weight, first });
  }
  listed.sort((a, b) => b.weight - a.weight
    || byCodeUnit(a.exposure.deployment_id, b.exposure.deployment_id)
    || byCodeUnit(a.exposure.advisory_id, b.exposure.advisory_id));

  const upgrades: Upgrade[] = [];
  const done = new Set<string>();
  /** The versions the plan already moves a package to, for packages that share slots. */
  const moving = new Map<string, Set<number>>();
  let taken = 0;
  for (const { exposure, first } of listed) {
    const { deployment_id, advisory_id, package: name, version } = exposure;
    const shelf = shelves.get(name)!;
    const under = moving.get(name);
    if (taken >= slots && !under) continue;
    const pair = `${deployment_id} ${name}`;
    if (done.has(pair)) continue;
    let target = first;
    if (taken >= slots) {
      const running = shelf.position.get(version)!;
      target = firstFree(shelf, hazards.get(advisory_id)!, running, (at) => under!.has(at));
      if (target < 0) continue;
    }
    if (!under?.has(target)) {
      taken += 1;
      if (under) under.add(target);
      else if (shelf.shared) moving.set(name, new Set([target]));
    }
    done.add(pair);
    upgrades.push({ deployment_id, package: name, version: shelf.releases[target]!.version });
  }
  return upgrades;
}

import { catalogue, firstFree, hazardsOf } from './catalog.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The policy of spec §14, to the letter. */
export function startingPlan(input: PlanInput): Upgrade[] {
  const { day, slots } = input;
  const shelves = catalogue(input);
  const hazards = hazardsOf(shelves);
  const listed: { exposure: PlanExposure; weight: number; target: string }[] = [];
  for (const exposure of input.exposures) {
    const deployment = input.deployments.get(exposure.deployment_id);
    const hazard = hazards.get(exposure.advisory_id);
    const shelf = shelves.get(exposure.package);
    const running = shelf?.position.get(exposure.version);
    if (!deployment || !hazard || !shelf || running === undefined) continue;
    if (!deployment.windows.includes(day % 7)) continue;
    const free = firstFree(hazard, running);
    if (free < 0) continue;
    const { severity, exploited_day } = hazard.advisory;
    const exploited = exploited_day !== null && exploited_day <= day;
    const weight = deployment.criticality * severity
      * (exploited ? 10 : 1) * (day > exposure.fix_by ? 5 : 1);
    listed.push({ exposure, weight, target: shelf.releases[free]!.version });
  }
  listed.sort((a, b) => b.weight - a.weight
    || byCodeUnit(a.exposure.deployment_id, b.exposure.deployment_id)
    || byCodeUnit(a.exposure.advisory_id, b.exposure.advisory_id));
  const upgrades: Upgrade[] = [];
  const taken = new Set<string>();
  for (const { exposure, target } of listed) {
    if (upgrades.length >= slots) break;
    const pair = `${exposure.deployment_id} ${exposure.package}`;
    if (taken.has(pair)) continue;
    taken.add(pair);
    upgrades.push({
      deployment_id: exposure.deployment_id, package: exposure.package, version: target,
    });
  }
  return upgrades;
}

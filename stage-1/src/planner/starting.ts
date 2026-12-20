import { compareVersions, inRanges } from '../version.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The policy of spec §14, to the letter. */
export function startingPlan(input: PlanInput): Upgrade[] {
  const { day, slots } = input;
  const listed: { exposure: PlanExposure; weight: number; target: string }[] = [];
  const targets = new Map<string, string | null>();
  for (const exposure of input.exposures) {
    const deployment = input.deployments.get(exposure.deployment_id);
    const advisory = input.advisories.get(exposure.advisory_id);
    if (!deployment || !advisory || !deployment.windows.includes(day % 7)) continue;
    const key = `${exposure.version} ${exposure.advisory_id}`;
    let target = targets.get(key);
    if (target === undefined) {
      const released = input.releases.get(exposure.package) ?? [];
      target = released.find((release) => compareVersions(release.version, exposure.version) > 0
        && !inRanges(release.version, advisory.ranges))?.version ?? null;
      targets.set(key, target);
    }
    if (target === null) continue;
    const exploited = advisory.exploited_day !== null && advisory.exploited_day <= day;
    const weight = deployment.criticality * advisory.severity
      * (exploited ? 10 : 1) * (day > exposure.fix_by ? 5 : 1);
    listed.push({ exposure, weight, target });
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

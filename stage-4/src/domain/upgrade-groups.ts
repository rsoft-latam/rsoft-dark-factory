/**
 * Upgrades of one package to one version, taken together. One slot can move hundreds of
 * deployments, so a plan may hold thousands of upgrades but only some groups.
 */
import { ecosystemOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Upgrade, UpgradeGroup } from "./model.ts";

/** Puts the upgrades of one package and version next to each other, in one group. */
export function groupUpgrades(upgrades: readonly Upgrade[]): UpgradeGroup[] {
  const byPackage = new Map<PackageKey, Map<string, string[]>>();
  const groups: UpgradeGroup[] = [];
  for (const { deployment_id, package: key, version } of upgrades) {
    let byVersion = byPackage.get(key);
    if (!byVersion) byPackage.set(key, (byVersion = new Map()));
    let deployment_ids = byVersion.get(version);
    if (!deployment_ids) {
      deployment_ids = [];
      byVersion.set(version, deployment_ids);
      groups.push({ package: key, version, deployment_ids });
    }
    deployment_ids.push(deployment_id);
  }
  return groups;
}

export function ungroupUpgrades(groups: readonly UpgradeGroup[]): Upgrade[] {
  return groups.flatMap(({ package: key, version, deployment_ids }) =>
    deployment_ids.map((deployment_id) => ({ deployment_id, package: key, version })),
  );
}

/** How many slots the groups take: one each, except in `plain`, where each upgrade takes one. */
export function slotsTaken(groups: readonly UpgradeGroup[]): number {
  return groups.reduce((sum, group) => sum + slotsOf(group), 0);
}

function slotsOf({ package: key, deployment_ids }: UpgradeGroup): number {
  return ecosystemOf(key) === "plain" ? deployment_ids.length : 1;
}

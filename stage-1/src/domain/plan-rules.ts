/** Rules 3 and 4 of section 1: what any plan must respect, whoever makes it. */
import { compareVersions, inRanges } from "../version.ts";
import type { Fleet } from "./fleet.ts";
import type { Deployment, Upgrade } from "./model.ts";

/** The first rule the upgrades break on that day, or null when they are a proper plan. */
export function brokenRule(
  fleet: Fleet,
  day: number,
  slots: number,
  upgrades: readonly Upgrade[],
): string | null {
  if (upgrades.length > slots) return `${upgrades.length} upgrades for ${slots} slots`;
  const taken = new Set<string>();
  for (const upgrade of upgrades) {
    const why = notAllowed(fleet, day, upgrade);
    if (why) return why;
    const pair = pairOf(upgrade.deployment_id, upgrade.package);
    if (taken.has(pair)) return `two upgrades for ${pair}`;
    taken.add(pair);
  }
  return upgrades.length < slots ? missedUpgrade(fleet, day, taken) : null;
}

function notAllowed(fleet: Fleet, day: number, upgrade: Upgrade): string | null {
  const name = `${pairOf(upgrade.deployment_id, upgrade.package)} to ${upgrade.version}`;
  const deployment = fleet.deployments.get(upgrade.deployment_id);
  if (!deployment) return `${name}: unknown deployment`;
  if (!isOpenOn(deployment, day)) return `${name}: outside the deployment's windows`;
  const running = deployment.packages.get(upgrade.package);
  if (running === undefined) return `${name}: the deployment does not run it`;
  if (!fleet.catalog.find(upgrade.package, upgrade.version)) return `${name}: not released`;
  if (compareVersions(upgrade.version, running) <= 0) return `${name}: not newer than ${running}`;
  return null;
}

/** An upgrade that is not in the plan, is allowed and would close an open exposure. */
function missedUpgrade(fleet: Fleet, day: number, taken: ReadonlySet<string>): string | null {
  const newestOutside = new Map<string, string | null>();
  for (const deployment of fleet.deployments.values()) {
    if (!isOpenOn(deployment, day)) continue;
    for (const exposure of fleet.exposures.of(deployment.deployment_id)) {
      const pair = pairOf(exposure.deployment_id, exposure.package);
      if (taken.has(pair)) continue;
      let newest = newestOutside.get(exposure.advisory_id);
      if (newest === undefined) {
        newest = newestVersionOutside(fleet, exposure.advisory_id);
        newestOutside.set(exposure.advisory_id, newest);
      }
      if (newest !== null && compareVersions(newest, exposure.version) > 0) {
        return `slots left while ${pair} to ${newest} closes ${exposure.advisory_id}`;
      }
    }
  }
  return null;
}

/** An advisory can be closed from a version exactly when this version is newer than it. */
function newestVersionOutside(fleet: Fleet, advisoryId: string): string | null {
  const advisory = fleet.advisories.get(advisoryId)!;
  const released = fleet.catalog.ofPackage(advisory.package);
  return released.findLast((one) => !inRanges(one.version, advisory.ranges))?.version ?? null;
}

function isOpenOn(deployment: Deployment, day: number): boolean {
  return deployment.windows.includes(day % 7);
}

function pairOf(deploymentId: string, packageName: string): string {
  return `${deploymentId} ${packageName}`;
}

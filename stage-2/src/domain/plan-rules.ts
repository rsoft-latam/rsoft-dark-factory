/** Rules 3 and 4 of section 1: what any plan must respect, whoever makes it. */
import { compareVersions, ecosystemOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Fleet } from "./fleet.ts";
import type { Deployment, Upgrade } from "./model.ts";
import { slotsTaken } from "./slots.ts";

/** The first rule the upgrades break on that day, or null when they are a proper plan. */
export function brokenRule(
  fleet: Fleet,
  day: number,
  slots: number,
  upgrades: readonly Upgrade[],
): string | null {
  const used = slotsTaken(upgrades);
  if (used > slots) return `${used} slots used of ${slots}`;
  const taken = new Set<string>();
  for (const upgrade of upgrades) {
    const why = notAllowed(fleet, day, upgrade);
    if (why) return why;
    const pair = pairOf(upgrade.deployment_id, upgrade.package);
    if (taken.has(pair)) return `two upgrades for ${pair}`;
    taken.add(pair);
  }
  return used < slots ? missedUpgrade(fleet, day, taken) : null;
}

function notAllowed(fleet: Fleet, day: number, upgrade: Upgrade): string | null {
  const name = `${pairOf(upgrade.deployment_id, upgrade.package)} to ${upgrade.version}`;
  const deployment = fleet.deployments.get(upgrade.deployment_id);
  if (!deployment) return `${name}: unknown deployment`;
  if (!isOpenOn(deployment, day)) return `${name}: not a day for the deployment`;
  const running = deployment.packages.get(upgrade.package);
  if (running === undefined) return `${name}: the deployment does not run it`;
  const release = fleet.catalog.find(upgrade.package, upgrade.version);
  if (release?.version !== upgrade.version) return `${name}: not released so`;
  if (release.yanked) return `${name}: yanked`;
  if (!isNewer(upgrade.package, release.version, running)) return `${name}: not newer than ${running}`;
  return null;
}

/** An upgrade that is not in the plan, is allowed and would close an open exposure. */
function missedUpgrade(fleet: Fleet, day: number, taken: ReadonlySet<string>): string | null {
  const newestClosing = new Map<string, string | null>();
  for (const deployment of fleet.deployments.values()) {
    if (!isOpenOn(deployment, day)) continue;
    for (const exposure of fleet.exposures.of(deployment.deployment_id)) {
      const pair = pairOf(exposure.deployment_id, exposure.package);
      if (taken.has(pair)) continue;
      let newest = newestClosing.get(exposure.advisory_id);
      if (newest === undefined) {
        newest = newestClosingVersion(fleet, exposure.advisory_id);
        newestClosing.set(exposure.advisory_id, newest);
      }
      if (newest !== null && isNewer(exposure.package, newest, exposure.version)) {
        return `slots left while ${pair} to ${newest} closes ${exposure.advisory_id}`;
      }
    }
  }
  return null;
}

/** An exposure can be closed exactly when this version is newer than the one that runs. */
function newestClosingVersion(fleet: Fleet, advisoryId: string): string | null {
  const advisory = fleet.advisories.get(advisoryId)!;
  const released = fleet.catalog.ofPackage(advisory.package);
  const closing = released.findLast(
    (one) => !one.yanked && !fleet.advisories.covers(advisory, one.version),
  );
  return closing?.version ?? null;
}

function isOpenOn(deployment: Deployment, day: number): boolean {
  return deployment.windows.includes(day % 7) && !isFrozenOn(deployment, day);
}

function isFrozenOn(deployment: Deployment, day: number): boolean {
  return deployment.frozen.some(({ from, until }) => from <= day && day <= until);
}

function isNewer(key: PackageKey, a: string, b: string): boolean {
  return compareVersions(ecosystemOf(key), a, b) > 0;
}

function pairOf(deploymentId: string, packageName: PackageKey): string {
  return `${deploymentId} ${packageName}`;
}

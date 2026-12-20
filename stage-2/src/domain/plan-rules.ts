/** Rules 3 and 4 of section 1: what any plan must respect, whoever makes it. */
import { compareVersions, ecosystemOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Fleet } from "./fleet.ts";
import type { Advisory, Deployment, UpgradeGroup } from "./model.ts";
import { slotsTaken } from "./upgrade-groups.ts";

/** The deployments a plan upgrades, by package. */
type Taken = Map<PackageKey, Set<string>>;

/** The first rule the upgrades break on that day, or null when they are a proper plan. */
export function brokenRule(
  fleet: Fleet,
  day: number,
  slots: number,
  groups: readonly UpgradeGroup[],
): string | null {
  const used = slotsTaken(groups);
  if (used > slots) return `${used} slots used of ${slots}`;
  const open = new Map([...fleet.deployments].filter(([, one]) => isOpenOn(one, day)));
  const taken: Taken = new Map();
  for (const group of groups) {
    const why = groupNotAllowed(fleet, open, taken, group);
    if (why) return `${group.package} to ${group.version}: ${why}`;
  }
  return used < slots ? missedUpgrade(fleet, open.values(), taken) : null;
}

function isOpenOn({ windows, frozen }: Deployment, day: number): boolean {
  return windows.includes(day % 7) && !frozen.some(({ from, until }) => from <= day && day <= until);
}

/** What is wrong with the group, or null. Adds its deployments to those taken. */
function groupNotAllowed(
  fleet: Fleet,
  open: ReadonlyMap<string, Deployment>,
  taken: Taken,
  { package: key, version, deployment_ids }: UpgradeGroup,
): string | null {
  const release = fleet.catalog.find(key, version);
  if (release?.version !== version) return "not released so";
  if (release.yanked) return "yanked";
  let takenHere = taken.get(key);
  if (!takenHere) taken.set(key, (takenHere = new Set()));
  for (const id of deployment_ids) {
    const deployment = open.get(id);
    if (!deployment) return `${id} is unknown, or it is not a day for it`;
    const running = deployment.packages.get(key);
    if (running === undefined) return `${id} does not run it`;
    if (!isNewer(key, version, running)) return `not newer than ${running} on ${id}`;
    if (takenHere.has(id)) return `two upgrades for ${id}`;
    takenHere.add(id);
  }
  return null;
}

/** An upgrade that is not in the plan, is allowed and would close an open exposure. */
function missedUpgrade(
  fleet: Fleet,
  open: Iterable<Deployment>,
  taken: Taken,
): string | null {
  /** Whether something can be closed depends on the release alone, not on who runs it. */
  const closableFrom = new Map<object, string | null>();
  for (const deployment of open) {
    for (const { release } of deployment.running) {
      if (taken.get(release.package)?.has(deployment.deployment_id)) continue;
      let closable = closableFrom.get(release);
      if (closable === undefined) {
        closable = closableExposure(fleet, release.package, release.version);
        closableFrom.set(release, closable);
      }
      if (closable) return `slots left while ${deployment.deployment_id} can close ${closable}`;
    }
  }
  return null;
}

/** An advisory that holds for this version and that an allowed upgrade from it would close. */
function closableExposure(fleet: Fleet, key: PackageKey, running: string): string | null {
  for (const advisory of fleet.advisories.ofPackage(key)) {
    if (!fleet.advisories.covers(advisory, running)) continue;
    const newest = newestClosingVersion(fleet, advisory);
    if (newest !== null && isNewer(key, newest, running)) return advisory.advisory_id;
  }
  return null;
}

/** An exposure can be closed exactly when this version is newer than the one that runs. */
function newestClosingVersion(fleet: Fleet, advisory: Advisory): string | null {
  const closing = fleet.catalog
    .ofPackage(advisory.package)
    .findLast((one) => !one.yanked && !fleet.advisories.covers(advisory, one.version));
  return closing?.version ?? null;
}

function isNewer(key: PackageKey, a: string, b: string): boolean {
  return compareVersions(ecosystemOf(key), a, b) > 0;
}

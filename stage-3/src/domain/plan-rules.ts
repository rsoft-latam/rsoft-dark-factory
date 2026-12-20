/**
 * Rule 3 of section 1: what any plan must respect, whoever makes it. Rule 4 asks whether some
 * set of further upgrades would do good. That takes a search, which is the planner's work.
 */
import { compareVersions, ecosystemOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Fleet } from "./fleet.ts";
import type { Deployment, Release, UpgradeGroup } from "./model.ts";
import { requirementHolds } from "./requirements.ts";
import { slotsTaken } from "./upgrade-groups.ts";

/** The releases a plan moves each deployment to. */
type Moves = Map<Deployment, Map<PackageKey, Release>>;

/** What is wrong with the upgrades on that day, or null when rule 3 allows them all. */
export function brokenRule(
  fleet: Fleet,
  day: number,
  slots: number,
  groups: readonly UpgradeGroup[],
): string | null {
  return notADay(fleet, day, groups) ?? brokenOnAnyDay(fleet, slots, groups);
}

/** A deployment in the plan that has no window on that day or is frozen, or null. */
export function notADay(
  fleet: Fleet,
  day: number,
  groups: readonly UpgradeGroup[],
): string | null {
  const open = new Set<string>();
  for (const deployment of fleet.deployments.values()) {
    if (isOpenOn(deployment, day)) open.add(deployment.deployment_id);
  }
  for (const { deployment_ids } of groups) {
    const closed = deployment_ids.find((id) => !open.has(id));
    if (closed !== undefined) return `it is not a day for ${closed}`;
  }
  return null;
}

/** What is wrong with the upgrades whatever the day is, or null. */
export function brokenOnAnyDay(
  fleet: Fleet,
  slots: number,
  groups: readonly UpgradeGroup[],
): string | null {
  const used = slotsTaken(groups);
  if (used > slots) return `${used} slots used of ${slots}`;
  const moves: Moves = new Map();
  for (const group of groups) {
    const why = groupNotAllowed(fleet, moves, group);
    if (why) return `${group.package} to ${group.version}: ${why}`;
  }
  return fleet.catalog.hasRequirements ? brokenRequirement(moves) : null;
}

function isOpenOn({ windows, frozen }: Deployment, day: number): boolean {
  return windows.includes(day % 7) && !frozen.some(({ from, until }) => from <= day && day <= until);
}

/** What is wrong with the group on its own, or null. Adds its upgrades to the moves. */
function groupNotAllowed(
  fleet: Fleet,
  moves: Moves,
  { package: key, version, deployment_ids }: UpgradeGroup,
): string | null {
  const release = fleet.catalog.find(key, version);
  if (release?.version !== version) return "not released so";
  if (release.yanked) return "yanked";
  for (const id of deployment_ids) {
    const deployment = fleet.deployments.get(id);
    if (!deployment) return `${id} is unknown`;
    let moved = moves.get(deployment);
    if (!moved) moves.set(deployment, (moved = new Map()));
    const running = deployment.packages.get(key);
    if (running === undefined) return `${id} does not run it`;
    if (compareVersions(ecosystemOf(key), version, running) <= 0) {
      return `not newer than ${running} on ${id}`;
    }
    if (moved.has(key)) return `two upgrades for ${id}`;
    moved.set(key, release);
  }
  return null;
}

/** A requirement of or on an upgraded package that would not hold after all the upgrades. */
function brokenRequirement(moves: Moves): string | null {
  for (const [deployment, moved] of moves) {
    for (const { release: before } of deployment.running) {
      const after = moved.get(before.package) ?? before;
      for (const requirement of after.requires) {
        if (after === before && !moved.has(requirement.package)) continue;
        const version =
          moved.get(requirement.package)?.version ?? deployment.packages.get(requirement.package);
        if (requirementHolds(requirement, version)) continue;
        const { deployment_id } = deployment;
        return `${after.package} ${after.version} on ${deployment_id} requires another ${requirement.package}`;
      }
    }
  }
  return null;
}

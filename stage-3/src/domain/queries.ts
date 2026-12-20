/** What callers can read about deployments, exposures and the fleet's risk, now and earlier. */
import type { Ecosystem, PackageKey } from "../versions/index.ts";
import { ecosystemOf } from "../versions/index.ts";
import { packageFields, recordOf } from "./answers.ts";
import type { Fleet } from "./fleet.ts";
import type { DeploymentRecord, Exposure, Installed } from "./model.ts";
import { compareText, lowerBound } from "./order.ts";
import { Dependencies } from "./requirements.ts";
import { summaryOn } from "./risk-sums.ts";
import type { Summary } from "./risk-sums.ts";

export interface ExposurePage {
  /** The deployments to list, in id order. */
  readonly deploymentIds: readonly string[];
  readonly after: { readonly deployment_id: string; readonly advisory_id: string } | null;
  readonly limit: number;
  /** Only the exposures of this ecosystem's packages. */
  readonly ecosystem: Ecosystem | null;
  /** The day to show, at its end. The highest accepted day shows the present. */
  readonly day: number;
}

/** An exposure in a list, of which the rest is worked out only when it is shown. */
interface Listed {
  readonly advisory_id: string;
  readonly installed: Installed;
  readonly whole: () => Exposure;
}

/** One page of the open exposures, in deployment order and then advisory order. */
export function listExposures(fleet: Fleet, page: ExposurePage) {
  const { deploymentIds, after, limit, ecosystem, day } = page;
  const isWanted = (key: PackageKey) => ecosystem === null || ecosystemOf(key) === ecosystem;
  const shown: object[] = [];
  const start = after ? lowerBound(deploymentIds, after.deployment_id, compareText) : 0;
  for (let i = start; i < deploymentIds.length; i++) {
    const id = deploymentIds[i]!;
    const open = day === fleet.day ? openNow(fleet, id, isWanted) : openOn(fleet, id, day, isWanted);
    const from =
      after?.deployment_id === id
        ? open.findIndex((one) => compareText(one.advisory_id, after.advisory_id) > 0)
        : 0;
    if (from < 0 || open.length === 0) continue;
    const room = limit - shown.length;
    const dependencies = dependenciesOf(recordOn(fleet, id, day).running);
    for (const one of open.slice(from, from + room)) {
      shown.push(exposureView(fleet, one, dependencies, day));
    }
    if (open.length - from > room) return { exposures: shown, has_more: true };
  }
  return { exposures: shown, has_more: false };
}

function openNow(fleet: Fleet, id: string, isWanted: (key: PackageKey) => boolean): Listed[] {
  const running = new Map(
    fleet.deployments.get(id)!.running.map((one) => [one.release.package, one]),
  );
  return fleet.exposures
    .of(id)
    .filter((one) => isWanted(one.package))
    .map((one) => ({
      advisory_id: one.advisory_id,
      installed: running.get(one.package)!,
      whole: () => one,
    }));
}

function openOn(
  fleet: Fleet,
  id: string,
  day: number,
  isWanted: (key: PackageKey) => boolean,
): Listed[] {
  return fleet.history.exposuresOn(id, day, isWanted).map((one) => ({
    advisory_id: one.advisory_id,
    installed: one.installed,
    whole: () => fleet.history.complete(one, day),
  }));
}

function exposureView(fleet: Fleet, listed: Listed, dependencies: Dependencies, day: number) {
  const { deployment_id, advisory_id, package: key, opened_day, fix_by } = listed.whole();
  const { exploited_day } = fleet.advisories.get(advisory_id)!;
  return {
    deployment_id,
    advisory_id,
    ...packageFields(key),
    version: listed.installed.written,
    via: dependencies.via(key),
    opened_day,
    fix_by,
    exploited: exploited_day !== null && exploited_day <= day,
    overdue: day > fix_by,
  };
}

/** The dependencies among what one scan reported, which never change. */
const knownDependencies = new WeakMap<readonly Installed[], Dependencies>();

function dependenciesOf(running: readonly Installed[]): Dependencies {
  let dependencies = knownDependencies.get(running);
  if (!dependencies) {
    dependencies = new Dependencies(running);
    knownDependencies.set(running, dependencies);
  }
  return dependencies;
}

/** A deployment's record at the end of a day. */
export function recordOn(fleet: Fleet, deploymentId: string, day: number): DeploymentRecord {
  if (day === fleet.day) return recordOf(fleet.deployments.get(deploymentId)!);
  return fleet.history.recordOn(deploymentId, day);
}

/** The fleet at the end of a day (section 11). */
export function summarize(fleet: Fleet, day: number): Summary {
  return summaryOn(day, day === fleet.day ? fleet.sums.rows() : fleet.history.sumsOn(day));
}

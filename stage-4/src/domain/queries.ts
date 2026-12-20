/** What callers can read about deployments, exposures and the fleet's risk, now and earlier. */
import type { Ecosystem, PackageKey } from "../versions/index.ts";
import { ecosystemOf } from "../versions/index.ts";
import { packageFields, recordOf } from "./answers.ts";
import { acceptedOn } from "./exposures.ts";
import type { Fleet } from "./fleet.ts";
import type { DeploymentRecord, Exposure, Installed } from "./model.ts";
import { ALL } from "./moments.ts";
import { compareText, lowerBound } from "./order.ts";
import type { View } from "./past.ts";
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
  /** The day to show, and what was known. The highest accepted day shows the present. */
  readonly view: View;
}

/** An exposure in a list, of which the rest is worked out only when it is shown. */
interface Listed {
  readonly advisory_id: string;
  readonly installed: Installed;
  readonly whole: () => Exposure;
}

/** One page of the open exposures, in deployment order and then advisory order. */
export function listExposures(fleet: Fleet, page: ExposurePage) {
  const { deploymentIds, after, limit, ecosystem, view } = page;
  const isWanted = (key: PackageKey) => ecosystem === null || ecosystemOf(key) === ecosystem;
  const shown: object[] = [];
  const start = after ? lowerBound(deploymentIds, after.deployment_id, compareText) : 0;
  for (let i = start; i < deploymentIds.length; i++) {
    const id = deploymentIds[i]!;
    const isNow = view.day === fleet.day;
    const open = isNow ? openNow(fleet, id, isWanted) : openThen(fleet, id, view, isWanted);
    const from =
      after?.deployment_id === id
        ? open.findIndex((one) => compareText(one.advisory_id, after.advisory_id) > 0)
        : 0;
    if (from < 0 || open.length === 0) continue;
    const room = limit - shown.length;
    const running = fleet.history.scanOn(id, view.day, view.cut)!.running;
    for (const one of open.slice(from, from + room)) {
      shown.push(exposureView(fleet, one, dependenciesOf(running), view));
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
      whole: () => acceptedOn(fleet.day, one),
    }));
}

function openThen(
  fleet: Fleet,
  id: string,
  view: View,
  isWanted: (key: PackageKey) => boolean,
): Listed[] {
  const then = fleet.past.at(id, view);
  return then.listed(isWanted).map((one) => ({
    advisory_id: one.advisory_id,
    installed: one.installed,
    whole: () => then.complete(one),
  }));
}

function exposureView(fleet: Fleet, listed: Listed, dependencies: Dependencies, view: View) {
  const { day, cut } = view;
  const whole = listed.whole();
  const { deployment_id, advisory_id, package: key, opened_day, fix_by, accepted_until } = whole;
  const exploitedDay = fleet.advisories.exploitedDay(advisory_id, cut);
  return {
    deployment_id,
    advisory_id,
    ...packageFields(key),
    version: listed.installed.written,
    via: dependencies.via(key),
    opened_day,
    fix_by,
    exploited: exploitedDay !== null && exploitedDay <= day,
    overdue: day > fix_by && accepted_until === null,
    accepted_until,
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

/** A deployment's record at the end of a day, as known now. */
export function recordOn(fleet: Fleet, deploymentId: string, day: number): DeploymentRecord {
  const deployment = fleet.deployments.get(deploymentId)!;
  if (day === fleet.day) return recordOf(deployment);
  const { criticality, windows } = fleet.history.settingsOn(deploymentId, day);
  const scan = fleet.history.scanOn(deploymentId, day, ALL);
  const { deployment_id, team_id } = deployment;
  const last_scan_day = scan?.day ?? null;
  return { deployment_id, team_id, criticality, windows, running: scan?.running ?? [], last_scan_day };
}

/** The fleet at the end of a day (section 11). */
export function summarize(fleet: Fleet, { day, cut }: View): Summary {
  if (day === fleet.day) return summaryOn(day, fleet.sums.rows());
  return fleet.daySums.summary(day, cut);
}

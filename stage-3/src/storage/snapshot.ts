/**
 * The whole state as plain rows, and back. In a row a release is its place in the list of
 * releases, and a deployment its place in the list of deployments.
 */
import type { Answer, AnswerBody, Form } from "../domain/answers.ts";
import { planAnswer } from "../domain/answers.ts";
import type { Caller } from "../domain/callers.ts";
import { Fleet, setRunning } from "../domain/fleet.ts";
import type { Advisory, Installed, Plan } from "../domain/model.ts";
import { Ledger } from "../domain/ledger.ts";
import type { PackageKey } from "../versions/index.ts";

export interface State {
  readonly fleet: Fleet;
  readonly ledger: Ledger;
}

/** A release's place, with the version as the scan wrote it when that is not as released. */
type InstalledRow = number | [place: number, written: string];

export type AnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", place: number, criticality: number, windows: readonly number[],
      running: InstalledRow[], lastScanDay: number | null, Form]
  | ["plan", day: number, Form];

export interface Saved {
  day: number;
  teams: string[];
  releases: [key: PackageKey, version: string, day: number, yanked: boolean][];
  deployments: [id: string, team: string, criticality: number, windows: readonly number[],
    running: InstalledRow[], lastScanDay: number | null, frozen: [from: number, until: number][]][];
  advisories: Advisory[];
  exposures: [deployment: number, advisory: string, openedDay: number, fixBy: number][];
  plans: [day: number, slots: number, groups: [release: number, deployments: number[]][]][];
  tokens: [Caller, digest: string][];
  completed: [caller: string, key: string, request: string, AnswerRow][];
}

export function writeSnapshot({ fleet, ledger }: State): Saved {
  const releasePlace = new Map(fleet.catalog.published.map((one, place) => [one, place]));
  const deploymentPlace = new Map([...fleet.deployments.keys()].map((id, place) => [id, place]));
  const rows = (running: readonly Installed[]) =>
    running.map(({ release, written }): InstalledRow => {
      const place = releasePlace.get(release)!;
      return written === release.version ? place : [place, written];
    });

  const answerRow = ({ status, body }: Answer): AnswerRow => {
    if (body.kind === "json") return ["json", status, body.value];
    if (body.kind === "plan") return ["plan", body.plan.day, body.form];
    const { deployment_id, criticality, windows, running, last_scan_day } = body.record;
    const place = deploymentPlace.get(deployment_id)!;
    return ["deployment", place, criticality, windows, rows(running), last_scan_day, body.form];
  };

  return {
    day: fleet.day,
    teams: [...fleet.teams],
    releases: fleet.catalog.published.map((one) => [
      one.package, one.version, one.day, one.yanked,
    ]),
    deployments: Array.from(fleet.deployments.values(), (one) => [
      one.deployment_id, one.team_id, one.criticality, one.windows, rows(one.running),
      one.last_scan_day, one.frozen.map(({ from, until }) => [from, until]),
    ]),
    advisories: [...fleet.advisories.byId.values()],
    exposures: fleet.exposures.all().map((one) => [
      deploymentPlace.get(one.deployment_id)!, one.advisory_id, one.opened_day, one.fix_by,
    ]),
    plans: Array.from(fleet.plans.values(), (plan) => [
      plan.day, plan.slots,
      plan.groups.map((group) => [
        releasePlace.get(fleet.catalog.find(group.package, group.version)!)!,
        group.deployment_ids.map((id) => deploymentPlace.get(id)!),
      ]),
    ]),
    tokens: fleet.callers.given(),
    completed: Array.from(ledger.all(), (one) => [
      one.caller, one.key, one.request, answerRow(one.answer),
    ]),
  };
}

export function readSnapshot(saved: Saved): State {
  const fleet = new Fleet(
    saved.teams,
    saved.deployments.map(([deployment_id, team_id, criticality, windows]) => ({
      deployment_id, team_id, criticality, windows,
    })),
  );
  fleet.day = saved.day;
  for (const [key, version, day, yanked] of saved.releases) {
    fleet.catalog.add({ package: key, version, day, yanked });
  }
  for (const advisory of saved.advisories) fleet.advisories.add(advisory);
  for (const [caller, digest] of saved.tokens) fleet.callers.give(caller, digest);

  const releases = fleet.catalog.published;
  const deployments = [...fleet.deployments.values()];
  const installed = (rows: InstalledRow[]): Installed[] =>
    rows.map((row) => {
      if (Array.isArray(row)) return { release: releases[row[0]]!, written: row[1] };
      return { release: releases[row]!, written: releases[row]!.version };
    });

  saved.deployments.forEach(([, , , , running, lastScanDay, frozen], place) => {
    setRunning(deployments[place]!, installed(running), lastScanDay);
    deployments[place]!.frozen = frozen.map(([from, until]) => ({ from, until }));
  });
  for (const [place, advisory_id, opened_day, fix_by] of saved.exposures) {
    const { deployment_id, packages } = deployments[place]!;
    const key = fleet.advisories.get(advisory_id)!.package;
    fleet.exposures.restore({
      deployment_id, advisory_id, package: key, version: packages.get(key)!, opened_day, fix_by,
    });
  }
  for (const [day, slots, groups] of saved.plans) {
    const plan: Plan = {
      day, slots,
      groups: groups.map(([release, places]) => ({
        package: releases[release]!.package,
        version: releases[release]!.version,
        deployment_ids: places.map((place) => deployments[place]!.deployment_id),
      })),
    };
    fleet.plans.set(day, plan);
  }

  const answerOf = (row: AnswerRow): Answer => {
    if (row[0] === "json") return { status: row[1], body: { kind: "json", value: row[2] } };
    if (row[0] === "plan") return planAnswer(fleet.plans.get(row[1])!, row[2]);
    const [, place, criticality, windows, rows, last_scan_day, form] = row;
    const { deployment_id, team_id } = deployments[place]!;
    const running = installed(rows);
    const record = { deployment_id, team_id, criticality, windows, running, last_scan_day };
    const body: AnswerBody = { kind: "deployment", record, form };
    return { status: 200, body };
  };
  const ledger = new Ledger();
  for (const [caller, key, request, row] of saved.completed) {
    ledger.add({ caller, key, request, answer: answerOf(row) });
  }
  return { fleet, ledger };
}

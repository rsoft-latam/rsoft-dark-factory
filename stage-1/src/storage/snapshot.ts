/**
 * The whole state as one JSON text, and back. Bulky parts are rows, in which a release is its
 * place in the list of releases and a deployment its place in the list of deployments.
 */
import type { Answer, AnswerBody } from "../domain/answers.ts";
import type { Caller } from "../domain/callers.ts";
import { Fleet, setRunning } from "../domain/fleet.ts";
import type { Advisory, Plan, Release } from "../domain/model.ts";
import { Ledger } from "../domain/ledger.ts";

export interface State {
  readonly fleet: Fleet;
  readonly ledger: Ledger;
}

type AnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", place: number, criticality: number, windows: readonly number[],
      releases: number[], lastScanDay: number | null]
  | ["plan", day: number];

interface Saved {
  day: number;
  teams: string[];
  releases: [name: string, version: string, day: number][];
  deployments: [id: string, team: string, criticality: number, windows: readonly number[],
    releases: number[], lastScanDay: number | null][];
  advisories: Advisory[];
  exposures: [deployment: number, advisory: string, openedDay: number, fixBy: number][];
  plans: [day: number, slots: number, upgrades: [deployment: number, release: number][]][];
  tokens: [Caller, digest: string][];
  completed: [caller: string, key: string, request: string, AnswerRow][];
}

export function writeSnapshot({ fleet, ledger }: State): string {
  const releasePlace = new Map(fleet.catalog.published.map((one, place) => [one, place]));
  const deploymentPlace = new Map([...fleet.deployments.keys()].map((id, place) => [id, place]));
  const places = (running: readonly Release[]) => running.map((one) => releasePlace.get(one)!);

  const answerRow = ({ status, body }: Answer): AnswerRow => {
    if (body.kind === "json") return ["json", status, body.value];
    if (body.kind === "plan") return ["plan", body.plan.day];
    const { deployment_id, criticality, windows, running, last_scan_day } = body.record;
    const place = deploymentPlace.get(deployment_id)!;
    return ["deployment", place, criticality, windows, places(running), last_scan_day];
  };

  const saved: Saved = {
    day: fleet.day,
    teams: [...fleet.teams],
    releases: fleet.catalog.published.map((one) => [one.package, one.version, one.day]),
    deployments: Array.from(fleet.deployments.values(), (one) => [
      one.deployment_id, one.team_id, one.criticality, one.windows, places(one.running),
      one.last_scan_day,
    ]),
    advisories: [...fleet.advisories.byId.values()],
    exposures: fleet.exposures.all().map((one) => [
      deploymentPlace.get(one.deployment_id)!, one.advisory_id, one.opened_day, one.fix_by,
    ]),
    plans: Array.from(fleet.plans.values(), (plan) => [
      plan.day, plan.slots,
      plan.upgrades.map((one) => [
        deploymentPlace.get(one.deployment_id)!,
        releasePlace.get(fleet.catalog.find(one.package, one.version)!)!,
      ]),
    ]),
    tokens: fleet.callers.given(),
    completed: Array.from(ledger.all(), (one) => [
      one.caller, one.key, one.request, answerRow(one.answer),
    ]),
  };
  return JSON.stringify(saved);
}

export function readSnapshot(text: string): State {
  const saved = JSON.parse(text) as Saved;
  const fleet = new Fleet(
    saved.teams,
    saved.deployments.map(([deployment_id, team_id, criticality, windows]) => ({
      deployment_id, team_id, criticality, windows,
    })),
  );
  fleet.day = saved.day;
  for (const [name, version, day] of saved.releases) {
    fleet.catalog.add({ package: name, version, day });
  }
  for (const advisory of saved.advisories) fleet.advisories.add(advisory);
  for (const [caller, digest] of saved.tokens) fleet.callers.give(caller, digest);

  const releases = fleet.catalog.published;
  const deployments = [...fleet.deployments.values()];
  const releasesAt = (places: number[]) => places.map((place) => releases[place]!);

  saved.deployments.forEach(([, , , , places, lastScanDay], place) => {
    setRunning(deployments[place]!, releasesAt(places), lastScanDay);
  });
  for (const [place, advisory_id, opened_day, fix_by] of saved.exposures) {
    const { deployment_id, packages } = deployments[place]!;
    const name = fleet.advisories.get(advisory_id)!.package;
    fleet.exposures.restore({
      deployment_id, advisory_id, package: name, version: packages.get(name)!, opened_day, fix_by,
    });
  }
  for (const [day, slots, upgrades] of saved.plans) {
    const plan: Plan = {
      day, slots,
      upgrades: upgrades.map(([place, release]) => ({
        deployment_id: deployments[place]!.deployment_id,
        package: releases[release]!.package,
        version: releases[release]!.version,
      })),
    };
    fleet.plans.set(day, plan);
  }

  const answerOf = (row: AnswerRow): Answer => {
    if (row[0] === "json") return { status: row[1], body: { kind: "json", value: row[2] } };
    if (row[0] === "plan") {
      return { status: 201, body: { kind: "plan", plan: fleet.plans.get(row[1])! } };
    }
    const [, place, criticality, windows, places, last_scan_day] = row;
    const { deployment_id, team_id } = deployments[place]!;
    const running = releasesAt(places);
    const record = { deployment_id, team_id, criticality, windows, running, last_scan_day };
    const body: AnswerBody = { kind: "deployment", record };
    return { status: 200, body };
  };
  const ledger = new Ledger();
  for (const [caller, key, request, row] of saved.completed) {
    ledger.add({ caller, key, request, answer: answerOf(row) });
  }
  return { fleet, ledger };
}

/**
 * The whole state as plain rows, and back. In a row a release, a deployment, an advisory, a record
 * of a deployment and a list of sums are each their place in the list of their kind. Records and
 * sums are named from several rows but kept once.
 */
import type { Answer, Form } from "../domain/answers.ts";
import { planAnswer } from "../domain/answers.ts";
import type { Caller } from "../domain/callers.ts";
import { Fleet, restoreRecord } from "../domain/fleet.ts";
import type { Since } from "../domain/history.ts";
import { Ledger } from "../domain/ledger.ts";
import type { Completed } from "../domain/ledger.ts";
import type {
  Advisory, DeploymentRecord, Installed, Plan, Release, Requirement,
} from "../domain/model.ts";
import type { DueSum } from "../domain/risk-sums.ts";
import type { PackageKey } from "../versions/index.ts";

export interface State {
  readonly fleet: Fleet;
  readonly ledger: Ledger;
}

/** A release's place, with the version as the scan wrote it when that is not as released. */
export type InstalledRow = number | [place: number, written: string];

export type RecordRow = [deployment: number, criticality: number, windows: readonly number[],
  running: InstalledRow[], lastScanDay: number | null];

export type AnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", record: number, Form]
  | ["plan", day: number, Form];

type SumRow = [fixBy: number, count: number, exploited: number, weight: number];

export interface Saved {
  day: number;
  /** The first day that can be read. */
  firstDay: number;
  teams: string[];
  releases: [key: PackageKey, version: string, day: number, yanked: boolean,
    requires: readonly Requirement[]][];
  deployments: [id: string, team: string, frozen: [from: number, until: number][]][];
  advisories: Advisory[];
  /** The open exposures. */
  exposures: [deployment: number, advisory: number, openedDay: number, fixBy: number][];
  plans: [day: number, slots: number, groups: [release: number, deployments: number[]][]][];
  tokens: [Caller, digest: string][];
  completed: [caller: string, key: string, request: string, AnswerRow][];
  records: RecordRow[];
  /** Which record of its deployment held from which day on. The last one is the present. */
  noted: [day: number, record: number][];
  /** Exposures that were open before the first day. */
  openedBefore: [deployment: number, advisory: number, openedDay: number][];
  sums: SumRow[][];
  notedSums: [day: number, sums: number][];
}

/** The whole state as one JSON text. */
export function writeSnapshot(state: State): string {
  let writer = writers.get(state);
  if (!writer) writers.set(state, (writer = new SnapshotWriter(state)));
  return writer.write();
}

const writers = new WeakMap<State, SnapshotWriter>();

/**
 * Writes one state again and again. Answers, records and notes never change once they are there,
 * so their rows are kept as text, and only new ones are written.
 */
class SnapshotWriter {
  readonly #state: State;
  readonly #deploymentPlace: ReadonlyMap<string, number>;
  readonly #releasePlace = new Map<Release, number>();
  readonly #recordPlace = new Map<DeploymentRecord, number>();
  readonly #records = new GrowingRows((one: DeploymentRecord, place): RecordRow => {
    this.#recordPlace.set(one, place);
    return [
      this.#deploymentPlace.get(one.deployment_id)!, one.criticality, one.windows,
      one.running.map((installed) => this.#installedRow(installed)), one.last_scan_day,
    ];
  });
  readonly #noted = new GrowingRows(({ day, value }: Since<DeploymentRecord>): [number, number] => [
    day, this.#recordPlace.get(value)!,
  ]);
  readonly #completed = new GrowingRows(
    (one: Completed): [string, string, string, AnswerRow] => [
      one.caller, one.key, one.request, this.#answerRow(one.answer),
    ],
  );

  constructor(state: State) {
    this.#state = state;
    this.#deploymentPlace = new Map(
      [...state.fleet.deployments.keys()].map((id, place) => [id, place]),
    );
  }

  write(): string {
    const { fleet, ledger } = this.#state;
    const { published } = fleet.catalog;
    for (let i = this.#releasePlace.size; i < published.length; i++) {
      this.#releasePlace.set(published[i]!, i);
    }
    const small = JSON.stringify(this.#changingRows());
    // Records come first: the rows of the other two name their places.
    const records = this.#records.text(fleet.history.records);
    const noted = this.#noted.text(fleet.history.noted);
    const completed = this.#completed.text(ledger.all);
    return `${small.slice(0, -1)},"records":${records},"noted":${noted},"completed":${completed}}`;
  }

  #changingRows(): Omit<Saved, "records" | "noted" | "completed"> {
    const { fleet } = this.#state;
    const placeOf = (id: string) => this.#deploymentPlace.get(id)!;
    const advisoryPlace = new Map(
      [...fleet.advisories.byId.keys()].map((id, place) => [id, place]),
    );
    const sums = [...new Set(fleet.history.notedSums().map(({ value }) => value))];
    const sumsPlace = new Map(sums.map((one, place) => [one, place]));
    return {
      day: fleet.day,
      firstDay: fleet.history.firstDay,
      teams: [...fleet.teams],
      releases: fleet.catalog.published.map((one) => [
        one.package, one.version, one.day, one.yanked, one.requires,
      ]),
      deployments: Array.from(fleet.deployments.values(), (one) => [
        one.deployment_id, one.team_id, one.frozen.map(({ from, until }) => [from, until]),
      ]),
      advisories: [...fleet.advisories.byId.values()],
      exposures: fleet.exposures.all().map((one) => [
        placeOf(one.deployment_id), advisoryPlace.get(one.advisory_id)!, one.opened_day, one.fix_by,
      ]),
      plans: Array.from(fleet.plans.values(), (plan) => [
        plan.day, plan.slots,
        plan.groups.map((group) => [
          this.#releasePlace.get(fleet.catalog.find(group.package, group.version)!)!,
          group.deployment_ids.map(placeOf),
        ]),
      ]),
      tokens: fleet.callers.given(),
      openedBefore: Array.from(fleet.history.notedOpenings(), ([id, advisory, day]) => [
        placeOf(id), advisoryPlace.get(advisory)!, day,
      ]),
      sums: sums.map((rows) =>
        rows.map((one): SumRow => [one.fix_by, one.count, one.exploited, one.weight]),
      ),
      notedSums: fleet.history.notedSums().map(({ day, value }) => [day, sumsPlace.get(value)!]),
    };
  }

  #installedRow({ release, written }: Installed): InstalledRow {
    const place = this.#releasePlace.get(release)!;
    return written === release.version ? place : [place, written];
  }

  #answerRow({ status, body }: Answer): AnswerRow {
    if (body.kind === "json") return ["json", status, body.value];
    if (body.kind === "plan") return ["plan", body.plan.day, body.form];
    return ["deployment", this.#recordPlace.get(body.record)!, body.form];
  }
}

/** The JSON text of a list that only grows. A row is written once. */
class GrowingRows<Thing> {
  readonly #rowOf: (thing: Thing, place: number) => unknown;
  #written = 0;
  #text = "";

  constructor(rowOf: (thing: Thing, place: number) => unknown) {
    this.#rowOf = rowOf;
  }

  text(things: readonly Thing[]): string {
    if (things.length > this.#written) {
      const first = this.#written;
      const rows = things.slice(first).map((thing, i) => this.#rowOf(thing, first + i));
      this.#text += (first > 0 ? "," : "") + JSON.stringify(rows).slice(1, -1);
      this.#written = things.length;
    }
    return `[${this.#text}]`;
  }
}

export function readSnapshot(saved: Saved): State {
  const teamOf = saved.deployments.map(([, team]) => team);
  const idOf = saved.deployments.map(([id]) => id);
  const fleet = new Fleet(
    saved.teams,
    saved.deployments.map(([deployment_id, team_id]) => ({
      deployment_id, team_id, criticality: 1, windows: [],
    })),
    saved.firstDay,
  );
  fleet.day = saved.day;
  for (const [key, version, day, yanked, requires] of saved.releases) {
    fleet.catalog.add({ package: key, version, day, yanked, requires });
  }
  for (const advisory of saved.advisories) fleet.advisories.add(advisory);
  for (const [caller, digest] of saved.tokens) fleet.callers.give(caller, digest);

  const releases = fleet.catalog.published;
  const asReleased = releases.map((one) => fleet.catalog.install(one, one.version));
  const records = saved.records.map((row): DeploymentRecord => {
    const [place, criticality, windows, running, last_scan_day] = row;
    return {
      deployment_id: idOf[place]!,
      team_id: teamOf[place]!,
      criticality,
      windows,
      running: running.map((one): Installed =>
        Array.isArray(one) ? fleet.catalog.install(releases[one[0]]!, one[1]) : asReleased[one]!,
      ),
      last_scan_day,
    };
  });

  saved.deployments.forEach(([id, , frozen]) => {
    fleet.deployments.get(id)!.frozen = frozen.map(([from, until]) => ({ from, until }));
  });
  for (const record of records) fleet.history.records.push(record);
  for (const [day, place] of saved.noted) fleet.history.noteDeployment(records[place]!, day);
  for (const deployment of fleet.deployments.values()) {
    restoreRecord(deployment, fleet.history.recordOn(deployment.deployment_id, saved.day));
  }
  for (const [place, advisory, opened_day] of saved.openedBefore) {
    const { advisory_id } = saved.advisories[advisory]!;
    fleet.history.noteOpenedBefore(idOf[place]!, advisory_id, opened_day);
  }
  for (const [place, advisory, opened_day, fix_by] of saved.exposures) {
    const { deployment_id, packages } = fleet.deployments.get(idOf[place]!)!;
    const { advisory_id, package: key } = saved.advisories[advisory]!;
    fleet.exposures.restore({
      deployment_id, advisory_id, package: key, version: packages.get(key)!, opened_day, fix_by,
    });
  }
  const sums = saved.sums.map((rows) =>
    rows.map(([fix_by, count, exploited, weight]): DueSum => ({ fix_by, count, exploited, weight })),
  );
  for (const [day, place] of saved.notedSums) fleet.history.noteSums(day, sums[place]!);

  for (const [day, slots, groups] of saved.plans) {
    const plan: Plan = {
      day, slots,
      groups: groups.map(([release, places]) => ({
        package: releases[release]!.package,
        version: releases[release]!.version,
        deployment_ids: places.map((place) => idOf[place]!),
      })),
    };
    fleet.plans.set(day, plan);
  }

  const answerOf = (row: AnswerRow): Answer => {
    if (row[0] === "json") return { status: row[1], body: { kind: "json", value: row[2] } };
    if (row[0] === "plan") return planAnswer(fleet.plans.get(row[1])!, row[2]);
    return { status: 200, body: { kind: "deployment", record: records[row[1]]!, form: row[2] } };
  };
  const ledger = new Ledger();
  for (const [caller, key, request, row] of saved.completed) {
    ledger.add({ caller, key, request, answer: answerOf(row) });
  }
  return { fleet, ledger };
}

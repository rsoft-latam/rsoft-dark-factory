import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command } from "../../src/domain/commands.ts";
import { fixByDay } from "../../src/domain/exposures.ts";
import { ALL } from "../../src/domain/moments.ts";
import { listExposures, recordOn, summarize } from "../../src/domain/queries.ts";
import type { Service } from "../../src/service/service.ts";
import { inRanges } from "../../src/versions/index.ts";
import type { Ecosystem, Range } from "../../src/versions/index.ts";
import { freshService, send, setup, startService, temporaryFolder } from "./support.ts";

const NAMES = ["a", "b", "c"].map((name) => `heron/${name}`);
const VERSIONS = ["1.0", "1.1", "2.0", "2.1", "3.0"];
const DEPLOYMENTS = ["d1", "d2"];
const ADVISORIES = ["A1", "A2", "A3", "A4", "A5"];

/** Numbers that look random and are the same on every run. */
function generator(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

type Random = (below: number) => number;

/** A random request. Some are refused, which must change nothing. */
function request(random: Random, today: number): Command {
  const day = today + (random(4) === 0 ? 1 + random(random(8) === 0 ? 12 : 2) : 0);
  const advisory_id = ADVISORIES[random(5)]!;
  const deployment_id = DEPLOYMENTS[random(2)]!;
  const severity = [95, 75, 50, 20][random(4)]!;
  const ranges = (): Range[] => {
    const from = random(3);
    return [{ introduced: from ? VERSIONS[from]! : null, fixed: VERSIONS[from + 1 + random(4 - from)]! }];
  };
  switch (random(12)) {
    case 0:
      return {
        type: "advisory", advisory_id, package: NAMES[random(3)]!, ranges: ranges(), severity,
        likelihood: 5, day,
      };
    case 1:
      return random(2)
        ? { type: "amendment", advisory_id, ranges: ranges(), day }
        : { type: "amendment", advisory_id, severity, day };
    case 2:
      return random(4) ? { type: "amendment", advisory_id, severity, ranges: ranges(), day }
        : { type: "withdrawal", advisory_id, day };
    case 3:
      return { type: "exploited", advisory_id, since: random(2) ? day : random(day + 1), day };
    case 4:
      return { type: "change", deployment_id, criticality: 1 + random(5), day };
    case 5:
    case 6:
      return { type: "acceptance", deployment_id, advisory_id, until: day + random(6), day, by: { role: "ops" } };
    default: {
      const packages = NAMES.filter(() => random(4) > 0).map((name) => {
        const version = VERSIONS[random(5)]!;
        return { package: name, version: random(3) ? version : `${version}.0` };
      });
      const scanDay = random(2) ? day : Math.max(0, today - random(17));
      return { type: "scan", deployment_id, packages, day: scanDay };
    }
  }
}

/** What the service should show, worked out moment by moment from the accepted requests. */
function plainly(accepted: readonly Command[], asOf: number) {
  const moments = accepted
    .map((command, seq) => ({ command, seq }))
    .filter(({ command }) => command.day <= asOf)
    .sort((a, b) => a.command.day - b.command.day || a.seq - b.seq);
  const exploited = new Map<string, number>();
  for (const command of accepted) {
    if (command.type === "exploited") exploited.set(command.advisory_id, command.since);
  }
  const advisories = new Map<string, { package: string; ranges: readonly Range[]; severity: number }>();
  const running = new Map<string, Map<string, string>>();
  const criticality = new Map(setup.deployments.map((one) => [one.deployment_id, one.criticality]));
  const accepting: { key: string; from: number; until: number }[] = [];
  const opened = new Map<string, number>();

  for (const { command } of moments) {
    if (command.type === "advisory") advisories.set(command.advisory_id, command);
    if (command.type === "withdrawal") advisories.delete(command.advisory_id);
    if (command.type === "change") criticality.set(command.deployment_id, command.criticality!);
    if (command.type === "amendment") {
      const { ranges, severity } = command;
      const before = advisories.get(command.advisory_id)!;
      advisories.set(command.advisory_id, {
        ...before, ranges: ranges ?? before.ranges, severity: severity ?? before.severity,
      });
    }
    if (command.type === "scan") {
      const packages = command.packages.map((one) => [one.package, one.version] as const);
      running.set(command.deployment_id, new Map(packages));
    }
    if (command.type === "acceptance") {
      const key = `${command.deployment_id}/${command.advisory_id}`;
      accepting.push({ key, from: command.day, until: command.until });
    }
    for (const id of DEPLOYMENTS) {
      for (const advisoryId of ADVISORIES) {
        const advisory = advisories.get(advisoryId);
        const version = advisory && running.get(id)?.get(advisory.package);
        const ecosystem = advisory?.package.split("/")[0] as Ecosystem;
        const holds = version !== undefined && inRanges(ecosystem, version, advisory!.ranges);
        const key = `${id}/${advisoryId}`;
        if (!holds) opened.delete(key);
        else if (!opened.has(key)) opened.set(key, command.day);
      }
    }
  }

  const summary = { day: asOf, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 };
  const exposures = [...opened.keys()].sort().map((key) => {
    const [deployment_id, advisory_id] = key.split("/") as [string, string];
    const { package: name, severity } = advisories.get(advisory_id)!;
    const opened_day = opened.get(key)!;
    const fix_by = fixByDay(opened_day, severity);
    const untils = accepting
      .filter((one) => one.key === key && one.from <= asOf && asOf <= one.until)
      .map((one) => one.until);
    const accepted_until = untils.length > 0 ? Math.max(...untils) : null;
    const isExploited = (exploited.get(advisory_id) ?? Infinity) <= asOf;
    const overdue = asOf > fix_by && accepted_until === null;
    summary.open_exposures += 1;
    summary.overdue += Number(overdue);
    summary.exploited_open += Number(isExploited);
    if (accepted_until === null) {
      const factors = (isExploited ? 10 : 1) * (overdue ? 5 : 1);
      summary.risk += criticality.get(deployment_id)! * severity * factors;
    }
    return {
      deployment_id, advisory_id, ecosystem: "heron", package: name.split("/")[1],
      version: running.get(deployment_id)!.get(name), opened_day, fix_by, exploited: isExploited,
      overdue, accepted_until,
    };
  });
  return { exposures, summary };
}

function shown({ fleet }: Service, asOf: number, known: number | null) {
  const view = { day: asOf, cut: known === null ? ALL : fleet.history.cutAfter(known) };
  const exposures: any[] = [];
  for (let after = null, more = true; more; ) {
    const page = listExposures(fleet, { deploymentIds: DEPLOYMENTS, after, limit: 3, ecosystem: null, view });
    exposures.push(...page.exposures);
    more = page.has_more;
    after = exposures.at(-1) ?? null;
  }
  const withoutVia = exposures.map(({ via, ...rest }) => rest);
  return { exposures: withoutVia, summary: summarize(fleet, view) };
}

/** What the planner may keep work about for as long as `state` is the same object. */
function present({ fleet }: Service) {
  const running = Array.from(fleet.deployments.values(), (one) => ({
    ...one, scans: null, running: null, packages: [...one.packages],
  }));
  return [running, fleet.exposures.all(0), [...fleet.advisories.inForce.values()]];
}

/** How many late scans left the fleet of today as it was. */
let kept = 0;

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`every day is shown as known at any time, random requests ${seed}`, () => {
    const random = generator(seed);
    const folder = temporaryFolder();
    const service = freshService(folder);
    for (const name of NAMES) {
      for (const version of VERSIONS) {
        send(service, { type: "release", package: name, version, requires: [], day: 0 });
      }
    }
    const accepted: Command[] = [];
    /** How many requests were accepted before the first one of a later day. */
    const knownAt = new Map<number, number>();
    for (let count = 0; count < 160; count++) {
      const today = service.fleet.day;
      const command = request(random, today);
      const needsAdvisory = ["exploited", "amendment", "withdrawal"].includes(command.type);
      if (needsAdvisory && !service.fleet.advisories.get((command as any).advisory_id)) continue;
      const { state } = service.fleet;
      const before = JSON.stringify(present(service));
      if (send(service, command).status >= 300) continue;
      if (service.fleet.state === state) {
        assert.equal(JSON.stringify(present(service)), before);
        kept += 1;
      }
      for (let day = today; day < service.fleet.day; day++) knownAt.set(day, accepted.length);
      accepted.push(command);
      const now = shown(service, service.fleet.day, null);
      assert.deepEqual(now, plainly(accepted, service.fleet.day), `${count}: ${JSON.stringify(command)}`);
    }
    const last = service.fleet.day;
    knownAt.set(last, accepted.length);

    const imported = freshService();
    imported.import(JSON.parse(service.export().toString()));
    assert.deepEqual(imported.export(), service.export());
    for (const copy of [service, startService(folder), imported]) {
      for (let asOf = 0; asOf <= last; asOf++) {
        assert.deepEqual(shown(copy, asOf, null), plainly(accepted, asOf), `day ${asOf}`);
        for (let known = asOf; known <= last; known++) {
          const then = accepted.slice(0, knownAt.get(known));
          assert.deepEqual(shown(copy, asOf, known), plainly(then, asOf), `day ${asOf}, known ${known}`);
        }
      }
      for (const id of DEPLOYMENTS) {
        for (let asOf = 0; asOf <= last; asOf++) {
          const scans = accepted.filter((one) => one.type === "scan" && one.deployment_id === id && one.day <= asOf);
          const days = scans.map((one) => one.day);
          assert.equal(recordOn(copy.fleet, id, asOf).last_scan_day, days.length ? Math.max(...days) : null);
        }
      }
    }
  });
}

test("a late scan that changes only the past leaves the planner's work right", () => {
  assert.ok(kept > 20, `${kept}`);
});

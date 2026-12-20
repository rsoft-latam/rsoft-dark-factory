import assert from "node:assert/strict";
import { test } from "node:test";
import { textOf, planAnswer, shown } from "../../src/domain/answers.ts";
import type { Fleet } from "../../src/domain/fleet.ts";
import * as rules from "../../src/domain/plan-rules.ts";
import type { Upgrade } from "../../src/domain/model.ts";
import { groupUpgrades, slotsTaken } from "../../src/domain/upgrade-groups.ts";
import type { Service } from "../../src/service/service.ts";
import { freshService, send, startService, temporaryFolder } from "./support.ts";

const LIBZ = "heron/libz";

function brokenRule(fleet: Fleet, day: number, slots: number, upgrades: Upgrade[]) {
  return rules.brokenRule(fleet, day, slots, groupUpgrades(upgrades));
}

function release(service: Service, name: string, ...versions: string[]) {
  return versions.map((version) => send(service, { type: "release", package: name, version, day: 0 }));
}

function scan(service: Service, id: string, day: number, ...running: [string, string][]) {
  const packages = running.map(([name, version]) => ({ package: name, version }));
  return send(service, { type: "scan", deployment_id: id, packages, day });
}

/** heron libz 1.0, 1.5 and 2.0; everything before 2.0 is affected; d1 and d2 run it. */
function affected(folder?: string) {
  const service = freshService(folder);
  release(service, LIBZ, "1.0", "1.5", "2.0");
  send(service, {
    type: "advisory", advisory_id: "A1", package: LIBZ, ranges: [{ introduced: null, fixed: "2.0.0" }],
    severity: 80, likelihood: 100, day: 0,
  });
  scan(service, "d1", 0, [LIBZ, "1.0.0"]);
  scan(service, "d2", 0, [LIBZ, "1.5"]);
  return service;
}

test("the same version is the same release, however it is written", () => {
  const service = affected();
  assert.equal(release(service, LIBZ, "2.0.0.0")[0]!.body.error.code, "already_released");
  assert.equal(release(service, "crane/libz", "2.0")[0]!.status, 201);
  const { body } = scan(service, "d1", 1, [LIBZ, "1"], ["crane/libz", "2.00"]);
  assert.deepEqual(body.deployment.packages, [
    { ecosystem: "crane", package: "libz", version: "2.00" },
    { ecosystem: "heron", package: "libz", version: "1" },
  ]);
  const [exposure] = service.fleet.exposures.all();
  assert.deepEqual([exposure!.opened_day, exposure!.version], [0, "1.0"]);
});

test("a yank names the release as released, happens once, and survives a restart", () => {
  const folder = temporaryFolder();
  const service = affected(folder);
  const yank = (on: Service, version: string) =>
    send(on, { type: "yank", package: LIBZ, version, day: 3 });
  assert.deepEqual(yank(service, "2.0.0").body.yank, {
    ecosystem: "heron", package: "libz", version: "2.0", day: 3,
  });
  assert.equal(yank(service, "3.0").body.error.code, "unknown_release");
  assert.equal(yank(startService(folder), "2").body.error.code, "already_yanked");
  const { fleet } = service;
  assert.match(brokenRule(fleet, 7, 1, [{ deployment_id: "d1", package: LIBZ, version: "2.0" }])!, /yanked/);
  assert.equal(brokenRule(fleet, 7, 9, []), null);
  assert.equal(scan(service, "d1", 4, [LIBZ, "2.0"]).status, 200);
});

test("a freeze keeps a deployment out of plans from its first day to its last", () => {
  const folder = temporaryFolder();
  const service = affected(folder);
  const freeze = (id: string, from: number, until: number, by: any = { role: "ops" }) =>
    send(service, { type: "freeze", deployment_id: id, from, until, day: 1, by });
  assert.deepEqual(freeze("d1", 7, 14).body.freeze, { deployment_id: "d1", from: 7, until: 14, day: 1 });
  assert.equal(freeze("d1", 28, 28, { role: "team", team_id: "t1" }).status, 201);
  assert.equal(freeze("d1", 28, 28, { role: "team", team_id: "t2" }).body.error.code, "not_found");
  assert.equal(freeze("d9", 28, 28).body.error.code, "not_found");
  for (const { fleet } of [service, startService(folder)]) {
    const on = (day: number) =>
      brokenRule(fleet, day, 1, [{ deployment_id: "d1", package: LIBZ, version: "2.0" }]);
    assert.deepEqual([0, 7, 14, 21, 28, 35].map((day) => on(day) === null), [true, false, false, true, false, true]);
  }
});

test("upgrades to one version share a slot outside plain, and slots are what counts", () => {
  const upgrade = (id: string, name: string, version: string): Upgrade =>
    ({ deployment_id: id, package: name, version });
  assert.equal(slotsTaken(groupUpgrades([
    upgrade("d1", LIBZ, "2.0"), upgrade("d2", LIBZ, "2.0"), upgrade("d3", LIBZ, "2.0"),
    upgrade("d4", LIBZ, "2.1"), upgrade("d4", "crane/libz", "2.0"),
  ])), 3);
  assert.equal(slotsTaken(groupUpgrades([upgrade("d1", "plain/a", "1.0.0"), upgrade("d2", "plain/a", "1.0.0")])), 2);

  const { fleet } = affected();
  const both = [upgrade("d1", LIBZ, "2.0"), upgrade("d2", LIBZ, "2.0")];
  assert.equal(brokenRule(fleet, 7, 1, both), null);
  assert.equal(brokenRule(fleet, 7, 1, both.slice(1)), null);
  assert.match(brokenRule(fleet, 7, 2, both.slice(1))!, /slots left/);
  assert.match(brokenRule(fleet, 7, 2, [both[0]!, upgrade("d2", LIBZ, "2.0.0")])!, /not released so/);
});

test("the export keeps versions as they were scanned, yanks and freezes", () => {
  const service = affected();
  send(service, { type: "yank", package: LIBZ, version: "1.5", day: 2 });
  send(service, { type: "freeze", deployment_id: "d2", from: 9, until: 12, day: 2, by: { role: "ops" } });
  const other = freshService();
  other.import(JSON.parse(service.export().toString()));
  assert.deepEqual(other.export(), service.export());
  assert.equal(other.fleet.deployments.get("d1")!.running[0]!.written, "1.0.0");
  assert.deepEqual(other.fleet.deployments.get("d2")!.frozen, [{ from: 9, until: 12 }]);
  assert.equal(other.fleet.catalog.find(LIBZ, "1.5.0")!.yanked, true);
});

test("a plan's text is the JSON of what it shows", () => {
  const upgrades = [["d1", "2.0"], ["d2", "2.1"], ["d3", "2.0"]].map(([id, version]) =>
    ({ deployment_id: id!, package: LIBZ, version: version! }));
  for (const groups of [[], groupUpgrades(upgrades)]) {
    for (const form of ["current", "stage-1"] as const) {
      const { body } = planAnswer({ day: 3, slots: 2, groups }, form);
      assert.equal(textOf(body), JSON.stringify(shown(body)));
    }
  }
});

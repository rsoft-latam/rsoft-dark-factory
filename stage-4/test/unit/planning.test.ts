import assert from "node:assert/strict";
import { test } from "node:test";
import { brokenRule } from "../../src/domain/plan-rules.ts";
import { groupUpgrades } from "../../src/domain/upgrade-groups.ts";
import type { Upgrade } from "../../src/domain/model.ts";
import { advise, freshService, release, scan, send } from "./support.ts";

const good: Upgrade = { deployment_id: "d1", package: "plain/libz", version: "1.2.0" };

function exposed(planner?: () => Upgrade[]) {
  const service = freshService(undefined, planner);
  for (const version of ["0.9.0", "1.0.0", "1.1.0", "1.2.0"]) release(service, version);
  release(service, "1.0.0", 0, "plain/libq");
  advise(service, "A1", 0);
  scan(service, "d1", 0, { "plain/libz": "1.0.0" });
  return service;
}

test("a plan may hold only allowed upgrades", () => {
  const { fleet } = exposed();
  const broken = (upgrades: Upgrade[], day = 7, slots = 1) => brokenRule(fleet, day, slots, groupUpgrades(upgrades));
  assert.equal(broken([good]), null);
  assert.equal(broken([{ ...good, version: "1.1.0" }]), null);
  assert.match(broken([good], 8)!, /not a day/);
  assert.match(broken([{ ...good, version: "1.0.0" }])!, /not newer/);
  assert.match(broken([{ ...good, version: "0.9.0" }])!, /not newer/);
  assert.match(broken([{ ...good, version: "7.0.0" }])!, /not released/);
  assert.match(broken([{ ...good, package: "plain/libq", version: "1.0.0" }])!, /does not run/);
  assert.match(broken([{ ...good, deployment_id: "d9" }])!, /unknown/);
  assert.match(broken([good, { ...good, version: "1.1.0" }], 7, 2)!, /two upgrades/);
  assert.match(broken([good], 7, 0)!, /of 0/);
});

test("a planner that fails or breaks a rule is replaced by the starting policy", (t) => {
  t.mock.method(console, "error", () => {});
  const bad = [() => [{ ...good, version: "9.9.9" }], () => { throw new Error("lost"); }];
  for (const planner of bad) {
    const { status, body } = send(exposed(planner), { type: "plan", slots: 2, day: 7 });
    assert.equal(status, 201);
    const upgrades = [{ deployment_id: "d1", ecosystem: "plain", package: "libz", version: "1.2.0" }];
    assert.deepEqual(body.plan, { day: 7, slots: 2, upgrades });
  }
});

test("a day has one plan, and a plan changes nothing a deployment runs", () => {
  const service = exposed();
  assert.equal(send(service, { type: "plan", slots: 1, day: 7 }).status, 201);
  assert.equal(send(service, { type: "plan", slots: 1, day: 7 }).body.error.code, "already_planned");
  assert.equal(service.fleet.deployments.get("d1")!.packages.get("plain/libz"), "1.0.0");
  assert.equal(service.fleet.exposures.all().length, 1);
});

test("a list the planner gives again is checked against the new day and the new state", (t) => {
  t.mock.method(console, "error", () => {});
  const list = [good];
  const service = exposed(() => list);
  const plannedOn = (day: number) => send(service, { type: "plan", slots: 1, day }).body.plan.upgrades.length;
  assert.equal(plannedOn(7), 1);
  assert.equal(plannedOn(8), 0);
  send(service, { type: "freeze", deployment_id: "d1", from: 14, until: 14, day: 8, by: { role: "ops" } });
  assert.equal(plannedOn(14), 0);
  assert.equal(plannedOn(21), 1);
  scan(service, "d1", 21, { "plain/libz": "1.2.0" });
  assert.equal(plannedOn(28), 0);
});

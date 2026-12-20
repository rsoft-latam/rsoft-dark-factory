import assert from "node:assert/strict";
import { test } from "node:test";
import { PlanningBudget } from "../../src/domain/planning-budget.ts";
import { Planning } from "../../src/domain/planning.ts";
import { advise, freshService, release, scan, send } from "./support.ts";

/** A clock that only moves when told, and a budget that reads it. */
function clockwork() {
  const clock = { ms: 0 };
  const budget = new PlanningBudget(() => clock.ms);
  const spend = (state: object, ms: number) => budget.measure(state, () => { clock.ms += ms; });
  return { clock, budget, spend };
}

test("a burst of plans for one state exhausts the budget, and a second later it is free again", () => {
  const { clock, budget, spend } = clockwork();
  const state = {};
  for (let i = 0; i < 3; i++) spend(state, 100);
  assert.equal(budget.exhausted(state), null);
  spend(state, 1);
  assert.match(budget.exhausted(state)!, /same state/);
  assert.equal(budget.exhausted({}), null);
  clock.ms += 1_001;
  assert.equal(budget.exhausted(state), null);
});

test("plans between changes exhaust it only when they fill most of the second", () => {
  const { budget, spend } = clockwork();
  for (let i = 0; i < 7; i++) spend({}, 100);
  assert.equal(budget.exhausted({}), null);
  spend({}, 1);
  assert.match(budget.exhausted({})!, /701 ms of the last second/);
});

test("the quick planner takes over while the budget is exhausted, and says so", (t) => {
  const log = t.mock.method(console, "log", () => {});
  const { clock, budget } = clockwork();
  const used: string[] = [];
  const slow = () => { clock.ms += 400; used.push("full"); return []; };
  const quick = () => { used.push("quick"); return []; };
  const { fleet } = freshService();
  const planning = new Planning(slow, quick, budget);
  planning.choose(fleet, 0, 1);
  planning.choose(fleet, 1, 1);
  clock.ms += 1_001;
  planning.choose(fleet, 2, 1);
  assert.deepEqual(used, ["full", "quick", "full"]);
  assert.equal(log.mock.callCount(), 1);
  assert.match(String(log.mock.calls[0]!.arguments[0]), /day 1: using the quick planner/);
});

test("the fleet's state is another object after every change but plans and tokens", () => {
  const service = freshService();
  const seen = new Set([service.fleet.state]);
  const changed = (what: () => unknown) => { what(); const { size } = seen; return seen.add(service.fleet.state).size > size; };
  assert.ok(changed(() => release(service, "1.0.0")));
  assert.ok(changed(() => advise(service, "A1", 0)));
  assert.ok(changed(() => send(service, { type: "exploited", advisory_id: "A1", day: 0 })));
  assert.ok(changed(() => scan(service, "d1", 0, { libz: "1.0.0" })));
  assert.ok(changed(() => send(service, { type: "change", deployment_id: "d1", windows: [1], day: 0 })));
  const exposures = service.fleet.exposures.all();
  assert.ok(!changed(() => send(service, { type: "plan", slots: 1, day: 0 })));
  assert.ok(!changed(() => send(service, { type: "token", caller: { role: "feed" }, token: "n", day: 1 })));
  assert.equal(service.fleet.exposures.all(), exposures);
  assert.ok(changed(() => service.import(JSON.parse(service.export().toString()))));
});

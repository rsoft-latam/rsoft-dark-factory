import assert from "node:assert/strict";
import { test } from "node:test";
import { PlanningBudget } from "../../src/domain/planning-budget.ts";
import { Planning } from "../../src/domain/planning.ts";
import { RequestQueue } from "../../src/http/queue.ts";
import { advise, freshService, release, scan, send } from "./support.ts";

/** A clock that only moves when told, and a budget that reads it. */
function clockwork() {
  const clock = { ms: 0 };
  return { clock, budget: new PlanningBudget(() => clock.ms) };
}

test("the budget counts all planning until it is renewed", () => {
  const { clock, budget } = clockwork();
  const spend = (ms: number) => budget.measure(() => { clock.ms += ms; });
  for (let i = 0; i < 3; i++) spend(33);
  assert.equal(budget.isUsedUp, false);
  clock.ms += 5_000;
  spend(2);
  assert.equal(budget.isUsedUp, true);
  budget.renew();
  assert.equal(budget.isUsedUp, false);
});

test("the quick planner takes over once the budget is used up, and says so", (t) => {
  const log = t.mock.method(console, "log", () => {});
  const { clock, budget } = clockwork();
  const used: string[] = [];
  const slow = () => { clock.ms += 400; used.push("full"); return []; };
  const quick = () => { used.push("quick"); return []; };
  const { fleet } = freshService();
  const planning = new Planning(slow, quick, budget);
  planning.choose(fleet, 0, 1);
  planning.choose(fleet, 1, 1);
  planning.renewBudget();
  planning.choose(fleet, 2, 1);
  assert.deepEqual(used, ["full", "quick", "full"]);
  assert.equal(log.mock.callCount(), 1);
  assert.match(String(log.mock.calls[0]!.arguments[0]), /day 1: using the quick planner/);
});

test("the queue lets requests go one at a time, in order, and tells when none is left", async () => {
  const seen: string[] = [];
  let empty = () => {};
  const queue = new RequestQueue(() => { seen.push("empty"); empty(); });
  const untilEmpty = () => new Promise<void>((go) => { empty = go; });
  const visit = async (name: string) => { await queue.turn(); seen.push(name); };
  let end = untilEmpty();
  visit("a");
  visit("b").then(() => visit("c"));
  await end;
  end = untilEmpty();
  visit("d");
  await end;
  assert.deepEqual(seen, ["a", "b", "c", "empty", "d", "empty"]);
});

test("the fleet's state is another object after every change but plans and tokens", () => {
  const service = freshService();
  const seen = new Set([service.fleet.state]);
  const changed = (what: () => unknown) => { what(); const { size } = seen; return seen.add(service.fleet.state).size > size; };
  assert.ok(changed(() => release(service, "1.0.0")));
  assert.ok(changed(() => advise(service, "A1", 0)));
  assert.ok(changed(() => send(service, { type: "exploited", advisory_id: "A1", since: 0, day: 0 })));
  assert.ok(changed(() => scan(service, "d1", 0, { "plain/libz": "1.0.0" })));
  assert.ok(changed(() => send(service, { type: "change", deployment_id: "d1", windows: [1], day: 0 })));
  const exposures = service.fleet.exposures.all(service.fleet.day);
  assert.ok(!changed(() => send(service, { type: "plan", slots: 1, day: 0 })));
  assert.ok(!changed(() => send(service, { type: "token", caller: { role: "feed" }, token: "n", day: 1 })));
  assert.equal(service.fleet.exposures.all(service.fleet.day), exposures);
  assert.ok(changed(() => service.import(JSON.parse(service.export().toString()))));
});

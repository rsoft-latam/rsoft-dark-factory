import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, quickPlan } from "../../src/planner/index.ts";
import { warmUp } from "../../src/service/warm-up.ts";
import type { PlanInput } from "../../src/planner/types.ts";

test("the warm-up exercises every planner on exposures, without a broken rule", (t) => {
  const error = t.mock.method(console, "error", () => {});
  const upgrades = [0, 0];
  const counted = [plan, quickPlan].map((planner, i) => (input: PlanInput) => {
    const made = planner(input);
    upgrades[i]! += made.length;
    return made;
  });
  warmUp(counted, 100);
  assert.ok(upgrades.every((count) => count > 0), upgrades.join());
  assert.equal(error.mock.callCount(), 0);
});

/** The day's plan: asks the planner and holds its answer to the rules. */
import { startingPlan } from "../planner/starting.ts";
import type { PlanInput } from "../planner/types.ts";
import type { Fleet } from "./fleet.ts";
import type { Upgrade } from "./model.ts";
import { brokenRule } from "./plan-rules.ts";

export type Planner = (input: PlanInput) => Upgrade[];

/** The planner's upgrades, or the starting policy's when the planner fails or breaks a rule. */
export function choosePlan(fleet: Fleet, day: number, slots: number, planner: Planner): Upgrade[] {
  const input = planInput(fleet, day, slots);
  let why: string | null;
  try {
    const upgrades = planner(input).map(onlyUpgrade);
    why = brokenRule(fleet, day, slots, upgrades);
    if (why === null) return upgrades;
  } catch (error) {
    why = String(error);
  }
  console.error(`plan for day ${day}: using the starting policy, because the planner gave: ${why}`);
  return startingPlan(input).map(onlyUpgrade);
}

function planInput(fleet: Fleet, day: number, slots: number): PlanInput {
  return {
    day,
    slots,
    releases: fleet.catalog.byPackage,
    advisories: fleet.advisories.byId,
    deployments: fleet.deployments,
    exposures: fleet.openExposures(),
    pastPlans: [...fleet.plans.values()],
  };
}

function onlyUpgrade({ deployment_id, package: name, version }: Upgrade): Upgrade {
  return { deployment_id, package: name, version };
}

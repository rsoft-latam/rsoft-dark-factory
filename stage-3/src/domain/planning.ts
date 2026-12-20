/** The day's plan: asks a planner within the time there is, and holds its answer to the rules. */
import { startingPlan } from "../planner/starting.ts";
import type { PlanInput } from "../planner/types.ts";
import type { Fleet } from "./fleet.ts";
import type { Upgrade, UpgradeGroup } from "./model.ts";
import { brokenRule } from "./plan-rules.ts";
import { PlanningBudget } from "./planning-budget.ts";
import { groupUpgrades } from "./upgrade-groups.ts";

export type Planner = (input: PlanInput) => Upgrade[];

export class Planning {
  readonly #planner: Planner;
  readonly #quickPlanner: Planner | null;
  readonly #budget: PlanningBudget;

  /** The quick planner takes over once the budget is used up. Without one, there is no limit. */
  constructor(planner: Planner, quickPlanner: Planner | null = null, budget = new PlanningBudget()) {
    this.#planner = planner;
    this.#quickPlanner = quickPlanner;
    this.#budget = budget;
  }

  /** The upgrades for the day: the starting policy's when the planner fails or breaks a rule. */
  choose(fleet: Fleet, day: number, slots: number): UpgradeGroup[] {
    const input = planInput(fleet, day, slots);
    let why: string | null;
    try {
      const groups = groupUpgrades(this.#plan(input));
      why = brokenRule(fleet, day, slots, groups);
      if (why === null) return groups;
    } catch (error) {
      why = String(error);
    }
    console.error(`plan for day ${day}: using the starting policy, because the planner gave: ${why}`);
    return groupUpgrades(startingPlan(input));
  }

  /** To be called when no request is waiting: the next plan may take its time. */
  renewBudget(): void {
    this.#budget.renew();
  }

  #plan(input: PlanInput): Upgrade[] {
    if (this.#quickPlanner && this.#budget.isUsedUp) {
      const spent = this.#budget.spent.toFixed(0);
      console.log(
        `plan for day ${input.day}: using the quick planner, because planning took ${spent} ms ` +
          "while other requests were waiting",
      );
      return this.#quickPlanner(input);
    }
    return this.#budget.measure(() => this.#planner(input));
  }
}

function planInput(fleet: Fleet, day: number, slots: number): PlanInput {
  return {
    day,
    slots,
    state: fleet.state,
    releases: fleet.catalog.byPackage,
    advisories: fleet.advisories.byId,
    deployments: fleet.deployments,
    exposures: fleet.exposures.all(),
    pastPlans: Array.from(fleet.plans.values(), ({ day, slots }) => ({ day, slots })),
  };
}

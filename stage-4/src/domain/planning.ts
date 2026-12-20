/** The day's plan: asks a planner within the time there is, and holds its answer to the rules. */
import { startingPlan } from "../planner/starting.ts";
import type { PastPlan, PlanInput } from "../planner/types.ts";
import type { Fleet } from "./fleet.ts";
import type { Plan, Upgrade, UpgradeGroup } from "./model.ts";
import { brokenOnAnyDay, notADay } from "./plan-rules.ts";
import { PlanningBudget } from "./planning-budget.ts";
import type { PlanTime } from "./planning-budget.ts";
import { groupUpgrades, ungroupUpgrades } from "./upgrade-groups.ts";

/** May ask `expired` as often as it likes. Once that is true it can give up, which is null. */
export type Planner = (input: PlanInput, expired?: () => boolean) => readonly Upgrade[] | null;

/** What the rules said of a planner's answer, for as long as the fleet is the same. */
interface Checked {
  readonly state: object;
  readonly slots: number;
  readonly groups: readonly UpgradeGroup[];
  readonly broken: string | null;
}

export class Planning {
  /** A planner may give the same list again for another day: then only the day is checked. */
  readonly #checked = new WeakMap<readonly Upgrade[], Checked>();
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
  choose(fleet: Fleet, day: number, slots: number): readonly UpgradeGroup[] {
    const time = this.#budget.startPlan();
    const input = planInput(fleet, day, slots);
    let why: string | null;
    try {
      const { groups, broken } = this.#check(fleet, slots, this.#plan(input, time));
      why = notADay(fleet, day, groups) ?? broken;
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

  #check(fleet: Fleet, slots: number, upgrades: readonly Upgrade[]): Checked {
    const { state } = fleet;
    const known = this.#checked.get(upgrades);
    if (known?.state === state && known.slots === slots) return known;
    const groups = groupUpgrades(upgrades);
    const checked = { state, slots, groups, broken: brokenOnAnyDay(fleet, slots, groups) };
    this.#checked.set(upgrades, checked);
    return checked;
  }

  #plan(input: PlanInput, time: PlanTime): readonly Upgrade[] {
    if (!this.#quickPlanner) return finished(this.#planner(input));
    let why = `planning took ${this.#budget.spent.toFixed(0)} ms while other requests were waiting`;
    if (!this.#budget.isUsedUp) {
      const upgrades = this.#budget.measure(() => this.#planner(input, time.expired));
      if (upgrades) return upgrades;
      why = `the full one had no answer after ${time.spent().toFixed(0)} ms`;
    }
    console.log(`plan for day ${input.day}: using the quick planner, because ${why}`);
    return finished(this.#quickPlanner(input));
  }
}

/** The upgrades of a planner that was given no time limit, so it has no reason to give up. */
function finished(upgrades: readonly Upgrade[] | null): readonly Upgrade[] {
  if (!upgrades) throw new Error("the planner gave up without a time limit");
  return upgrades;
}

function planInput(fleet: Fleet, day: number, slots: number): PlanInput {
  return {
    day,
    slots,
    state: fleet.state,
    releases: fleet.catalog.byPackage,
    advisories: fleet.advisories.inForce,
    deployments: fleet.deployments,
    exposures: fleet.exposures.all(day),
    pastPlans: Array.from(fleet.plans.values(), pastPlan),
  };
}

/** The plans as the planner sees them, kept because most of them are old. */
const pastPlans = new WeakMap<Plan, PastPlan>();

function pastPlan(plan: Plan): PastPlan {
  let past = pastPlans.get(plan);
  if (!past) {
    const { day, slots, groups } = plan;
    let upgrades: Upgrade[] | null = null;
    past = { day, slots, get upgrades() { return (upgrades ??= ungroupUpgrades(groups)); } };
    pastPlans.set(plan, past);
  }
  return past;
}

import { startingPlan } from './starting.ts';
import type { PlanInput, Upgrade } from './types.ts';

export type * from './types.ts';

/** The day's plan: which upgrades to make with the slots available (spec §10). */
export function plan(input: PlanInput): Upgrade[] {
  return startingPlan(input);
}

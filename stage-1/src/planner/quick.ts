import { catalogue } from './catalog.ts';
import { TUNING, bids, closable } from './moves.ts';
import type { PlanInput, Upgrade } from './types.ts';

/** What a deployment could do on any day, best first. */
interface Choice { deployment_id: string; upgrade: Upgrade }

const prepared = new WeakMap<object, Choice[]>();

/** A plan for when many are asked for at once. It keeps to the same rules and ranks upgrades
 * by the loss they are expected to save in a week, without weighing today's window against
 * later ones. The ranking is made once for a state and used for every day asked about while
 * that state lasts. */
export function quickPlan(input: PlanInput): Upgrade[] {
  let choices = prepared.get(input.state);
  if (!choices) prepared.set(input.state, choices = prepare(input));
  const weekday = input.day % 7;
  const open = choices.filter(({ deployment_id }) =>
    input.deployments.get(deployment_id)!.windows.includes(weekday));
  const chosen = open.slice(0, input.slots);
  // When slots run out, every slot is used and rule 4 asks for nothing more; when they do not,
  // everything that closes an exposure is in.
  return chosen.map(({ upgrade }) => upgrade);
}

function prepare(input: PlanInput): Choice[] {
  const shelves = catalogue(input);
  const closing = closable(input, shelves, false);
  // One period, starting now and open to every deployment: windows are looked at per day.
  const moves = bids(input, shelves, [0], { ...TUNING, days: 0, weeks: 1, horizon: 7 });
  moves.sort((a, b) => b.worth[0]! - a.worth[0]!);
  const choices: Choice[] = [];
  for (const { pair, upgrade } of moves) {
    choices.push({ deployment_id: upgrade.deployment_id, upgrade });
    closing.delete(pair);
  }
  for (const upgrade of closing.values()) {
    choices.push({ deployment_id: upgrade.deployment_id, upgrade });
  }
  return choices;
}

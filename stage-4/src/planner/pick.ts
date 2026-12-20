import type { Draft } from './draft.ts';
import type { Lot } from './lots.ts';
import type { Move } from './site.ts';
import type { PlanDeployment } from './types.ts';

/** A lot with what it is worth to have it in the plan, all its slots together. */
export interface Candidate { lot: Lot; value: number }

/** Puts lots into the plan, the one worth most for each slot it takes first. Lots overlap: a move
 * may be in the plan already for another lot, or a deployment may have moved another way. So a
 * lot is valued again when its turn comes, and waits if it is no longer the best. */
export function pick(
  draft: Draft, candidates: readonly Candidate[],
  saving: (deployment: PlanDeployment, moves: readonly Move[]) => number,
  isMember: (lot: Lot, member: number) => boolean,
): void {
  const queue = candidates.map(({ lot, value }) => {
    draft.pulse();
    let whole = 0;
    lot.members.forEach((deployment, m) => {
      if (isMember(lot, m)) whole += Math.max(0, saving(deployment, lot.moves));
    });
    return { lot, value, whole, rate: value / lot.moves.length };
  }).filter(({ whole, value }) => whole > 0 && value > 0).sort((a, b) => a.rate - b.rate);

  while (queue.length > 0) {
    draft.pulse();
    const next = queue.pop()!;
    const cost = draft.cost(next.lot.moves);
    if (cost > draft.left) continue;
    const takers: { deployment: PlanDeployment; moves: readonly Move[] }[] = [];
    let now = 0;
    next.lot.members.forEach((deployment, m) => {
      if (!isMember(next.lot, m)) return;
      const site = draft.site(deployment);
      const moves = next.lot.moves.filter(({ shelf, to }) => site.moved[site.indexOf(shelf.name)] !== to);
      if (moves.length === 0 || !site.allows(moves)) return;
      const saved = saving(deployment, moves);
      if (saved <= 0) return;
      now += saved;
      takers.push({ deployment, moves });
    });
    if (takers.length === 0) continue;
    const rate = cost === 0 ? Infinity : (next.value * (now / next.whole)) / cost;
    if (rate < (queue.at(-1)?.rate ?? 0)) {
      next.rate = rate;
      queue.splice(placeOf(queue, rate), 0, next);
      continue;
    }
    for (const { deployment, moves } of takers) draft.add(draft.site(deployment), moves);
  }
}

/** Where a rate belongs among ascending ones. */
function placeOf(queue: readonly { rate: number }[], rate: number): number {
  let low = 0;
  let high = queue.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (queue[middle]!.rate < rate) low = middle + 1;
    else high = middle;
  }
  return low;
}

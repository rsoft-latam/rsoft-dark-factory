import { allNewer, catalogue, hazardsOf, isAccepted, isOpen } from './catalog.ts';
import type { Hazard } from './catalog.ts';
import { Draft, STEPS, report } from './draft.ts';
import type { Choices, Move, Site } from './site.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

/** The steps that looking for a set for one exposure may take, next to what the plan has. */
const STEPS_FOR_ONE = 500;

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Entry {
  exposure: PlanExposure; weight: number; site: Site; index: number; hazard: Hazard;
  /** How many upgrades its deployment had when no single one was found for it, or -1. */
  triedAt: number;
}

/** The starting policy of stage 4, to the letter: that of stage 3, with the exposures accepted on
 * the plan's day left off the list. */
export function startingPlan(input: PlanInput): Upgrade[] {
  const { day } = input;
  const known = catalogue(input);
  const hazards = hazardsOf(known.shelves);
  const draft = new Draft(input, known);
  const listed: Entry[] = [];
  for (const exposure of input.exposures) {
    const deployment = input.deployments.get(exposure.deployment_id)!;
    if (isAccepted(exposure, day) || !isOpen(deployment, day)) continue;
    const hazard = hazards.get(exposure.advisory_id)!;
    const site = draft.site(deployment);
    const index = site.indexOf(exposure.package);
    if (!allNewer(site.shelves[index]!, site.running[index]!).some((at) => hazard.covers[at] === 0)) continue;
    const { severity, exploited_day } = hazard.advisory;
    const exploited = exploited_day !== null && exploited_day <= day;
    const weight = deployment.criticality * severity
      * (exploited ? 10 : 1) * (day > exposure.fix_by ? 5 : 1);
    listed.push({ exposure, weight, site, index, hazard, triedAt: -1 });
  }
  listed.sort((a, b) => b.weight - a.weight
    || byCodeUnit(a.exposure.deployment_id, b.exposure.deployment_id)
    || byCodeUnit(a.exposure.advisory_id, b.exposure.advisory_id));

  const bySite = Map.groupBy(listed, ({ site }) => site);
  const search = new Search(listed);
  let walked: readonly Entry[] = listed;
  for (;;) {
    while (walk(draft, walked)) { /* Again, as long as a walk adds an upgrade. */ }
    const set = nextSet(draft, search);
    if (!set) {
      report(day, search.unclear.size);
      return draft.upgrades;
    }
    draft.add(set.site, set.moves);
    // Elsewhere nothing has changed that would let a single upgrade in.
    walked = bySite.get(set.site)!;
  }
}

/** Adds single upgrades, each the oldest release that closes the exposure. */
function walk(draft: Draft, listed: readonly Entry[]): boolean {
  let added = false;
  for (const entry of listed) {
    const { site, index } = entry;
    if (site.moved[index] !== -1 || entry.triedAt === site.count) continue;
    if (draft.left <= 0 && !draft.moving.has(site.shelves[index]!)) continue;
    entry.triedAt = site.count;
    const move = single(draft, entry);
    if (!move) continue;
    draft.add(site, [move]);
    added = true;
  }
  return added;
}

function single(draft: Draft, { site, index, hazard }: Entry): Move | null {
  const shelf = site.shelves[index]!;
  for (const to of site.singles(index)) {
    const move = { shelf, to };
    if (hazard.covers[to] === 0 && draft.affords([move])) return move;
  }
  return null;
}

/** The steps of the searches for sets in one plan. */
class Search {
  readonly #listed: readonly Entry[];
  /** The exposures not looked at yet. One that no set closes stays so, because what is upgraded
   * later only narrows the choice: each is looked at once. */
  readonly rest: Iterator<Entry>;
  readonly #reaching = { left: STEPS };
  #isExplored = false;
  /** For the sets that the slots and the upgrades made leave possible. */
  readonly fitting = { left: STEPS };
  /** The deployments for which the steps did not suffice. */
  readonly unclear = new Set<Site>();

  constructor(listed: readonly Entry[]) {
    this.#listed = listed;
    this.rest = listed.values();
  }

  /** Whether some set moves the package to the release, the slots and the upgrades made aside. */
  reaches(site: Site, index: number, to: number): boolean {
    let set = site.anySet(index, to, this.#reaching);
    if (set === undefined && !this.#isExplored) {
      this.#explore();
      set = site.anySet(index, to, this.#reaching);
    }
    if (set === undefined) this.unclear.add(site);
    return Boolean(set);
  }

  /** When the steps ran out on the first deployments of the list, gives as many again to those
   * that run least, so that one that is hard to search takes nothing from those that are not. */
  #explore(): void {
    this.#isExplored = true;
    const again = { left: STEPS };
    const sites = [...new Set(this.#listed.map(({ site }) => site))];
    for (const site of sites.sort((a, b) => a.shelves.length - b.shelves.length)) {
      for (const { index, closing } of site.closable()) {
        closing.forEach((closes, to) => { if (closes === 1) site.anySet(index, to, again); });
      }
    }
  }
}

/** The next exposure that a set of upgrades closes, with the fewest upgrades that do. */
function nextSet(draft: Draft, search: Search): { site: Site; moves: Move[] } | null {
  for (let next = search.rest.next(); !next.done; next = search.rest.next()) {
    const entry = next.value;
    const { site, index } = entry;
    if (site.moved[index] !== -1) continue;
    if (draft.left <= 0 && !draft.moving.has(site.shelves[index]!)) continue;
    const targets = allNewer(site.shelves[index]!, site.running[index]!).toReversed()
      .filter((to) => entry.hazard.covers[to] === 0 && search.reaches(site, index, to));
    const own = { left: Math.min(search.fitting.left, STEPS_FOR_ONE) };
    const given = own.left;
    // Whether there is any set at all is the shorter question, and mostly the answer is no.
    const some = (most: number): Move[] | null => {
      for (const to of targets) {
        const moves = site.complete(index, to, most, oldestFirst, own, draft.affords);
        if (moves) return moves;
      }
      return null;
    };
    let found = targets.length > 0 ? some(site.shelves.length) : null;
    for (let most = 2; found && most < found.length; most += 1) found = some(most) ?? found;
    search.fitting.left -= given - own.left;
    if (found) return { site, moves: found };
    if (targets.length > 0 && own.left <= 0) search.unclear.add(site);
  }
  return null;
}

const oldestFirst: Choices = (shelf, running) => allNewer(shelf, running).toReversed();

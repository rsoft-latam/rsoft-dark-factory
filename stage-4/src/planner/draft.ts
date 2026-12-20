import { allNewer, isAccepted, isOpen } from './catalog.ts';
import type { Catalogue, Shelf } from './catalog.ts';
import { Site } from './site.ts';
import type { Effort, Move } from './site.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** The steps that the searches for sets may take in one plan. Generated quarters need a few
 * hundred; only requirements made to be difficult come near. */
export const STEPS = 5_000;

/** A plan being made: counts the slots its upgrades take (stage 2, Plans) and knows what is
 * moved on every deployment, so that rule 3 can be asked of any further move. */
export class Draft {
  readonly upgrades: Upgrade[] = [];
  readonly slots: number;
  readonly #catalogue: Catalogue;
  readonly #sites = new Map<string, Site>();
  /** The releases moved to whose slot other deployments share, by package. */
  readonly moving = new Map<Shelf, Set<number>>();
  #taken = 0;

  constructor(input: PlanInput, catalogue: Catalogue) {
    this.slots = input.slots;
    this.#catalogue = catalogue;
    // Rule 4 does not count an exposure accepted on the plan's day.
    for (const exposure of input.exposures) {
      if (!isAccepted(exposure, input.day)) continue;
      const { accepted } = this.site(input.deployments.get(exposure.deployment_id)!);
      const known = accepted.get(exposure.package);
      if (known) known.add(exposure.advisory_id);
      else accepted.set(exposure.package, new Set([exposure.advisory_id]));
    }
  }

  get left(): number {
    return this.slots - this.#taken;
  }

  site(deployment: PlanDeployment): Site {
    let site = this.#sites.get(deployment.deployment_id);
    if (!site) {
      site = new Site(deployment, this.#catalogue);
      this.#sites.set(deployment.deployment_id, site);
    }
    return site;
  }

  /** The slots that these moves of one deployment would take beyond those taken. */
  cost(moves: readonly Move[]): number {
    let cost = 0;
    for (const { shelf, to } of moves) {
      if (!shelf.shared || !this.moving.get(shelf)?.has(to)) cost += 1;
    }
    return cost;
  }

  readonly affords = (moves: readonly Move[]): boolean => this.cost(moves) <= this.left;

  /** Makes the moves, which must be allowed together and not cost too much. */
  add(site: Site, moves: readonly Move[]): void {
    this.#taken += this.cost(moves);
    for (const { shelf, to } of moves) {
      site.move(site.indexOf(shelf.name), to);
      if (shelf.shared) {
        const moving = this.moving.get(shelf);
        if (moving) moving.add(to);
        else this.moving.set(shelf, new Set([to]));
      }
      this.upgrades.push({
        deployment_id: site.deployment.deployment_id,
        package: shelf.name,
        version: shelf.releases[to]!.version,
      });
    }
  }

  /** Rule 4: while a slot is left, closes whatever a set of upgrades of one deployment can still
   * close. Single upgrades come first, for every deployment: they need no search. Then sets,
   * the deployments that run least first, so that one that is hard to search takes nothing from
   * those that are not. What steps run out for today is searched on with the next plan.
   *
   * One pass is enough: what was not possible or too dear for a deployment stays so, because
   * later upgrades use up at least the slots they save it. */
  fill(input: PlanInput, steps = STEPS): void {
    const open = [...input.deployments.values()]
      .filter((deployment) => isOpen(deployment, input.day))
      .map((deployment) => this.site(deployment));
    for (const site of open) {
      if (this.left <= 0) return;
      for (const { index, closing } of site.closable()) {
        const shelf = site.shelves[index]!;
        const singles = site.singles(index).filter((to) => closing[to] === 1);
        const joins = singles.findLast((to) => this.cost([{ shelf, to }]) === 0);
        const to = joins ?? singles.at(-1);
        if (to !== undefined && this.affords([{ shelf, to }])) this.add(site, [{ shelf, to }]);
      }
    }
    const effort = { left: steps };
    let unclear = 0;
    for (const site of open.sort((a, b) => a.shelves.length - b.shelves.length)) {
      if (this.left <= 0) break;
      if (!this.#fillSets(site, effort)) unclear += 1;
    }
    report(input.day, unclear);
  }

  /** False when the steps did not suffice to tell whether there is another set. */
  #fillSets(site: Site, effort: Effort): boolean {
    let isClear = true;
    for (const { index, closing } of site.closable()) {
      const reachable: number[] = [];
      let moves: readonly Move[] | null = null;
      for (const to of allNewer(site.shelves[index]!, site.running[index]!)) {
        if (closing[to] === 0 || moves) continue;
        const set = site.anySet(index, to, effort);
        if (set === undefined) isClear = false;
        if (!set) continue;
        if (site.count === 0 && this.affords(set)) moves = set;
        else reachable.push(to);
      }
      for (const to of reachable) {
        moves ??= site.complete(index, to, site.shelves.length, allNewer, effort, this.affords);
      }
      if (moves) this.add(site, moves);
      if (effort.left <= 0) isClear = false;
    }
    return isClear;
  }
}

/** Says in the log when rule 4 could not be shown to the end. */
export function report(day: number, deployments: number): void {
  if (deployments === 0) return;
  console.log(`plan for day ${day}: the search for rule 4 was cut off for ${deployments} deployments`);
}

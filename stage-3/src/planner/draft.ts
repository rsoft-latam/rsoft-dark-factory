import { isOpen } from './catalog.ts';
import type { Catalogue, Shelf } from './catalog.ts';
import { Effort, Site, allNewer } from './site.ts';
import type { Move } from './site.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** The steps the searches of one plan may take together. Generated quarters need a few
 * hundred; only requirements made to be difficult come near. */
const STEPS = 30_000;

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

  constructor(slots: number, catalogue: Catalogue) {
    this.slots = slots;
    this.#catalogue = catalogue;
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
   * close, with few upgrades where it can. One pass is enough: what was not possible or too dear for
   * a deployment stays so, because later upgrades use up at least the slots they save it. */
  fill(input: PlanInput): void {
    const effort = new Effort(STEPS);
    for (const deployment of input.deployments.values()) {
      if (this.left <= 0) break;
      if (!isOpen(deployment, input.day)) continue;
      const site = this.site(deployment);
      for (const { index, closing } of site.closable()) {
        if (this.left <= 0) break;
        if (site.moved[index] !== -1) continue;
        const moves = this.#close(site, index, closing, effort);
        if (moves) this.add(site, moves);
      }
    }
    effort.report(input.day);
  }

  #close(site: Site, index: number, closing: Uint8Array, effort: Effort): Move[] | null {
    const targets: number[] = [];
    for (const to of site.reachable(index, effort).toReversed()) {
      if (closing[to] === 0) continue;
      const set = site.anySet(index, to, effort);
      if (set && site.count === 0 && this.affords(set)) return [...set];
      targets.push(to);
    }
    for (const to of targets) {
      const moves = site.complete(index, to, site.shelves.length, allNewer, effort, this.affords);
      if (moves) return moves;
    }
    return null;
  }
}

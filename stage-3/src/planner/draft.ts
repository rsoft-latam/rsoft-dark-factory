import type { PackageKey } from '../versions/index.ts';
import { isOpen } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { Effort, Site, allNewer } from './site.ts';
import type { Move } from './site.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** The steps the searches of one plan may take together. */
export const STEPS = 150_000;

/** A plan being made: counts the slots its upgrades take (stage 2, Plans) and knows what is
 * moved on every deployment, so that rule 3 can be asked of any further move. */
export class Draft {
  readonly upgrades: Upgrade[] = [];
  readonly slots: number;
  readonly #shelves: ReadonlyMap<PackageKey, Shelf>;
  readonly #sites = new Map<string, Site>();
  /** The releases moved to whose slot other deployments share, by package. */
  readonly moving = new Map<Shelf, Set<number>>();
  #taken = 0;

  constructor(slots: number, shelves: ReadonlyMap<PackageKey, Shelf>) {
    this.slots = slots;
    this.#shelves = shelves;
  }

  get left(): number {
    return this.slots - this.#taken;
  }

  site(deployment: PlanDeployment): Site {
    let site = this.#sites.get(deployment.deployment_id);
    if (!site) {
      site = new Site(deployment, this.#shelves);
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
      if (this.left <= 0) return;
      if (!isOpen(deployment, input.day)) continue;
      const site = this.site(deployment);
      for (const { index, closing } of site.closable()) {
        if (this.left <= 0) return;
        if (site.moved[index] !== -1) continue;
        const moves = this.#close(site, index, closing, effort);
        if (moves) this.add(site, moves);
      }
    }
    if (effort.isSpent) {
      console.log(`plan for day ${input.day}: the search for rule 4 was cut off after ${STEPS} steps`);
    }
  }

  #close(site: Site, index: number, closing: Uint8Array, effort: Effort): Move[] | null {
    const targets = allNewer(site.shelves[index]!, site.running[index]!).filter((at) => closing[at] === 1);
    for (const most of [1, 2, 3, 30]) {
      for (const to of targets) {
        const moves = site.complete(index, to, most, allNewer, effort, this.affords);
        if (moves) return moves;
      }
    }
    return null;
  }
}

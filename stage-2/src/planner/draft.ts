import { closers, isOpen } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** A plan being made: counts the slots its upgrades take (stage 2, Plans) and refuses what
 * would take more, or a second upgrade of one package on one deployment. */
export class Draft {
  readonly upgrades: Upgrade[] = [];
  readonly #slots: number;
  #taken = 0;
  /** By package, what is done: deployments, and the releases moved to that share their slot. */
  readonly #done = new Map<string, Set<string>>();
  readonly #moving = new Map<string, Set<number>>();

  constructor(slots: number) {
    this.#slots = slots;
  }

  get isFull(): boolean {
    return this.#taken >= this.#slots;
  }

  has(deployment: PlanDeployment, shelf: Shelf): boolean {
    return this.#done.get(shelf.name)?.has(deployment.deployment_id) ?? false;
  }

  /** Adds the upgrade to the release at `target`, if it is not too much. */
  add(deployment: PlanDeployment, shelf: Shelf, target: number): void {
    if (this.has(deployment, shelf)) return;
    let moving = this.#moving.get(shelf.name);
    if (!shelf.shared || !moving?.has(target)) {
      if (this.isFull) return;
      this.#taken += 1;
      if (!moving) this.#moving.set(shelf.name, moving = new Set());
      moving.add(target);
    }
    let done = this.#done.get(shelf.name);
    if (!done) this.#done.set(shelf.name, done = new Set());
    done.add(deployment.deployment_id);
    this.upgrades.push({
      deployment_id: deployment.deployment_id,
      package: shelf.name,
      version: shelf.releases[target]!.version,
    });
  }

  /** Rule 4: while a slot is left, closes whatever can still be closed. Joins an upgrade the
   * plan already makes where that closes something, and else takes the newest that does. */
  fill(input: PlanInput, shelves: ReadonlyMap<string, Shelf>): void {
    for (const deployment of input.deployments.values()) {
      if (!isOpen(deployment, input.day)) continue;
      for (const [name, version] of deployment.packages) {
        if (this.isFull) return;
        const shelf = shelves.get(name)!;
        if (shelf.hazards.length === 0 || this.has(deployment, shelf)) continue;
        const closing = closers(shelf, shelf.position.get(version)!);
        let target = closing.lastIndexOf(1);
        if (target < 0) continue;
        if (shelf.shared) {
          for (const at of this.#moving.get(name) ?? []) if (closing[at] === 1) target = at;
        }
        this.add(deployment, shelf, target);
      }
    }
  }
}

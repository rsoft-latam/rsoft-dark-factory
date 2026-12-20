/** The exposures that are open now, kept in step with every change (section 9). */
import type { Deployment, Exposure } from "./model.ts";
import { compareText, lowerBound } from "./order.ts";

/** The day by which an exposure that opens on `openedDay` must be fixed. */
export function fixByDay(openedDay: number, severity: number): number {
  if (severity >= 90) return openedDay + 7;
  if (severity >= 70) return openedDay + 30;
  if (severity >= 40) return openedDay + 90;
  return openedDay + 180;
}

/** Told of every exposure that comes or goes. A new version alone is neither. */
export interface ExposureWatcher {
  came(exposure: Exposure): void;
  went(exposure: Exposure): void;
}

/** The open exposures of every deployment. */
export class ExposureBook {
  /** In deployment order, and each list in advisory order. */
  readonly #byDeployment: Map<string, Exposure[]>;
  /** All of them in one list, until any changes. */
  #all: readonly Exposure[] | null = null;
  /** The day after which some acceptance in the list is over. */
  #allRightUntil = 0;
  readonly #watcher: ExposureWatcher;

  /** For the deployments with these ids, given in order. */
  constructor(deploymentIds: readonly string[], watcher: ExposureWatcher) {
    this.#watcher = watcher;
    this.#byDeployment = new Map(deploymentIds.map((id) => [id, []]));
  }

  /** The open exposures of a deployment, in advisory order. An acceptance may be over. */
  of(deploymentId: string): readonly Exposure[] {
    return this.#byDeployment.get(deploymentId)!;
  }

  /** Every open exposure, in deployment order and then advisory order, as it is on the day. */
  all(day: number): readonly Exposure[] {
    if (!this.#all) {
      this.#all = ([] as Exposure[]).concat(...this.#byDeployment.values());
      this.#allRightUntil = this.#all.reduce(
        (earliest, one) => Math.min(earliest, one.accepted_until ?? earliest),
        Number.POSITIVE_INFINITY,
      );
    }
    if (day <= this.#allRightUntil) return this.#all;
    return this.#all.map((one) => acceptedOn(day, one));
  }

  find(deploymentId: string, advisoryId: string): Exposure | undefined {
    return this.#find(deploymentId, advisoryId).known;
  }

  /** Puts an exposure in its place. */
  add(exposure: Exposure): void {
    const { open, place } = this.#find(exposure.deployment_id, exposure.advisory_id);
    open.splice(place, 0, exposure);
    this.#all = null;
    this.#watcher.came(exposure);
  }

  remove(exposure: Exposure): void {
    const { open, place } = this.#find(exposure.deployment_id, exposure.advisory_id);
    open.splice(place, 1);
    this.#all = null;
    this.#watcher.went(exposure);
  }

  /** Puts back an exposure that was open when the state was saved, after all earlier ones. */
  restore(exposure: Exposure): void {
    this.#byDeployment.get(exposure.deployment_id)!.push(exposure);
    this.#all = null;
    this.#watcher.came(exposure);
  }

  /**
   * Goes on from a scan: `keptAt` gives the version at which an open exposure still holds, or
   * undefined when it closes. `opening` are those that hold now and did not before.
   */
  rescan(
    deployment: Deployment,
    keptAt: (exposure: Exposure) => string | undefined,
    opening: readonly Exposure[],
  ): void {
    const next: Exposure[] = [];
    for (const exposure of this.#byDeployment.get(deployment.deployment_id)!) {
      const version = keptAt(exposure);
      if (version === undefined) this.#watcher.went(exposure);
      else next.push(version === exposure.version ? exposure : { ...exposure, version });
    }
    for (const exposure of opening) {
      next.push(exposure);
      this.#watcher.came(exposure);
    }
    if (opening.length > 0) next.sort((a, b) => compareText(a.advisory_id, b.advisory_id));
    this.#byDeployment.set(deployment.deployment_id, next);
    this.#all = null;
  }

  /** Puts other exposures, in advisory order, in the place of all those of a deployment. */
  replace(deploymentId: string, exposures: readonly Exposure[]): void {
    for (const exposure of this.of(deploymentId)) this.#watcher.went(exposure);
    this.#byDeployment.set(deploymentId, [...exposures]);
    this.#all = null;
    for (const exposure of exposures) this.#watcher.came(exposure);
  }

  /** The deployment's list, the exposure's place in it, and the exposure if it is open. */
  #find(deploymentId: string, advisoryId: string) {
    const open = this.#byDeployment.get(deploymentId)!;
    const place = lowerBound(open, advisoryId, (one, id) => compareText(one.advisory_id, id));
    const known = open[place]?.advisory_id === advisoryId ? open[place] : undefined;
    return { open, place, known };
  }
}

/** The exposure as it is on a day, when its acceptance may be over. */
export function acceptedOn(day: number, exposure: Exposure): Exposure {
  const { accepted_until } = exposure;
  if (accepted_until === null || accepted_until >= day) return exposure;
  return { ...exposure, accepted_until: null };
}

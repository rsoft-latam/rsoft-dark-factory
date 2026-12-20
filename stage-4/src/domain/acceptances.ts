/** The risks teams have accepted (stage 4, "Accepted risk"). Their days are never in the past. */

export interface Acceptance {
  readonly deployment_id: string;
  readonly advisory_id: string;
  readonly from: number;
  readonly until: number;
}

export class Acceptances {
  /** In the order they were made. */
  readonly all: Acceptance[] = [];
  readonly #byExposure = new Map<string, Acceptance[]>();

  add(acceptance: Acceptance): void {
    this.all.push(acceptance);
    const key = keyOf(acceptance.deployment_id, acceptance.advisory_id);
    const known = this.#byExposure.get(key);
    if (known) known.push(acceptance);
    else this.#byExposure.set(key, [acceptance]);
  }

  of(deploymentId: string, advisoryId: string): readonly Acceptance[] {
    return this.#byExposure.get(keyOf(deploymentId, advisoryId)) ?? [];
  }

  /** The highest `until` among the acceptances that cover the day, or null. */
  untilOn(deploymentId: string, advisoryId: string, day: number): number | null {
    let highest: number | null = null;
    if (this.all.length === 0) return highest;
    for (const { from, until } of this.of(deploymentId, advisoryId)) {
      if (from <= day && day <= until && until > (highest ?? -1)) highest = until;
    }
    return highest;
  }
}

/** `/` is in neither id. */
function keyOf(deploymentId: string, advisoryId: string): string {
  return `${deploymentId}/${advisoryId}`;
}

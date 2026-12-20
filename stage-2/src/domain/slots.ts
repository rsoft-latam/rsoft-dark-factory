/** How many slots a plan's upgrades take (stage 2, "Plans"). */
import { ecosystemOf } from "../versions/index.ts";
import type { Upgrade } from "./model.ts";

/** Upgrades to one version share a slot, except in `plain`. Versions are as released. */
export function slotsTaken(upgrades: readonly Upgrade[]): number {
  let alone = 0;
  const shared = new Set<string>();
  for (const { package: key, version } of upgrades) {
    if (ecosystemOf(key) === "plain") alone += 1;
    else shared.add(`${key} ${version}`);
  }
  return alone + shared.size;
}

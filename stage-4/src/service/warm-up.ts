/**
 * Node runs code slowly until it has run it a number of times, and a burst of plans right after
 * the start has no time for that. So the service first plans for a made-up fleet. The fleet is
 * made here and dropped here: it has no journal, and nothing of it reaches the real state.
 */
import type { Command } from "../domain/commands.ts";
import { decide } from "../domain/decide.ts";
import { applyEffect } from "../domain/effects.ts";
import { Fleet } from "../domain/fleet.ts";
import type { Requirement } from "../domain/model.ts";
import type { Planner } from "../domain/planning.ts";
import { Planning } from "../domain/planning.ts";
import { ECOSYSTEMS, packageKey } from "../versions/index.ts";

const DEPLOYMENTS = 100;
const PACKAGES = 30;
const VERSIONS = 20;
const ADVISORIES = 300;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const SLOTS = [12, 1_000];

/** Plays days of scans and plans with each planner until the time is over. */
export function warmUp(planners: readonly Planner[], milliseconds: number): void {
  const fleet = new Fleet(
    ["team"],
    Array.from({ length: DEPLOYMENTS }, (_, i) => ({
      deployment_id: `deployment-${i}`,
      team_id: "team",
      criticality: 1 + (i % 5),
      windows: i % 2 ? EVERY_DAY : [i % 7, (i + 3) % 7],
    })),
  );
  const plannings = planners.map((planner) => new Planning(planner));
  const carryOut = (command: Command, planning = plannings[0]!) =>
    applyEffect(fleet, decide(fleet, command, planning));

  publish(carryOut);
  const end = performance.now() + milliseconds;
  for (let day = 1; performance.now() < end; day += plannings.length) {
    plannings.forEach((planning, i) => {
      carryOut(scan(day + i, day % DEPLOYMENTS));
      carryOut({ type: "plan", slots: SLOTS[(day >> 1) % 2]!, day: day + i }, planning);
    });
  }
}

/** The packages take turns in the ecosystems; `1.2.0` is a version in each of them. */
function nameOf(p: number) {
  return packageKey(ECOSYSTEMS[p % ECOSYSTEMS.length]!, `package-${p}`);
}

/** Each package requires the next one of its ecosystem, but only as many as form a chain. */
function requiresOf(p: number): Requirement[] {
  const next = p + ECOSYSTEMS.length;
  if (next >= PACKAGES) return [];
  return [{ package: nameOf(next), range: { introduced: "1.0.0", fixed: null } }];
}

function publish(carryOut: (command: Command) => void): void {
  for (let p = 0; p < PACKAGES; p++) {
    for (let v = 0; v < VERSIONS; v++) {
      carryOut({ type: "release", package: nameOf(p), version: `1.${v}.0`, requires: requiresOf(p), day: 0 });
    }
  }
  for (let d = 0; d < DEPLOYMENTS; d++) carryOut(scan(0, d));
  for (let a = 0; a < ADVISORIES; a++) {
    const fixed = `1.${1 + (a % (VERSIONS - 1))}.0`;
    carryOut({
      type: "advisory",
      advisory_id: `advisory-${a}`,
      package: nameOf(a % PACKAGES),
      ranges: [{ introduced: null, fixed }, { introduced: "2.0.0", fixed: null }],
      severity: a % 101,
      likelihood: (a * 7) % 1_001,
      day: 0,
    });
    if (a % 10 === 0) carryOut({ type: "exploited", advisory_id: `advisory-${a}`, since: 0, day: 0 });
  }
}

/** A deployment that runs every package, at versions that differ from day to day. */
function scan(day: number, deployment: number): Command {
  const packages = Array.from({ length: PACKAGES }, (_, p) => ({
    package: nameOf(p),
    version: `1.${(day + deployment + p) % (VERSIONS >> 1)}.0`,
  }));
  return { type: "scan", deployment_id: `deployment-${deployment}`, packages, day };
}

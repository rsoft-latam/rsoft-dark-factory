import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  advise, change, exploit, exposures, plan, release, reset, scan, summary, type DeploymentSeed,
} from './client.ts';
import { Model, type Range, older } from './model.ts';

/** Repeatable numbers: a failing seed fails again. */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * below);
  };
}

async function quarter(seed: number, days: number): Promise<void> {
  const below = random(seed);
  const pick = <T>(list: T[]): T => list[below(list.length)];
  const windows = (): number[] => [0, 1, 2, 3, 4, 5, 6].filter(() => below(3) === 0);
  const nonEmpty = (w: number[]): number[] => (w.length ? w : [below(7)]);

  const seeds: DeploymentSeed[] = Array.from({ length: 12 }, (_, i) => ({
    deployment_id: `d${i}`, team_id: pick(['t1', 't2']), criticality: 1 + below(5), windows: nonEmpty(windows()),
  }));
  await reset({ deployments: seeds });
  const model = new Model(seeds.map((s) => ({ ...s, runs: new Map<string, string>() })));
  const packages = Array.from({ length: 6 }, (_, i) => `lib${i}`);
  const version = (): string => `${below(3)}.${below(12)}.${below(3)}`;

  const releaseOne = async (name: string, day: number): Promise<void> => {
    const known = model.releases.get(name) ?? [];
    const next = version();
    if (known.includes(next)) return;
    await release(name, next, day);
    model.releases.set(name, [...known, next]);
    model.settle(day);
  };
  const scanOne = async (index: number, day: number): Promise<void> => {
    const d = model.deployments[index];
    await scan(d.deployment_id, day, Object.fromEntries(d.runs));
    model.settle(day);
  };
  const compare = async (about: string): Promise<void> => {
    assert.deepEqual(await exposures('?limit=500'), model.list(), about);
    assert.deepEqual(await summary(), model.summary(), about);
  };

  for (const name of packages) for (let i = 0; i < 5; i++) await releaseOne(name, 0);
  for (const [i, d] of model.deployments.entries()) {
    for (const name of packages) if (below(3) > 0) d.runs.set(name, pick(model.releases.get(name) as string[]));
    await scanOne(i, 0);
  }

  for (let day = 0; day < days; day++) {
    const about = `seed ${seed}, day ${day}`;
    if (below(2) === 0) await releaseOne(pick(packages), day);
    if (below(2) === 0) {
      const ranges: Range[] = Array.from({ length: 1 + below(2) }, () => {
        const [a, b] = [version(), version()];
        if (a === b) return { introduced: a, fixed: null };
        const range = older(a, b) ? { introduced: a, fixed: b } : { introduced: b, fixed: a };
        return below(4) === 0 ? { ...range, introduced: null } : range;
      });
      const advisory = { package: pick(packages), ranges, severity: below(101) };
      const advisory_id = `A${model.advisories.length}`;
      await advise(advisory_id, { ...advisory, likelihood: below(1001), day });
      model.advisories.push({ ...advisory, advisory_id, exploited_day: null });
      model.settle(day);
    }
    const quiet = model.advisories.filter((a) => a.exploited_day === null);
    if (quiet.length > 0 && below(5) === 0) {
      const advisory = pick(quiet);
      await exploit(advisory.advisory_id, day);
      advisory.exploited_day = day;
      model.settle(day);
    }
    if (below(6) === 0) {
      const d = pick(model.deployments);
      [d.criticality, d.windows] = [1 + below(5), nonEmpty(windows())];
      await change(d.deployment_id, { day, criticality: d.criticality, windows: d.windows });
      model.settle(day);
    }
    await compare(`${about}, before the plan`);

    const slots = below(6);
    const upgrades = await plan(day, slots);
    model.settle(day);
    assert.deepEqual(model.faults(day, slots, upgrades), [], `${about}: plan of ${slots} slots ${JSON.stringify(upgrades)}`);

    // The teams carry out most of the plan; now and then one deploys something of its own.
    const touched = new Set<number>();
    for (const u of upgrades) {
      if (below(8) === 0) continue;
      const index = model.deployments.findIndex((d) => d.deployment_id === u.deployment_id);
      model.deployments[index].runs.set(u.package, u.version);
      touched.add(index);
    }
    if (below(4) === 0) {
      const index = below(model.deployments.length);
      const name = pick(packages);
      if (below(4) === 0) model.deployments[index].runs.delete(name);
      else model.deployments[index].runs.set(name, pick(model.releases.get(name) as string[]));
      touched.add(index);
    }
    for (const index of touched) await scanOne(index, day);
    if (touched.size > 0) await compare(`${about}, after the scans`);
  }
}

export default function (): void {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    test(`seed ${seed}: exposures, summary and every plan agree with the model`, () => quarter(seed, 60));
  }
}

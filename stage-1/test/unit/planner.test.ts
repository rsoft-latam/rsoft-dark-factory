import assert from 'node:assert/strict';
import { test } from 'node:test';

import { plan, quickPlan } from '../../src/planner/index.ts';
import { startingPlan } from '../../src/planner/starting.ts';
import type {
  PlanAdvisory, PlanDeployment, PlanExposure, PlanInput, PlanRelease, Upgrade,
} from '../../src/planner/types.ts';
import { compareVersions, inRanges } from '../../src/version.ts';
import type { Range } from '../../src/version.ts';

const daysToFix = (severity: number): number =>
  (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);

/** A small fixed-seed generator (mulberry32): the cases are the same on every run. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

interface Told {
  day: number; slots: number;
  releases: Record<string, string[]>;
  advisories: (Partial<PlanAdvisory> & { advisory_id: string; package: string; ranges: Range[] })[];
  deployments: { id: string; criticality?: number; windows?: number[]; runs: Record<string, string> }[];
}

function input(told: Told): PlanInput {
  const releases = new Map<string, PlanRelease[]>(Object.entries(told.releases).map(([name, versions]) =>
    [name, [...versions].sort(compareVersions).map((version) => ({ version, day: 0 }))]));
  const advisories = new Map<string, PlanAdvisory>(told.advisories.map((a) => [a.advisory_id, {
    severity: 50, likelihood: 50, published_day: 0, exploited_day: null, ...a,
  }]));
  const deployments = new Map<string, PlanDeployment>(told.deployments.map((d) => [d.id, {
    deployment_id: d.id, team_id: 't1', criticality: d.criticality ?? 3,
    windows: d.windows ?? [0, 1, 2, 3, 4, 5, 6],
    packages: new Map(Object.entries(d.runs)), last_scan_day: 0,
  }]));
  const exposures: PlanExposure[] = [];
  for (const d of deployments.values()) {
    for (const a of advisories.values()) {
      const version = d.packages.get(a.package);
      if (version === undefined || !inRanges(version, a.ranges)) continue;
      exposures.push({
        deployment_id: d.deployment_id, advisory_id: a.advisory_id, package: a.package, version,
        opened_day: a.published_day, fix_by: a.published_day + daysToFix(a.severity),
      });
    }
  }
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  exposures.sort((a, b) => order(a.deployment_id, b.deployment_id) || order(a.advisory_id, b.advisory_id));
  return { day: told.day, slots: told.slots, state: {}, releases, advisories, deployments, exposures, pastPlans: [] };
}

/** Rules 3 and 4 of spec §1, checked from the words of the specification. */
function keepsTheRules(told: PlanInput, upgrades: readonly Upgrade[]): void {
  assert.ok(upgrades.length <= told.slots, 'more upgrades than slots');
  const done = new Set<string>();
  for (const { deployment_id, package: name, version } of upgrades) {
    const deployment = told.deployments.get(deployment_id);
    assert.ok(deployment, 'a known deployment');
    assert.ok(deployment.windows.includes(told.day % 7), 'inside its windows');
    const running = deployment.packages.get(name);
    assert.ok(running !== undefined, 'a package it runs');
    assert.ok(told.releases.get(name)?.some((release) => release.version === version), 'a released version');
    assert.ok(compareVersions(version, running) > 0, 'newer than the one it runs');
    const pair = JSON.stringify([deployment_id, name]);
    assert.ok(!done.has(pair), 'once per deployment and package');
    done.add(pair);
  }
  if (upgrades.length === told.slots) return;
  for (const { deployment_id, advisory_id, package: name, version } of told.exposures) {
    if (done.has(JSON.stringify([deployment_id, name]))) continue;
    if (!told.deployments.get(deployment_id)!.windows.includes(told.day % 7)) continue;
    const closes = told.releases.get(name)!.some((release) => compareVersions(release.version, version) > 0
      && !inRanges(release.version, told.advisories.get(advisory_id)!.ranges));
    assert.ok(!closes, `a slot is free while ${deployment_id} ${advisory_id} could be closed`);
  }
}

const below = (fixed: string): Range[] => [{ introduced: null, fixed }];

test('rules 3 and 4 hold on random fleets, for every policy, and the input is left alone', () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = random(seed);
    const names = Array.from({ length: 1 + next(5) }, (_, i) => ['constructor', 'a-b', 'a', 'z0', '0'][i]!);
    const version = (): string => `${next(3)}.${next(4)}.${next(12)}`;
    const releases = Object.fromEntries(names.map((name) =>
      [name, [...new Set(Array.from({ length: 1 + next(9) }, version))]]));
    const told = input({
      day: next(200),
      slots: [0, 1, 3, 10, 1000][next(5)]!,
      releases,
      advisories: Array.from({ length: next(14) }, (_, i) => {
        const ranges = Array.from({ length: 1 + next(3) }, (): Range => {
          const ends = [version(), version()].sort(compareVersions);
          const introduced = next(4) === 0 ? null : ends[0]!;
          const fixed = next(4) === 0 || ends[0] === ends[1] ? null : ends[1]!;
          return { introduced, fixed };
        });
        const severity = next(101);
        return {
          advisory_id: `A${i}`, package: names[next(names.length)]!, ranges, severity,
          likelihood: [0, 1000, next(1001)][next(3)]!, published_day: 0,
          exploited_day: next(4) === 0 ? 0 : null,
        };
      }),
      deployments: Array.from({ length: next(9) }, (_, i) => ({
        id: `d${i}`,
        criticality: 1 + next(5),
        windows: next(3) === 0 ? [next(7)] : [0, 1, 2, 3, 4, 5, 6],
        runs: Object.fromEntries(names.filter(() => next(3) > 0).map((name) =>
          [name, releases[name]![next(releases[name]!.length)]!])),
      })),
    });
    const before = structuredClone(told);
    const upgrades = plan(told);
    keepsTheRules(told, upgrades);
    keepsTheRules(told, startingPlan(told));
    assert.deepEqual(told, before, 'the input is not changed');
    assert.deepEqual(plan(told), upgrades, 'the same input gives the same plan');
    // The quick plan keeps its ranking while the state is the same: ask about a whole week.
    for (let ahead = 0; ahead < 7; ahead += 1) {
      const later = { ...told, day: told.day + ahead, slots: next(12) };
      keepsTheRules(later, quickPlan(later));
    }
  }
});

test('rule 4: an exposure is closed even when a newer release only trades it for a worse one', () => {
  const told = input({
    day: 0, slots: 5,
    releases: { a: ['1.0.0', '1.1.0'] },
    advisories: [
      { advisory_id: 'mild', package: 'a', ranges: below('1.1.0'), severity: 1 },
      { advisory_id: 'bad', package: 'a', ranges: [{ introduced: '1.1.0', fixed: null }], severity: 100 },
    ],
    deployments: [{ id: 'd1', runs: { a: '1.0.0' } }],
  });
  assert.deepEqual(plan(told), [{ deployment_id: 'd1', package: 'a', version: '1.1.0' }]);
});

test('the quick plan sees a new state', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { a: ['1.0.0', '1.1.0'] },
    advisories: [{ advisory_id: 'A1', package: 'a', ranges: below('1.1.0') }],
    deployments: [{ id: 'd1', runs: { a: '1.0.0' } }],
  });
  assert.equal(quickPlan(told).length, 1);
  assert.equal(quickPlan({ ...told, day: 1 }).length, 1);
  const upgraded = new Map([...told.deployments].map(([id, deployment]) =>
    [id, { ...deployment, packages: new Map([['a', '1.1.0']]) }]));
  assert.deepEqual(quickPlan({ ...told, state: {}, deployments: upgraded, exposures: [] }), []);
});

test('a quick plan ranked for an older state keeps the rules of the state as it is', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const next = random(seed);
    const versions = ['1.0.0', '1.1.0', '1.2.0', '2.0.0'];
    const releases = { a: versions, b: versions, c: versions };
    const advisories = Array.from({ length: 8 }, (_, i) => ({
      advisory_id: `A${i}`, package: 'abc'[next(3)]!, severity: next(101),
      ranges: [{ introduced: null, fixed: versions[1 + next(3)]! }],
    }));
    const fleet = new Map<string, PlanDeployment>();
    // As in the service, the fleet's map stays the same object while what it holds changes.
    for (let step = 0; step < 40; step += 1) {
      const told = input({
        day: step, slots: [1, 4, 40][next(3)]!, releases, advisories,
        deployments: Array.from({ length: 6 }, (_, i) => ({
          id: `d${i}`,
          windows: next(2) === 0 ? [next(7)] : [0, 1, 2, 3, 4, 5, 6],
          runs: Object.fromEntries(['a', 'b', 'c'].filter(() => next(4) > 0)
            .map((name) => [name, versions[next(4)]!])),
        })),
      });
      for (const [id, deployment] of told.deployments) fleet.set(id, deployment);
      for (let again = 0; again <= next(3); again += 1) {
        const now = { ...told, day: step + again, deployments: fleet };
        keepsTheRules(now, quickPlan(now));
      }
    }
  }
});

test('one upgrade goes to a release that closes every exposure of the package', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { a: ['1.0.0', '1.1.0', '1.2.0'] },
    advisories: [
      { advisory_id: 'A1', package: 'a', ranges: below('1.1.0') },
      { advisory_id: 'A2', package: 'a', ranges: below('1.2.0') },
    ],
    deployments: [{ id: 'd1', runs: { a: '1.0.0' } }],
  });
  assert.equal(plan(told)[0]?.version, '1.2.0');
});

test('the only slot goes to the deployment whose window does not come back tomorrow', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { a: ['1.0.0', '1.1.0'] },
    advisories: [{ advisory_id: 'A1', package: 'a', ranges: below('1.1.0') }],
    deployments: [
      { id: 'd1', criticality: 4, runs: { a: '1.0.0' } },
      { id: 'd2', criticality: 3, windows: [0], runs: { a: '1.0.0' } },
    ],
  });
  assert.deepEqual(plan(told).map((upgrade) => upgrade.deployment_id), ['d2']);
  assert.deepEqual(startingPlan(told).map((upgrade) => upgrade.deployment_id), ['d1']);
});

test('the starting policy: weight first, then ids by code unit, and the oldest closing release', () => {
  const told = input({
    day: 3, slots: 3,
    releases: { a: ['1.9.0', '1.10.0', '2.0.0'] },
    advisories: [
      { advisory_id: 'A1', package: 'a', ranges: below('1.10.0'), severity: 50 },
      { advisory_id: 'A2', package: 'a', ranges: below('2.0.0'), severity: 40 },
    ],
    deployments: [
      { id: 'b', runs: { a: '1.9.0' } }, { id: 'B', runs: { a: '1.9.0' } },
      { id: 'a', criticality: 1, runs: { a: '1.9.0' } }, { id: 'c', criticality: 5, runs: { a: '1.10.0' } },
    ],
  });
  assert.deepEqual(startingPlan(told), [
    { deployment_id: 'c', package: 'a', version: '2.0.0' },
    { deployment_id: 'B', package: 'a', version: '1.10.0' },
    { deployment_id: 'b', package: 'a', version: '1.10.0' },
  ]);
});

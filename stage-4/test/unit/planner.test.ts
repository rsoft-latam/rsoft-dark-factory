import assert from 'node:assert/strict';
import { test } from 'node:test';

import { catalogue } from '../../src/planner/catalog.ts';
import { plan, quickPlan } from '../../src/planner/index.ts';
import { outcomesOf } from '../../src/planner/outcomes.ts';
import { startingPlan } from '../../src/planner/starting.ts';
import type {
  PlanAdvisory, PlanDeployment, PlanExposure, PlanInput, PlanRelease, Requirement, Upgrade,
} from '../../src/planner/types.ts';
import * as versions from '../../src/versions/index.ts';
import type { Range } from '../../src/versions/index.ts';

const compareVersions = (name: string, a: string, b: string): number =>
  versions.compareVersions(versions.ecosystemOf(name), a, b);
const inRanges = (name: string, version: string, ranges: readonly Range[]): boolean =>
  versions.inRanges(versions.ecosystemOf(name), version, ranges);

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
  /** As `<package key> <version>`. */
  yanked?: string[];
  /** What a release requires, by `<package key> <version>`. */
  requires?: Record<string, Requirement[]>;
  deployments: {
    id: string; criticality?: number; windows?: number[]; runs: Record<string, string>;
    frozen?: { from: number; until: number }[];
  }[];
  /** The last accepted day, by `<deployment id> <advisory id>`. */
  accepted?: Record<string, number>;
  withdrawn?: string[];
}

function input(told: Told): PlanInput {
  const releases = new Map<string, PlanRelease[]>(Object.entries(told.releases).map(([name, versions]) =>
    [name, [...versions].sort((a, b) => compareVersions(name, a, b)).map((version) =>
      ({ version, day: 0, yanked: told.yanked?.includes(`${name} ${version}`) ?? false,
        requires: told.requires?.[`${name} ${version}`] ?? [] }))]));
  const advisories = new Map<string, PlanAdvisory>(told.advisories.map((a) => [a.advisory_id, {
    severity: 50, likelihood: 50, published_day: 0, exploited_day: null, ...a,
  }]));
  const deployments = new Map<string, PlanDeployment>(told.deployments.map((d) => [d.id, {
    deployment_id: d.id, team_id: 't1', criticality: d.criticality ?? 3,
    windows: d.windows ?? [0, 1, 2, 3, 4, 5, 6],
    packages: new Map(Object.entries(d.runs)), last_scan_day: 0, frozen: d.frozen ?? [],
    scans: [{ day: 0, received: 0, packages: new Map(Object.entries(d.runs)) }],
  }]));
  const exposures: PlanExposure[] = [];
  for (const d of deployments.values()) {
    for (const a of advisories.values()) {
      const version = d.packages.get(a.package);
      if (version === undefined || !inRanges(a.package, version, a.ranges)) continue;
      exposures.push({
        deployment_id: d.deployment_id, advisory_id: a.advisory_id, package: a.package, version,
        opened_day: a.published_day, fix_by: a.published_day + daysToFix(a.severity),
        accepted_until: told.accepted?.[`${d.deployment_id} ${a.advisory_id}`] ?? null,
      });
    }
  }
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  exposures.sort((a, b) => order(a.deployment_id, b.deployment_id) || order(a.advisory_id, b.advisory_id));
  return { day: told.day, slots: told.slots, state: {}, releases, advisories, deployments, exposures, pastPlans: [] };
}

/** The slots that upgrades take (stage 2, Plans). */
function slotsOf(upgrades: readonly Upgrade[]): number {
  const plain = upgrades.filter((upgrade) => upgrade.package.startsWith('plain/'));
  const shared = upgrades.filter((upgrade) => !upgrade.package.startsWith('plain/'));
  return plain.length + new Set(shared.map((one) => JSON.stringify([one.package, one.version]))).size;
}

/** Rules 3 and 4, checked from the words of the specification; rule 4 against every set of at
 * most `largest` upgrades. */
function keepsTheRules(told: PlanInput, upgrades: readonly Upgrade[], largest = Infinity): void {
  const mayMove = (id: string): boolean => {
    const { windows, frozen } = told.deployments.get(id)!;
    return windows.includes(told.day % 7)
      && !frozen.some(({ from, until }) => from <= told.day && told.day <= until);
  };
  assert.ok(slotsOf(upgrades) <= told.slots, 'more slots than there are');
  const done = new Set<string>();
  for (const { deployment_id, package: name, version } of upgrades) {
    const deployment = told.deployments.get(deployment_id);
    assert.ok(deployment, 'a known deployment');
    assert.ok(mayMove(deployment_id), 'inside its windows and not frozen');
    const running = deployment.packages.get(name);
    assert.ok(running !== undefined, 'a package it runs');
    const release = told.releases.get(name)?.find((one) => one.version === version);
    assert.ok(release, 'a released version');
    assert.ok(!release.yanked, 'not a yanked one');
    assert.ok(compareVersions(name, version, running) > 0, 'newer than the one it runs');
    const pair = JSON.stringify([deployment_id, name]);
    assert.ok(!done.has(pair), 'once per deployment and package');
    done.add(pair);
  }
  const movesOf = (id: string): Map<string, string> =>
    new Map(upgrades.filter((one) => one.deployment_id === id).map((one) => [one.package, one.version]));
  for (const { deployment_id: id } of upgrades) {
    assert.ok(requirementsHold(told, id, movesOf(id)), `the requirements on ${id} hold`);
  }
  if (slotsOf(upgrades) === told.slots) return;
  for (const [id, { packages }] of told.deployments) {
    if (!mayMove(id)) continue;
    const made = movesOf(id);
    const exposures = told.exposures.filter((one) => one.deployment_id === id);
    for (const set of everySet(told, id, made, largest)) {
      const closed = exposures.find((one) => set.has(one.package)
        && (one.accepted_until === null || one.accepted_until < told.day)
        && !inRanges(one.package, set.get(one.package)!, told.advisories.get(one.advisory_id)!.ranges));
      if (!closed || !requirementsHold(told, id, new Map([...made, ...set]))) continue;
      const added = [...set].map(([name, version]) => ({ deployment_id: id, package: name, version }));
      assert.ok(slotsOf([...upgrades, ...added]) > told.slots,
        `${id}, running ${JSON.stringify([...packages])}, could still close ${closed.advisory_id} with ${JSON.stringify([...set])}`);
    }
  }
}

/** Rule 3 of stage 3: what is required of and by the moved packages, once all have moved. */
function requirementsHold(told: PlanInput, id: string, moves: ReadonlyMap<string, string>): boolean {
  const running = new Map([...told.deployments.get(id)!.packages, ...moves]);
  return [...running].every(([name, version]) =>
    told.releases.get(name)!.find((one) => one.version === version)!.requires.every((required) => {
      if (!moves.has(name) && !moves.has(required.package)) return true;
      const there = running.get(required.package);
      return there !== undefined && inRanges(required.package, there, [required.range]);
    }));
}

/** Every set of upgrades that could be added on the deployment, requirements aside. */
function* everySet(
  told: PlanInput, id: string, made: ReadonlyMap<string, string>, largest: number,
): Generator<Map<string, string>> {
  const { packages } = told.deployments.get(id)!;
  const free = [...packages].filter(([name]) => !made.has(name)).map(([name, running]) => ({
    name,
    newer: told.releases.get(name)!.filter((one) => !one.yanked && compareVersions(name, one.version, running) > 0),
  }));
  function* from(at: number, set: Map<string, string>): Generator<Map<string, string>> {
    if (at === free.length || set.size === largest) {
      yield set;
      return;
    }
    yield* from(at + 1, set);
    for (const { version } of free[at]!.newer) yield* from(at + 1, new Map([...set, [free[at]!.name, version]]));
  }
  yield* from(0, new Map());
}

const below = (fixed: string): Range[] => [{ introduced: null, fixed }];

test('rules 3 and 4 hold on random fleets, for every policy, and the input is left alone', () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = random(seed);
    const names = ['plain/constructor', 'wren/a', 'heron/a', 'crane/a-b', 'plain/0', 'heron/z0']
      .filter(() => next(3) > 0);
    if (names.length === 0) continue;
    const suffix = { plain: [''], wren: ['', '-rc.1', '+b1'], heron: ['', 'rc1', '.post1'], crane: ['', '~rc1', '-2'] };
    const version = (name: string): string => {
      const choices = suffix[versions.ecosystemOf(name)];
      return `${next(3)}.${next(4)}.${1 + next(11)}${choices[next(choices.length)]}`;
    };
    const different = (name: string, texts: string[]): string[] => texts.filter((text, i) =>
      texts.findIndex((other) => compareVersions(name, text, other) === 0) === i);
    const releases = Object.fromEntries(names.map((name) =>
      [name, different(name, Array.from({ length: 1 + next(9) }, () => version(name)))]));
    const day = next(200);
    const told = input({
      day,
      slots: [0, 1, 2, 5, 1000][next(5)]!,
      releases,
      yanked: names.flatMap((name) => releases[name]!.filter(() => next(5) === 0).map((one) => `${name} ${one}`)),
      advisories: Array.from({ length: next(14) }, (_, i) => {
        const name = names[next(names.length)]!;
        const ranges = Array.from({ length: 1 + next(3) }, (): Range => {
          const ends = [version(name), version(name)].sort((a, b) => compareVersions(name, a, b));
          const introduced = next(4) === 0 ? null : ends[0]!;
          const fixed = next(4) === 0 || compareVersions(name, ends[0]!, ends[1]!) === 0 ? null : ends[1]!;
          return { introduced, fixed };
        });
        const severity = next(101);
        return {
          advisory_id: `A${i}`, package: name, ranges, severity,
          likelihood: [0, 1000, next(1001)][next(3)]!, published_day: 0,
          exploited_day: next(4) === 0 ? 0 : null,
        };
      }),
      deployments: Array.from({ length: next(9) }, (_, i) => ({
        id: `d${i}`,
        criticality: 1 + next(5),
        windows: next(3) === 0 ? [next(7)] : [0, 1, 2, 3, 4, 5, 6],
        frozen: next(4) === 0 ? [{ from: day - 1 + next(3), until: day + 1 + next(3) }] : [],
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

/** A few small deployments whose packages require parts of each other's releases. */
function tiedFleet(seed: number): PlanInput {
  const next = random(seed);
  const ecosystem = ['plain', 'wren', 'heron'][next(3)]!;
  const names = ['a', 'b', 'c', 'd', 'e'].slice(0, 2 + next(4)).map((name) => `${ecosystem}/${name}`);
  const texts = ['1.0.0', '1.1.0', '2.0.0', '3.0.0'].slice(0, 2 + next(3));
  const range = (): Range => {
    const [a, b] = [next(texts.length), next(texts.length)].sort((x, y) => x - y) as [number, number];
    return { introduced: next(3) === 0 ? null : texts[a]!, fixed: a === b || next(3) === 0 ? null : texts[b]! };
  };
  const requires = Object.fromEntries(names.flatMap((name) => texts.map((text) =>
    [`${name} ${text}`, names.filter((other) => other !== name && next(3) === 0)
      .map((other) => ({ package: other, range: range() }))])));
  return input({
    day: next(50), slots: [1, 2, 3, 5, 100][next(5)]!,
    releases: Object.fromEntries(names.map((name) => [name, texts])),
    requires,
    yanked: names.filter(() => next(6) === 0).map((name) => `${name} ${texts[next(texts.length)]!}`),
    advisories: Array.from({ length: 1 + next(5) }, (_, i) => ({
      advisory_id: `A${i}`, package: names[next(names.length)]!, severity: 1 + next(100), ranges: [range()],
    })),
    deployments: Array.from({ length: 1 + next(4) }, (_, i) => ({
      id: `d${i}`, criticality: 1 + next(5),
      windows: next(4) === 0 ? [next(7)] : [0, 1, 2, 3, 4, 5, 6],
      runs: Object.fromEntries(names.filter(() => next(5) > 0).map((name) => [name, texts[next(2)]!])),
    })),
  });
}

test('rules 3 and 4 hold where releases require each other, against every possible set', () => {
  for (let seed = 1; seed <= 500; seed += 1) {
    const told = tiedFleet(seed);
    for (const policy of [plan, quickPlan, startingPlan]) keepsTheRules(told, policy(told));
  }
});

test('deployments that are hard to search take nothing from those that are not', (context) => {
  const log = context.mock.method(console, 'log', () => {});
  const next = random(3);
  const hard = Array.from({ length: 24 }, (_, i) => `wren/h${i}`);
  const texts = Array.from({ length: 24 }, (_, i) => `1.${i}.0`);
  const requires: Record<string, Requirement[]> = {
    'wren/client 1.0.0': [{ package: 'wren/easy', range: { introduced: null, fixed: '1.1.0' } }],
    'wren/client 1.1.0': [{ package: 'wren/easy', range: { introduced: '1.1.0', fixed: null } }],
    // Goes alone only once the plan has moved the package that comes after it.
    'wren/first 1.1.0': [{ package: 'wren/second', range: { introduced: '1.1.0', fixed: null } }],
  };
  // Around a ring, every release but the first asks for a part of the releases of the next ten.
  hard.forEach((name, i) => texts.forEach((text, at) => {
    if (at === 0) return;
    requires[`${name} ${text}`] = Array.from({ length: 10 }, (_, j) => {
      const from = 1 + next(12);
      return { package: hard[(i + j + 1) % hard.length]!, range: { introduced: `1.${from}.0`, fixed: `1.${from + 11}.0` } };
    });
  }));
  const told = input({
    day: 0, slots: 1000,
    releases: {
      ...Object.fromEntries(hard.map((name) => [name, texts])),
      'wren/first': ['1.0.0', '1.1.0'], 'wren/second': ['1.0.0', '1.1.0'],
      'wren/single': ['1.0.0', '1.1.0'], 'wren/easy': ['1.0.0', '1.1.0'], 'wren/client': ['1.0.0', '1.1.0'],
    },
    requires,
    advisories: ['wren/single', 'wren/easy', 'wren/first', 'wren/second', ...hard].flatMap((name) => [
      { advisory_id: `${name.slice(5)}-old`, package: name, ranges: below('1.1.0'), severity: 10 },
      // What closes the one opens a worse one: only rule 4 asks for these upgrades.
      { advisory_id: `${name.slice(5)}-new`, package: name, ranges: [{ introduced: '1.1.0', fixed: null }], severity: 100 },
    ]),
    deployments: [
      ...Array.from({ length: 60 }, (_, i) => ({
        id: `a${i}`, runs: Object.fromEntries(hard.map((name) => [name, texts[next(3)]!])),
      })),
      { id: 'b', runs: { 'wren/single': '1.0.0' } },
      { id: 'c', runs: { 'wren/easy': '1.0.0', 'wren/client': '1.0.0' } },
      // Runs the most, so its sets are looked for last, when no steps are left.
      { id: 'd', runs: { ...Object.fromEntries(hard.map((name) => [name, '1.0.0'])), 'wren/first': '1.0.0', 'wren/second': '1.0.0' } },
    ],
  });
  for (const policy of [plan, quickPlan, startingPlan]) {
    const made = policy({ ...told, state: {}, deployments: new Map(told.deployments) });
    const of = (id: string): number => made.filter((one) => one.deployment_id === id).length;
    assert.deepEqual([of('b'), of('c')], [1, 2], policy.name);
    const singles = made.filter((one) => one.deployment_id === 'd').map((one) => one.package);
    assert.ok(singles.includes('wren/first') && singles.includes('wren/second'), policy.name);
  }
  for (const { arguments: [line] } of log.mock.calls) assert.match(line, /rule 4 was cut off for \d+ deployments/);
});

test('no upgrade is missed in a fleet of some size, also right after a release', (context) => {
  const log = context.mock.method(console, 'log', () => {});
  for (let seed = 1; seed <= 12; seed += 1) {
    const next = random(seed);
    const names = Array.from({ length: 16 }, (_, i) => `${['plain', 'wren', 'heron', 'crane'][i % 4]}/p${i}`);
    const releases = Object.fromEntries(names.map((name) =>
      [name, Array.from({ length: 12 + next(8) }, (_, at) => `1.${at}.0`)]));
    const requires = Object.fromEntries(names.flatMap((name, i) => releases[name]!.flatMap((text) => {
      if (next(3) === 0) return [];
      const other = names[(i + 4 * (1 + next(3))) % 16]!;
      const from = next(releases[other]!.length);
      return [[`${name} ${text}`, [{ package: other, range: {
        introduced: next(3) === 0 ? null : `1.${from}.0`, fixed: next(3) === 0 ? null : `1.${from + 1 + next(8)}.0`,
      } }]]];
    })));
    const told = input({
      day: 10, slots: 1000, releases, requires,
      advisories: Array.from({ length: 80 }, (_, i) => ({
        advisory_id: `A${i}`, package: names[next(16)]!, severity: next(101),
        ranges: [{ introduced: next(2) === 0 ? null : `1.${next(12)}.0`, fixed: `1.${13 + next(3)}.0` }],
      })),
      deployments: Array.from({ length: 80 }, (_, i) => ({
        id: `d${i}`, runs: Object.fromEntries(names.filter(() => next(10) > 0).map((name) => [name, `1.${next(4)}.0`])),
      })),
    });
    quickPlan(told);
    const released = new Map([...told.releases, ['plain/p0', [...told.releases.get('plain/p0')!,
      { version: '1.30.0', day: 10, yanked: false, requires: [] }]]]);
    const later = { ...told, releases: released, state: {} };
    for (const policy of [quickPlan, plan, startingPlan]) {
      const made = policy({ ...later, deployments: policy === quickPlan ? told.deployments : new Map(told.deployments) });
      keepsTheRules(later, made, 1);
    }
  }
  assert.equal(log.mock.callCount(), 0, 'and no search for sets was cut off');
});

test('a set that joins what the plan already does is made with the last slot, or with none', () => {
  const old: Requirement[] = [{ package: 'wren/lib', range: { introduced: null, fixed: '1.1.0' } }];
  const recent: Requirement[] = [{ package: 'wren/lib', range: { introduced: '1.1.0', fixed: null } }];
  const both = { 'wren/lib': '1.0.0', 'wren/client': '1.0.0' };
  for (const slots of [2, 3]) {
    const told = input({
      day: 0, slots,
      releases: { 'wren/lib': ['1.0.0', '1.1.0'], 'wren/client': ['1.0.0', '2.0.0'] },
      requires: { 'wren/client 1.0.0': old, 'wren/client 2.0.0': recent },
      advisories: [
        { advisory_id: 'A1', package: 'wren/lib', ranges: below('1.1.0'), severity: 10 },
        { advisory_id: 'A2', package: 'wren/lib', ranges: [{ introduced: '1.1.0', fixed: null }], severity: 100 },
      ],
      deployments: [{ id: 'd0', runs: { 'wren/lib': '1.0.0' } }, { id: 'd1', runs: both }, { id: 'd2', runs: both }],
    });
    for (const policy of [plan, quickPlan, startingPlan]) {
      const made = policy({ ...told, state: {}, deployments: new Map(told.deployments) });
      keepsTheRules(told, made);
      // Two slots move both packages everywhere. With a third one left, all of that is owed.
      assert.equal(slotsOf(made), 2, `${policy.name} with ${slots} slots`);
      if (slots === 3) assert.equal(made.length, 5, `${policy.name} with ${slots} slots`);
    }
  }
});

test('rules 3 and 4 hold where sets share their slots and these run out', () => {
  for (let seed = 1; seed <= 1500; seed += 1) {
    const next = random(seed * 7919);
    const names = ['wren/a', 'wren/b', 'wren/c', 'heron/a', 'plain/a'].slice(0, 3 + next(3));
    const texts = ['1.0.0', '1.1.0', '2.0.0'];
    const part = (): Range => [
      { introduced: null, fixed: '1.1.0' }, { introduced: '1.1.0', fixed: null },
      { introduced: '1.1.0', fixed: '2.0.0' }, { introduced: null, fixed: '2.0.0' },
    ][next(4)]!;
    const requires = Object.fromEntries(names.flatMap((name) => texts.map((text) =>
      [`${name} ${text}`, names.filter((other) => other !== name && other.startsWith(name.slice(0, 4)) && next(2) === 0)
        .map((other) => ({ package: other, range: part() }))])));
    const told = input({
      day: 0, slots: 1 + next(6),
      releases: Object.fromEntries(names.map((name) => [name, texts])),
      requires,
      // Every way out opens something worse, so nothing is upgraded but for rule 4.
      advisories: names.flatMap((name, i) => [
        { advisory_id: `old${i}`, package: name, ranges: below(next(2) === 0 ? '1.1.0' : '2.0.0'), severity: 1 + next(20) },
        ...(next(3) === 0 ? [] : [{ advisory_id: `new${i}`, package: name, ranges: [{ introduced: '1.1.0', fixed: null }], severity: 90 }]),
      ]),
      deployments: Array.from({ length: 2 + next(5) }, (_, i) => ({
        id: `d${i}`, criticality: 1 + next(5),
        runs: Object.fromEntries(names.filter(() => next(5) > 0).map((name) => [name, texts[next(4) === 0 ? 1 : 0]!])),
      })),
    });
    for (const policy of [plan, quickPlan, startingPlan]) {
      try {
        keepsTheRules(told, policy({ ...told, state: {}, deployments: new Map(told.deployments) }));
      } catch (error) {
        throw new Error(`${policy.name}, fleet ${seed}, ${told.slots} slots`, { cause: error });
      }
    }
  }
});

test('a plan does not depend on the order in which a scan listed the packages', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = random(seed * 31);
    const names = ['wren/a', 'plain/b', 'crane/c', 'heron/d', 'plain/e'];
    const texts = ['1.0.0', '1.1.0', '1.2.0'];
    const told = input({
      day: 0, slots: 1 + next(4),
      releases: Object.fromEntries(names.map((name) => [name, texts])),
      // Few different values, so that many upgrades are worth the same.
      advisories: names.map((name, i) => ({ advisory_id: `A${i}`, package: name, severity: 50, ranges: below(texts[1 + next(2)]!) })),
      deployments: Array.from({ length: 4 }, (_, i) => ({
        id: `d${i}`, criticality: 3, runs: Object.fromEntries(names.map((name) => [name, texts[next(2)]!])),
      })),
    });
    const other = { ...told, state: {}, deployments: new Map([...told.deployments].map(([id, deployment]) =>
      [id, { ...deployment, packages: new Map([...deployment.packages].sort(() => next(3) - 1)) }])) };
    for (const policy of [plan, quickPlan, startingPlan]) {
      assert.deepEqual(policy(other), policy(told), `${policy.name}, fleet ${seed}`);
    }
  }
});

test('rule 4 does not count what is accepted on the day of the plan, and does from the day after', () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = random(seed * 104729);
    const names = ['wren/a', 'wren/b', 'plain/a'];
    const texts = ['1.0.0', '1.1.0', '2.0.0'];
    const ids = ['d0', 'd1', 'd2'];
    const advisories = names.flatMap((name, i) => [0, 1].map((k) => ({
      advisory_id: `A${i}${k}`, package: name, ranges: below(texts[1 + next(2)]!), severity: 1 + next(39),
    })));
    const told = input({
      day: 10, slots: 1 + next(8),
      releases: Object.fromEntries(names.map((name) => [name, texts])),
      requires: { 'wren/b 1.0.0': [{ package: 'wren/a', range: { introduced: null, fixed: '1.1.0' } }] },
      advisories,
      accepted: Object.fromEntries(ids.flatMap((id) => advisories.filter(() => next(2) === 0)
        .map((one) => [`${id} ${one.advisory_id}`, 9 + next(4)]))),
      deployments: ids.map((id) => ({ id, runs: Object.fromEntries(names.map((name) => [name, '1.0.0'])) })),
    });
    for (const policy of [plan, quickPlan, startingPlan]) {
      for (let day = 10; day <= 14; day += 1) keepsTheRules({ ...told, day }, policy({ ...told, day }));
    }
  }
});

test('the starting policy leaves accepted exposures off its list', () => {
  const told = (until: number): PlanInput => input({
    day: 5, slots: 5, releases: { 'plain/a': ['1.0.0', '1.1.0'] },
    advisories: [{ advisory_id: 'A1', package: 'plain/a', ranges: below('1.1.0') }],
    accepted: { 'd1 A1': until }, deployments: [{ id: 'd1', runs: { 'plain/a': '1.0.0' } }],
  });
  assert.equal(startingPlan(told(5)).length, 0);
  assert.equal(startingPlan(told(4)).length, 1);
});

test('an advisory amended or withdrawn is taken as it is now', () => {
  const told = input({
    day: 1, slots: 5, releases: { 'plain/a': ['1.0.0', '1.1.0', '1.2.0'] },
    advisories: [
      { advisory_id: 'A0', package: 'plain/a', ranges: below('1.1.0') },
      { advisory_id: 'A1', package: 'plain/a', ranges: below('1.1.0') },
    ],
    deployments: [{ id: 'd1', runs: { 'plain/a': '1.1.0' } }],
  });
  const amended = { ...told.advisories.get('A1')!, ranges: below('1.2.0') };
  const exposure = { deployment_id: 'd1', advisory_id: 'A1', package: 'plain/a', version: '1.1.0', opened_day: 1, fix_by: 91, accepted_until: null };
  for (const policy of [plan, quickPlan, startingPlan]) {
    policy(told);
    // A0 is withdrawn and A1 covers one release more: the same fleet, another state.
    const after = { ...told, state: {}, advisories: new Map([['A1', amended]]), exposures: [exposure] };
    assert.deepEqual(policy(after), [{ deployment_id: 'd1', package: 'plain/a', version: '1.2.0' }], policy.name);
    if (policy !== startingPlan) continue;
    assert.deepEqual(policy({ ...told, state: {}, advisories: new Map(), exposures: [] }), []);
  }
});

/** Two teams with one deployment each for every package, and what became of the plans so far:
 * `carriedOut` says of a day and a team whether its upgrades were made. */
function history(days: number, carriedOut: (day: number, team: string) => boolean): PlanInput {
  const names = Array.from({ length: days + 1 }, (_, i) => `plain/p${String(i).padStart(2, '0')}`);
  const teams = ['near', 'far'];
  const told = input({
    day: days, slots: 1, releases: Object.fromEntries(names.map((name) => [name, ['1.0.0', '1.1.0']])),
    advisories: names.map((name, i) => ({ advisory_id: `A${i}`, package: name, ranges: below('1.1.0') })),
    deployments: teams.flatMap((team) => [0, 1, 2].map((i) => ({
      id: `${team}${i}`, runs: Object.fromEntries(names.map((name) => [name, '1.0.0'])),
    }))),
  });
  const deployments = new Map([...told.deployments].map(([id, deployment]) => {
    const team = id.slice(0, -1);
    const packages = new Map(deployment.packages);
    const scans = [{ day: 0, received: 0, packages: new Map(packages) }];
    for (let day = 0; day < days; day += 1) {
      if (!carriedOut(day, team)) continue;
      packages.set(names[day]!, '1.1.0');
      scans.push({ day: day + 1, received: day + 1, packages: new Map(packages) });
    }
    return [id, { ...deployment, team_id: team, packages, scans, last_scan_day: scans.at(-1)!.day }];
  }));
  const pastPlans = Array.from({ length: days }, (_, day) => ({
    day, slots: 6,
    upgrades: [...deployments.keys()].map((id) => ({ deployment_id: id, package: names[day]!, version: '1.1.0' })),
  }));
  const exposures = told.exposures.filter((one) =>
    deployments.get(one.deployment_id)!.packages.get(one.package) === '1.0.0');
  return { ...told, deployments, pastPlans, exposures };
}

test('slots do not go to a team that seems to be away while another one is there', () => {
  // Both are as urgent, and `far` comes first by name. For two days nothing of its plans was made.
  const away = history(8, (day, team) => team === 'near' || day < 6);
  assert.match(plan({ ...away, slots: 1 })[0]!.deployment_id, /^near/);
  // All slots are used all the same when there are enough of them (rule 4).
  keepsTheRules({ ...away, slots: 50 }, plan({ ...away, slots: 50 }));
});

test('what a late report may have settled already comes after what is open for sure', () => {
  // Three upgrades at once and no scan after it: more likely late than failed three times.
  const told = history(8, () => true);
  const late = told.deployments.get('far0')!;
  const names = ['plain/p08', 'plain/p07', 'plain/p06'];
  const packages = new Map([...late.packages, ...names.map((name) => [name, '1.0.0'] as const)]);
  const scans = late.scans.filter((scan) => scan.day < 6);
  const deployments = new Map([...told.deployments, ['far0', { ...late, packages, scans, last_scan_day: 5 }]]);
  const pastPlans = told.pastPlans.map((past) => (past.day < 5 ? past : {
    ...past,
    upgrades: past.upgrades.filter((one) => one.deployment_id !== 'far0')
      .concat(past.day === 7 ? names.map((name) => ({ deployment_id: 'far0', package: name, version: '1.1.0' })) : []),
  }));
  const made = plan({ ...told, deployments, pastPlans, slots: 5, state: {} });
  assert.deepEqual(made.map((one) => one.deployment_id).sort(), ['far1', 'far2', 'near0', 'near1', 'near2']);
});

test('a team with hundreds of upgrades on a day, none of them made, leaves every estimate a chance', () => {
  const told = history(8, () => true);
  const others = ['near', 'far'];
  const names = Array.from({ length: 400 }, (_, i) => `plain/q${i}`);
  const releases = new Map([...told.releases, ...names.map((name) => [name,
    ['1.0.0', '1.1.0'].map((version) => ({ version, day: 0, yanked: false, requires: [] }))] as const)]);
  const packages = new Map(names.map((name) => [name, '1.0.0']));
  // Either scans go on and show that nothing was made, or there are none.
  for (const isHeard of [true, false]) {
    const scans = Array.from({ length: isHeard ? 9 : 1 }, (_, day) => ({ day, received: day, packages }));
    const silent: PlanDeployment = { ...told.deployments.get('near0')!, deployment_id: 'silent0', team_id: 'silent', packages, scans };
    const all: PlanInput = {
      ...told, releases, state: {}, deployments: new Map([...told.deployments, ['silent0', silent]]),
      pastPlans: told.pastPlans.map((past) => ({ ...past, upgrades: [...past.upgrades,
        ...names.map((name) => ({ deployment_id: 'silent0', package: name, version: '1.1.0' }))] })),
    };
    const without = outcomesOf(told, catalogue(told), () => {});
    const estimates = outcomesOf(all, catalogue(all), () => {});
    for (const team of [...others, 'silent']) {
      for (let ahead = 0; ahead < 14; ahead += 1) {
        const chance = estimates.isThere(team, ahead);
        assert.ok(chance >= 0 && chance <= 1, `${team} in ${ahead} days: ${chance}`);
      }
    }
    for (const deployment of all.deployments.values()) {
      for (const name of deployment.packages.keys()) {
        const chance = estimates.isCurrent(deployment, name);
        assert.ok(chance >= 0 && chance <= 1, `${deployment.deployment_id} ${name}: ${chance}`);
      }
    }
    assert.ok(estimates.isThere('silent', 0) < 0.5, 'it is taken to be away');
    // How often teams leave is learned from all of them together, so the others move a little.
    for (const team of others) {
      const [one, other] = [estimates.isThere(team, 0), without.isThere(team, 0)];
      assert.ok(Math.abs(one - other) < 0.05, `${team}: ${one}, and ${other} without it`);
    }
  }
});

test('a quick plan for the same open deployments and state is the same array', () => {
  const told = bundle(3);
  const first = quickPlan({ ...told, day: 3 });
  assert.equal(quickPlan({ ...told, day: 10 }), first);
  assert.notEqual(quickPlan({ ...told, day: 10, state: {} }), first);
  assert.notEqual(quickPlan({ ...told, day: 10, slots: 2 }), first);
});

/** The example of stage 3, Plans. */
const bundle = (slots: number): PlanInput => {
  const needs = (introduced: string | null, fixed: string | null): Requirement[] =>
    [{ package: 'plain/libz', range: { introduced, fixed } }];
  return input({
    day: 0, slots,
    releases: {
      'plain/libz': ['1.0.0', '1.1.0', '2.0.0'], 'plain/api': ['1.0.0', '2.0.0'], 'plain/worker': ['1.0.0', '2.0.0'],
    },
    requires: {
      'plain/api 1.0.0': needs(null, '1.1.0'), 'plain/worker 1.0.0': needs(null, '1.1.0'),
      'plain/api 2.0.0': needs('1.1.0', null), 'plain/worker 2.0.0': needs('1.1.0', '2.0.0'),
    },
    advisories: [{ advisory_id: 'A1', package: 'plain/libz', ranges: below('1.1.0') }],
    deployments: [{ id: 'd1', runs: { 'plain/api': '1.0.0', 'plain/libz': '1.0.0', 'plain/worker': '1.0.0' } }],
  });
};

test('packages that only fit together are upgraded together, when the slots allow it', () => {
  for (const policy of [plan, quickPlan, startingPlan]) {
    const made = policy(bundle(3)).map((one) => `${one.package} ${one.version}`).sort();
    assert.deepEqual(made, ['plain/api 2.0.0', 'plain/libz 1.1.0', 'plain/worker 2.0.0']);
    assert.deepEqual(policy(bundle(2)).filter((one) => one.package === 'plain/libz'), []);
  }
});

test('upgrades of one package to one version share a slot, but not in plain', () => {
  const runs = (key: string): Told['deployments'] => ['d1', 'd2', 'd3'].map((id) => ({ id, runs: { [key]: '1.0.0' } }));
  const told = (key: string): PlanInput => input({
    day: 0, slots: 1, releases: { [key]: ['1.0.0', '1.1.0'] },
    advisories: [{ advisory_id: 'A1', package: key, ranges: below('1.1.0') }], deployments: runs(key),
  });
  for (const policy of [plan, quickPlan, startingPlan]) {
    assert.equal(policy(told('heron/a')).length, 3);
    assert.equal(policy(told('plain/a')).length, 1);
  }
});

test('the slot goes to the package that saves most on all its deployments together', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { 'plain/a': ['1.0.0', '1.1.0'], 'wren/b': ['1.0.0', '1.1.0'] },
    advisories: [
      { advisory_id: 'A1', package: 'plain/a', ranges: below('1.1.0'), severity: 60 },
      { advisory_id: 'A2', package: 'wren/b', ranges: below('1.1.0'), severity: 50 },
    ],
    deployments: ['d1', 'd2', 'd3'].map((id) => ({ id, runs: { 'plain/a': '1.0.0', 'wren/b': '1.0.0' } })),
  });
  assert.deepEqual(new Set(plan(told).map((upgrade) => upgrade.package)), new Set(['wren/b']));
  assert.deepEqual(startingPlan(told).map((upgrade) => upgrade.package), ['plain/a']);
});

test('the starting policy joins an upgrade the plan makes when the slots are used, and passes over the rest', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { 'heron/a': ['1.0', '1.1', '1.2'], 'plain/b': ['1.0.0', '1.1.0'] },
    advisories: [
      { advisory_id: 'A1', package: 'heron/a', ranges: below('1.2'), severity: 90 },
      { advisory_id: 'A2', package: 'plain/b', ranges: below('1.1.0'), severity: 50 },
      { advisory_id: 'A3', package: 'heron/a', ranges: below('1.1'), severity: 40 },
    ],
    deployments: [
      { id: 'd1', criticality: 5, runs: { 'heron/a': '1.0' } },
      { id: 'd2', criticality: 5, runs: { 'plain/b': '1.0.0' } },
      { id: 'd3', criticality: 1, runs: { 'heron/a': '1.0' } },
      { id: 'd4', criticality: 1, runs: { 'heron/a': '1.2' } },
    ],
  });
  assert.deepEqual(startingPlan(told), [
    { deployment_id: 'd1', package: 'heron/a', version: '1.2' },
    { deployment_id: 'd3', package: 'heron/a', version: '1.2' },
  ]);
});

test('rule 4: an exposure is closed even when a newer release only trades it for a worse one', () => {
  const told = input({
    day: 0, slots: 5,
    releases: { 'plain/a': ['1.0.0', '1.1.0'] },
    advisories: [
      { advisory_id: 'mild', package: 'plain/a', ranges: below('1.1.0'), severity: 1 },
      { advisory_id: 'bad', package: 'plain/a', ranges: [{ introduced: '1.1.0', fixed: null }], severity: 100 },
    ],
    deployments: [{ id: 'd1', runs: { 'plain/a': '1.0.0' } }],
  });
  assert.deepEqual(plan(told), [{ deployment_id: 'd1', package: 'plain/a', version: '1.1.0' }]);
});

test('the quick plan sees a new state', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { 'plain/a': ['1.0.0', '1.1.0'] },
    advisories: [{ advisory_id: 'A1', package: 'plain/a', ranges: below('1.1.0') }],
    deployments: [{ id: 'd1', runs: { 'plain/a': '1.0.0' } }],
  });
  assert.equal(quickPlan(told).length, 1);
  assert.equal(quickPlan({ ...told, day: 1 }).length, 1);
  const upgraded = new Map([...told.deployments].map(([id, deployment]) =>
    [id, { ...deployment, packages: new Map([['plain/a', '1.1.0']]) }]));
  assert.deepEqual(quickPlan({ ...told, state: {}, deployments: upgraded, exposures: [] }), []);
});

test('a quick plan ranked for an older state keeps the rules of the state as it is', () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const next = random(seed);
    const texts = ['1.0.0', '1.1.0', '1.2.0', '2.0.0'];
    const releases = { 'plain/a': texts, 'wren/b': texts, 'crane/c': texts };
    const names = Object.keys(releases);
    const advisories = Array.from({ length: 8 }, (_, i) => ({
      advisory_id: `A${i}`, package: names[next(3)]!, severity: next(101),
      ranges: [{ introduced: null, fixed: texts[1 + next(3)]! }],
    }));
    const fleet = new Map<string, PlanDeployment>();
    // As in the service, the fleet's map stays the same object while what it holds changes.
    for (let step = 0; step < 40; step += 1) {
      const told = input({
        day: step, slots: [1, 4, 40][next(3)]!, releases, advisories,
        yanked: next(3) === 0 ? ['wren/b 2.0.0'] : [],
        deployments: Array.from({ length: 6 }, (_, i) => ({
          id: `d${i}`,
          windows: next(2) === 0 ? [next(7)] : [0, 1, 2, 3, 4, 5, 6],
          frozen: next(5) === 0 ? [{ from: step, until: step + next(3) }] : [],
          runs: Object.fromEntries(names.filter(() => next(4) > 0)
            .map((name) => [name, texts[next(4)]!])),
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
    releases: { 'plain/a': ['1.0.0', '1.1.0', '1.2.0'] },
    advisories: [
      { advisory_id: 'A1', package: 'plain/a', ranges: below('1.1.0') },
      { advisory_id: 'A2', package: 'plain/a', ranges: below('1.2.0') },
    ],
    deployments: [{ id: 'd1', runs: { 'plain/a': '1.0.0' } }],
  });
  assert.equal(plan(told)[0]?.version, '1.2.0');
});

test('the only slot goes to the deployment whose window does not come back tomorrow', () => {
  const told = input({
    day: 0, slots: 1,
    releases: { 'plain/a': ['1.0.0', '1.1.0'] },
    advisories: [{ advisory_id: 'A1', package: 'plain/a', ranges: below('1.1.0') }],
    deployments: [
      { id: 'd1', criticality: 4, runs: { 'plain/a': '1.0.0' } },
      { id: 'd2', criticality: 3, windows: [0], runs: { 'plain/a': '1.0.0' } },
    ],
  });
  assert.deepEqual(plan(told).map((upgrade) => upgrade.deployment_id), ['d2']);
  assert.deepEqual(startingPlan(told).map((upgrade) => upgrade.deployment_id), ['d1']);
});

test('the starting policy: weight first, then ids by code unit, and the oldest closing release', () => {
  const told = input({
    day: 3, slots: 3,
    releases: { 'plain/a': ['1.9.0', '1.10.0', '2.0.0'] },
    advisories: [
      { advisory_id: 'A1', package: 'plain/a', ranges: below('1.10.0'), severity: 50 },
      { advisory_id: 'A2', package: 'plain/a', ranges: below('2.0.0'), severity: 40 },
    ],
    deployments: [
      { id: 'b', runs: { 'plain/a': '1.9.0' } }, { id: 'B', runs: { 'plain/a': '1.9.0' } },
      { id: 'a', criticality: 1, runs: { 'plain/a': '1.9.0' } }, { id: 'c', criticality: 5, runs: { 'plain/a': '1.10.0' } },
    ],
  });
  assert.deepEqual(startingPlan(told), [
    { deployment_id: 'c', package: 'plain/a', version: '2.0.0' },
    { deployment_id: 'B', package: 'plain/a', version: '1.10.0' },
    { deployment_id: 'b', package: 'plain/a', version: '1.10.0' },
  ]);
});

test('wherever its time expires, a plan is given up or legal, and the next one is as if it was the first', () => {
  const fleets = [...Array.from({ length: 60 }, (_, i) => tiedFleet(i + 1)), ...[2, 7, 50].map((slots) => (
    { ...history(4, (day, team) => team === 'near' || day < 3), slots }))];
  let givenUp = 0;
  let cutShort = 0;
  for (const told of fleets) {
    const afresh = (): PlanInput => ({ ...told, state: {}, deployments: new Map(told.deployments) });
    const whole = plan(afresh());
    let asked = 0;
    assert.deepEqual(plan(afresh(), () => { asked += 1; return false; }), whole, 'asking changes nothing');
    const kept = afresh();
    for (let most = 0; most <= asked; most += 1) {
      let count = 0;
      const made = plan(kept, () => { count += 1; return count > most; });
      assert.ok(count <= most + 1 || made, 'it stops at the first yes');
      if (made) keepsTheRules(told, made);
      else givenUp += 1;
      if (made && most < asked) cutShort += 1;
      keepsTheRules(told, quickPlan(kept));
      assert.deepEqual(plan(kept), whole, `after ${most} of ${asked} questions`);
    }
  }
  assert.ok(givenUp > 1000 && cutShort > 10, `${givenUp} given up, ${cutShort} cut short`);
});

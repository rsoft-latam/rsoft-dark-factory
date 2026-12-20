import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOKENS, exploit, get, ok, post, reset, type DeploymentSeed } from './client.ts';
import { Model, ecosystemOf, search, split, type Key, type Range, type Requirement, type Upgrade } from './model.ts';
import { random } from './random.ts';
import { ECOSYSTEMS, compare, rewritten, someVersion } from './versions.ts';

async function quarter(seed: number, days: number): Promise<void> {
  const below = random(seed);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)];
  const windows = (): number[] => {
    const some = [0, 1, 2, 3, 4, 5, 6].filter(() => below(3) === 0);
    return some.length > 0 ? some : [below(7)];
  };
  const seeds: DeploymentSeed[] = Array.from({ length: 14 }, (_, i) => ({
    deployment_id: `d${i}`, team_id: pick(['t1', 't2']), criticality: 1 + below(5), windows: windows(),
  }));
  await reset({ deployments: seeds });
  const model = new Model(seeds.map((s) => ({ ...s, runs: new Map<Key, string>(), freezes: [] })));
  // The same names in several ecosystems: each is a package of its own.
  const keys: Key[] = ECOSYSTEMS.flatMap((e) => [`${e}/app`, `${e}/libz`, `${e}/liby`]);
  const asked = (key: Key): object => (ecosystemOf(key) === 'plain' && below(2) === 0 ? { package: split(key).package } : split(key));
  const version = (key: Key): string => someVersion(ecosystemOf(key), below);
  const released = (key: Key) => model.releases.get(key) ?? [];
  const spelled = (key: Key, v: string): string => (below(3) === 0 ? rewritten(ecosystemOf(key), v, below) : v);

  const someRange = (key: Key): Range => {
    const e = ecosystemOf(key);
    const at = (): string => (released(key).length > 0 && below(2) === 0 ? pick(released(key)).version : version(key));
    const [a, b] = [at(), at()];
    const order = compare(e, a, b);
    const range = order === 0 ? { introduced: a, fixed: null } : order < 0 ? { introduced: a, fixed: b } : { introduced: b, fixed: a };
    return below(3) === 0 ? { ...range, introduced: null } : below(3) === 0 ? { ...range, fixed: null } : range;
  };
  const releaseOne = async (key: Key, day: number): Promise<void> => {
    const next = version(key);
    // Mostly an app requires libraries; now and then a library requires something back.
    const others = keys.filter((k) => k !== key && ecosystemOf(k) === ecosystemOf(key));
    const requires: Requirement[] = others.filter(() => below(10) < (key.endsWith('/app') ? 6 : 1)).map((k) => ({ key: k, range: someRange(k) }));
    const asRequired = requires.map((q) => ({ package: split(q.key).package, range: q.range }));
    const known = released(key).some((r) => compare(ecosystemOf(key), r.version, next) === 0);
    const reply = await post('/releases', { ...asked(key), version: next, day, ...(requires.length > 0 || below(2) === 0 ? { requires: asRequired } : {}) }, { token: TOKENS.feed });
    assert.equal(reply.status, known ? 409 : 201, `${key} ${next}: ${reply.text}`);
    if (known) return;
    assert.deepEqual(reply.json, { release: { ...split(key), version: next, day, requires: asRequired } });
    model.releases.set(key, [...released(key), { version: next, yanked: false, requires }]);
    model.settle(day);
  };
  const scanOne = async (index: number, day: number): Promise<void> => {
    const d = model.deployments[index];
    const packages = [...d.runs].map(([key, v]) => ({ ...asked(key), version: v }));
    ok(await post(`/deployments/${d.deployment_id}/scans`, { day, packages }, { token: TOKENS.scanner }), 200);
    d.last_scan_day = day;
    model.settle(day);
  };
  const compareAll = async (about: string): Promise<void> => {
    assert.deepEqual((await get('/exposures?limit=500')).json.exposures, model.list(), about);
    assert.deepEqual((await get('/summary')).json, model.summary(), about);
    const e = pick(ECOSYSTEMS);
    assert.deepEqual((await get(`/exposures?limit=500&ecosystem=${e}`)).json.exposures, model.list(e), `${about}, ${e}`);
  };

  /** The end of each day on which something happened, kept to be compared with `as_of`. */
  const ends: Model[] = [];
  const past = async (day: number, about: string): Promise<void> => {
    const then = (ends.findLast((m) => m.day <= day) as Model).copy();
    then.day = day;
    const when = `${about}, as of day ${day}`;
    assert.deepEqual((await get(`/summary?as_of=${day}`)).json, then.summary(), when);
    assert.deepEqual((await get(`/exposures?limit=500&as_of=${day}`)).json.exposures, then.list(), when);
    const e = pick(ECOSYSTEMS);
    assert.deepEqual((await get(`/exposures?limit=500&ecosystem=${e}&as_of=${day}`)).json.exposures, then.list(e), `${when}, ${e}`);
    const id = pick(then.deployments).deployment_id;
    const { deployment } = (await get(`/deployments/${id}?as_of=${day}`)).json;
    assert.deepEqual({ ...then.deployment(id), deployment_id: id, team_id: deployment.team_id }, deployment, `${when}, ${id}`);
  };

  for (const key of keys) for (let i = 0; i < (key.endsWith('/app') ? 4 : 5); i++) await releaseOne(key, 0);
  for (const [i, d] of model.deployments.entries()) {
    for (const key of keys) if (below(3) > 0) d.runs.set(key, spelled(key, pick(released(key)).version));
    await scanOne(i, 0);
  }

  // Some days pass without a request: they have a past too.
  const played = Array.from({ length: days }, (_, day) => day).filter((day) => day === 0 || below(8) > 0);
  for (const day of played) {
    const about = `seed ${seed}, day ${day}`;
    if (below(2) === 0) await releaseOne(pick(keys), day);
    if (below(2) === 0) {
      const key = pick(keys);
      const e = ecosystemOf(key);
      const ranges: Range[] = Array.from({ length: 1 + below(2) }, () => {
        const [a, b] = [version(key), version(key)];
        const order = compare(e, a, b);
        const range = order === 0 ? { introduced: a, fixed: null } : order < 0 ? { introduced: a, fixed: b } : { introduced: b, fixed: a };
        return below(4) === 0 ? { ...range, introduced: null } : range;
      });
      const advisory_id = `A${model.advisories.length}`;
      const severity = below(101);
      ok(await post('/advisories', { advisory_id, ...asked(key), ranges, severity, likelihood: below(1001), day }, { token: TOKENS.feed }), 201);
      model.advisories.push({ advisory_id, key, ranges, severity, exploited_day: null });
      model.settle(day);
    }
    const quiet = model.advisories.filter((a) => a.exploited_day === null);
    if (quiet.length > 0 && below(5) === 0) {
      const advisory = pick(quiet);
      await exploit(advisory.advisory_id, day);
      advisory.exploited_day = day;
      model.settle(day);
    }
    if (below(4) === 0) {
      const key = pick(keys);
      const release = pick(released(key));
      const reply = await post('/yanks', { ...asked(key), version: spelled(key, release.version), day }, { token: TOKENS.feed });
      assert.equal(reply.status, release.yanked ? 409 : 200, reply.text);
      if (!release.yanked) assert.deepEqual(reply.json, { yank: { ...split(key), version: release.version, day } });
      release.yanked = true;
      if (reply.status === 200) model.settle(day);
    }
    if (below(4) === 0) {
      const d = pick(model.deployments);
      const from = day + below(4);
      const freeze = { from, until: from + below(5) };
      ok(await post('/freezes', { deployment_id: d.deployment_id, ...freeze, day }, { token: TOKENS.ops }), 201);
      d.freezes.push(freeze);
      model.settle(day);
    }
    if (below(6) === 0) {
      const d = pick(model.deployments);
      [d.criticality, d.windows] = [1 + below(5), windows()];
      ok(await post(`/deployments/${d.deployment_id}/changes`, { day, criticality: d.criticality, windows: d.windows }, { token: TOKENS.ops }), 200);
      model.settle(day);
    }
    await compareAll(`${about}, before the plan`);

    const slots = below(6);
    const upgrades: Upgrade[] = ok(await post('/plans', { day, slots }, { token: TOKENS.ops }), 201).json.plan.upgrades;
    model.settle(day);
    assert.deepEqual(model.faults(day, slots, upgrades), [], `${about}: plan of ${slots} slots ${JSON.stringify(upgrades)}`);

    // The teams carry out most of the plan; now and then one deploys something of its own.
    const touched = new Set<number>();
    for (const u of upgrades) {
      if (below(8) === 0) continue;
      const index = model.deployments.findIndex((d) => d.deployment_id === u.deployment_id);
      const key = `${u.ecosystem}/${u.package}`;
      model.deployments[index].runs.set(key, spelled(key, u.version));
      touched.add(index);
    }
    if (below(3) === 0) {
      const index = below(model.deployments.length);
      const key = pick(keys);
      if (below(4) === 0) model.deployments[index].runs.delete(key);
      else model.deployments[index].runs.set(key, spelled(key, pick(released(key)).version)); // also a yanked one
      touched.add(index);
    }
    for (const index of touched) await scanOne(index, day);
    if (touched.size > 0) await compareAll(`${about}, after the scans`);
    ends.push(model.copy());
    await past(below(day + 1), about);
    await past(day, about);
  }
  const last = model.day;
  for (let day = 0; day <= last; day++) await past(day, `seed ${seed}, at the end`);
  assert.equal((await get(`/summary?as_of=${last + 1}`)).status, 422);
  assert.equal(search.skipped, 0, 'combinations were skipped');
}

export default function (): void {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    test(`seed ${seed}: exposures, summary and every plan and every past day agree with the model`, () => quarter(seed, 60));
  }
}

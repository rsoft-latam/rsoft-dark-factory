import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TOKENS, advisoryBody, get, invalid, ok, plan, post, refused, reset, type Reply } from './client.ts';
import { slotsTaken, type Range } from './model.ts';

const feed = { token: TOKENS.feed };
const range = (introduced: string | null, fixed: string | null): Range => ({ introduced, fixed });
const ANY = range(null, null);
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

type Needs = [string, Range][];
const release = (name: string, version: string, needs: Needs = [], more: object = {}): Promise<Reply> =>
  post('/releases', { package: name, version, day: 0, requires: needs.map(([p, r]) => ({ package: p, range: r })), ...more }, feed);
const released = async (name: string, version: string, needs: Needs = [], more: object = {}): Promise<Reply> => ok(await release(name, version, needs, more), 201);
const advise = async (id: string, name: string, fixed: string | null, more: object = {}): Promise<Reply> =>
  ok(await post('/advisories', advisoryBody(id, { package: name, ranges: [range(null, fixed)], ...more }), feed), 201);
const runs = async (id: string, packages: Record<string, string>, day = 0, ecosystem = 'plain'): Promise<Reply> =>
  ok(await post(`/deployments/${id}/scans`, { day, packages: Object.entries(packages).map(([p, version]) => ({ ecosystem, package: p, version })) }, { token: TOKENS.scanner }), 200);
const viaOf = async (id: string): Promise<string[]> =>
  ok(await get('/exposures'), 200).json.exposures.find((e: { advisory_id: string }) => e.advisory_id === id).via;
const moves = async (day: number, slots: number): Promise<string[]> =>
  (await plan(day, slots)).map((u) => `${u.deployment_id} ${u.package} ${u.version}`).sort();

export default function (): void {
  beforeEach(() => reset({
    deployments: ['d1', 'd2', 'd3'].map((deployment_id) => ({ deployment_id, team_id: 't1', criticality: 1, windows: EVERY_DAY })),
  }));

  test('a release shows what it requires, as it was given', async () => {
    const requires = [{ package: 'libz', range: range('1.2.0', '2.0.0') }, { package: 'api', range: ANY }];
    const body = { ecosystem: 'wren', package: 'app', version: '2.1.0', day: 3, requires };
    assert.deepEqual(ok(await post('/releases', body, feed), 201).json, { release: body });
    const { requires: _, ...without } = { ...body, version: '2.2.0' };
    assert.deepEqual(ok(await post('/releases', without, feed), 201).json, { release: { ...without, requires: [] } });
    ok(await post('/releases', { ...body, version: '2.3.0', requires: [] }, feed), 201);
  });

  test('what is not a list of requirements is 422', async () => {
    const one = { package: 'libz', range: ANY };
    const names = (n: number): object[] => Array.from({ length: n }, (_, i) => ({ package: `p${i}`, range: ANY }));
    ok(await release('app', '1.0.0', [], { requires: names(10) }), 201);
    const bad: unknown[] = [
      null, {}, 'libz', [null], ['libz'], names(11), [one, one], [{ package: 'app', range: ANY }], [{ package: 'libz' }], [{ range: ANY }],
      [{ ...one, ecosystem: 'plain' }], [{ ...one, extra: 1 }], [{ package: 'LIBZ', range: ANY }], [{ package: 'libz', range: null }],
      [{ package: 'libz', range: { introduced: null } }], [{ package: 'libz', range: { ...ANY, extra: 1 } }], [{ package: 'libz', range: [ANY] }],
      [{ package: 'libz', range: range('2.0.0', '1.0.0') }], [{ package: 'libz', range: range('1.0.0', '1.0.0') }], [{ package: 'libz', range: range('1.0', null) }],
    ];
    for (const requires of bad) invalid(await release('app', '2.0.0', [], { requires }), JSON.stringify(requires).slice(0, 80));
    const heron = { ecosystem: 'heron', package: 'app', day: 0 };
    ok(await post('/releases', { ...heron, version: '1', requires: [{ package: 'libz', range: range('1.0rc1', '1') }] }, feed), 201);
    invalid(await post('/releases', { ...heron, version: '2', requires: [{ package: 'libz', range: range('1.0', '1') }] }, feed), 'the same version twice');
    invalid(await post('/releases', { ...heron, version: '2', requires: [{ package: 'libz', range: range('1:0', null) }] }, feed), 'a version of crane');
  });

  test('via names the top-level packages that bring a package in', async () => {
    await released('libz', '1.0.0');
    await released('mid', '1.0.0', [['libz', ANY]]);
    await released('worker', '1.0.0', [['mid', ANY]]);
    await released('api', '1.0.0', [['mid', ANY], ['libz', ANY], ['absent', ANY]]);
    await released('alone', '1.0.0');
    await advise('A1', 'libz', null);
    await advise('A2', 'mid', null);
    await advise('A3', 'alone', null);
    await advise('A4', 'api', null);
    const all = { libz: '1.0.0', mid: '1.0.0', worker: '1.0.0', api: '1.0.0', alone: '1.0.0' };
    await runs('d1', all);
    assert.deepEqual([await viaOf('A1'), await viaOf('A2'), await viaOf('A3'), await viaOf('A4')], [['api', 'worker'], ['api', 'worker'], ['alone'], ['api']]);
    const { mid: _, ...withoutMid } = all;                      // nothing leads through what is not run
    await runs('d1', withoutMid, 1);
    assert.deepEqual(await viaOf('A1'), ['api']);
    await runs('d1', { libz: '1.0.0' }, 2);
    assert.deepEqual(await viaOf('A1'), ['libz']);
  });

  test('via: circles, requirements that do not hold, and other ecosystems', async () => {
    await released('a', '1.0.0', [['b', ANY]]);
    await released('b', '1.0.0', [['a', ANY]]);
    await released('top', '1.0.0', [['a', range('5.0.0', null)]]); // does not hold, and requires all the same
    await released('a', '1.0.0', [], { ecosystem: 'wren' });
    await advise('A1', 'a', null);
    await advise('A2', 'b', null);
    await advise('A3', 'a', null, { ecosystem: 'wren' });
    await runs('d1', { a: '1.0.0', b: '1.0.0' });
    assert.deepEqual([await viaOf('A1'), await viaOf('A2')], [[], []]);
    await runs('d1', { a: '1.0.0', b: '1.0.0', top: '1.0.0' }, 1);
    assert.deepEqual([await viaOf('A1'), await viaOf('A2')], [['top'], ['top']]);
    ok(await post('/deployments/d1/scans', { day: 2, packages: [{ package: 'top', version: '1.0.0' }, { package: 'a', version: '1.0.0' }, { ecosystem: 'wren', package: 'a', version: '1.0.0' }] }, { token: TOKENS.scanner }), 200);
    assert.deepEqual([await viaOf('A1'), await viaOf('A3')], [['top'], ['a']]);
  });

  test('the release that counts is the same version, not the same text', async () => {
    ok(await post('/releases', { ecosystem: 'heron', package: 'libz', version: '1.0', day: 0 }, feed), 201);
    ok(await post('/releases', { ecosystem: 'heron', package: 'app', version: '1.0', day: 0, requires: [{ package: 'libz', range: ANY }] }, feed), 201);
    await advise('A1', 'libz', null, { ecosystem: 'heron' });
    await runs('d1', { app: '0!1.0.0', libz: '1' }, 0, 'heron');
    assert.deepEqual(await viaOf('A1'), ['app']);
  });

  /** The example of the specification. */
  async function example(ecosystem = 'plain'): Promise<void> {
    const more = { ecosystem };
    for (const v of ['1.0.0', '1.1.0', '2.0.0']) await released('libz', v, [], more);
    for (const name of ['api', 'worker']) await released(name, '1.0.0', [['libz', range(null, '1.1.0')]], more);
    await released('api', '2.0.0', [['libz', range('1.1.0', null)]], more);
    await released('worker', '2.0.0', [['libz', range('1.1.0', '2.0.0')]], more);
    await advise('A1', 'libz', '1.1.0', more);
    await runs('d1', { libz: '1.0.0', api: '1.0.0', worker: '1.0.0' }, 0, ecosystem);
  }

  test('the example: three move together, or none', async () => {
    await example();
    assert.deepEqual(await moves(0, 3), ['d1 api 2.0.0', 'd1 libz 1.1.0', 'd1 worker 2.0.0']);
    assert.ok(!(await moves(1, 2)).some((u) => u.includes('libz'))); // no set that closes it fits
    assert.deepEqual(await moves(2, 1000), ['d1 api 2.0.0', 'd1 libz 1.1.0', 'd1 worker 2.0.0']);
    ok(await post('/yanks', { package: 'worker', version: '2.0.0', day: 3 }, feed), 200);
    assert.ok(!(await moves(3, 1000)).some((u) => u.includes('libz')));
  });

  for (const ecosystem of ['wren', 'heron', 'crane']) {
    test(`${ecosystem}: deployments that move together to the same versions share the slots`, async () => {
      await example(ecosystem);
      for (const id of ['d2', 'd3']) await runs(id, { libz: '1.0.0', api: '1.0.0', worker: '1.0.0' }, 0, ecosystem);
      const together = await plan(0, 3);
      assert.equal(slotsTaken(together), 3);
      assert.ok(together.some((u) => u.package === 'libz'));
    });
  }

  test('an upgrade to what requires an absent package is not allowed', async () => {
    await released('app', '1.0.0');
    await released('app', '2.0.0', [['libz', ANY]]);
    await advise('A1', 'app', '2.0.0');
    await runs('d1', { app: '1.0.0' });
    assert.deepEqual(await moves(0, 9), []);
    await released('app', '3.0.0', [], { day: 1 });
    assert.deepEqual(await moves(1, 9), ['d1 app 3.0.0']);
  });

  test('a requirement broken before forbids only what touches it', async () => {
    await released('libz', '1.0.0');
    await released('app', '1.0.0', [['libz', range('2.0.0', null)]]);   // broken as it runs
    await released('other', '1.0.0');
    await released('other', '1.1.0');
    await advise('A1', 'other', '1.1.0');
    await advise('A2', 'app', '1.1.0');
    await runs('d1', { libz: '1.0.0', app: '1.0.0', other: '1.0.0' });
    assert.deepEqual(await moves(0, 9), ['d1 other 1.1.0']);
    await released('app', '1.1.0', [['libz', range('2.0.0', null)]], { day: 1 });   // still broken, and now it would be touched
    assert.deepEqual(await moves(1, 9), ['d1 other 1.1.0']);
    await released('app', '1.2.0', [], { day: 2 });
    assert.deepEqual(await moves(2, 9), ['d1 app 1.2.0', 'd1 other 1.1.0']);
  });

  for (const ecosystem of ['wren', 'heron', 'crane']) {
    test(`${ecosystem}: the last slot is owed to a set that shares the others`, async () => {
      // api can only move together with libz. libz on d1 takes the first slot; on d2 it joins that
      // slot, so the pair on d2 costs the one slot that is left. Whatever moves opens something
      // worse: only rule 4 asks for any of it.
      const more = { ecosystem };
      for (const v of ['1.0.0', '2.0.0']) await released('libz', v, [], more);
      await released('api', '1.0.0', [['libz', range(null, '2.0.0')]], more);
      await released('api', '2.0.0', [['libz', range('2.0.0', null)]], more);
      await advise('A1', 'libz', '2.0.0', { ...more, severity: 1 });
      await advise('A2', 'api', '2.0.0', { ...more, severity: 1 });
      await advise('W1', 'libz', null, { ...more, severity: 100, ranges: [range('2.0.0', null)] });
      await advise('W2', 'api', null, { ...more, severity: 100, ranges: [range('2.0.0', null)] });
      await runs('d1', { libz: '1.0.0' }, 0, ecosystem);
      await runs('d2', { libz: '1.0.0', api: '1.0.0' }, 0, ecosystem);
      const joined = ['d1 libz 2.0.0', 'd2 api 2.0.0', 'd2 libz 2.0.0'];
      const planned = await moves(0, 2);
      assert.ok(planned.includes('d2 api 2.0.0') && planned.includes('d2 libz 2.0.0'), `both slots are owed: ${planned}`);
      assert.deepEqual(await moves(1, 3), joined);
      assert.deepEqual(await moves(2, 1), ['d1 libz 2.0.0']);          // the pair alone would take two
    });
  }

  for (const blockedBy of ['a-first', 'z-last']) {
    test(`many deployments that nothing can help do not keep the plan from helping others (${blockedBy})`, async () => {
      // Every blocked deployment runs libz, ten clients that could all follow it to 2.x, each in five
      // ways, and one client that never can. Trying to help one of them tries very many combinations.
      const blocked = Array.from({ length: 36 }, (_, i) => `d${String(i).padStart(2, '0')}`);
      const single = ['c1', 'e1', 'e2', 'e3'];      // helped by one upgrade, before and after the blocked ones
      const sets = ['c2', 'e4', 'e5', 'e6'];        // helped by three upgrades together
      await reset({
        deployments: [...blocked, ...single, ...sets].map((deployment_id) => ({ deployment_id, team_id: 't1', criticality: 1, windows: EVERY_DAY })),
      });
      const before = range(null, '2.0.0');
      const after = range('2.0.0', null);
      const newer = ['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0'];
      const clients = Array.from({ length: 10 }, (_, i) => `m${i}`);
      for (const version of ['1.0.0', ...newer]) await released('libz', version);
      for (const name of clients) {
        await released(name, '1.0.0', [['libz', before]]);
        for (const version of newer) await released(name, version, [['libz', after]]);
      }
      for (const version of ['1.0.0', ...newer]) await released(blockedBy, version, [['libz', before]]);
      await released('tool', '1.0.0');
      await released('tool', '1.1.0');
      for (const name of ['one', 'two']) {
        await released(name, '1.0.0', [['core', range(null, '2.0.0')]]);
        await released(name, '2.0.0', [['core', after]]);
      }
      for (const version of ['1.0.0', '2.0.0']) await released('core', version);
      await advise('A1', 'libz', '2.0.0');
      // The fix has a worse advisory than what it closes: nothing but rule 4 asks for it.
      await advise('A2', 'tool', '1.1.0', { severity: 1 });
      await advise('A3', 'core', '2.0.0', { severity: 1 });
      await advise('W2', 'tool', null, { severity: 100, ranges: [range('1.1.0', null)] });
      await advise('W3', 'core', null, { severity: 100, ranges: [range('2.0.0', null)] });
      const all = Object.fromEntries(['libz', blockedBy, ...clients].map((name) => [name, '1.0.0']));
      for (const id of blocked) await runs(id, all);
      for (const id of single) await runs(id, { tool: '1.0.0' });
      for (const id of sets) await runs(id, { core: '1.0.0', one: '1.0.0', two: '1.0.0' });
      for (const day of [0, 1]) {
        const planned = await moves(day, 1000);
        assert.deepEqual(planned.filter((u) => u.includes(' libz ')), [], 'libz cannot move on any of them');
        assert.deepEqual(planned.filter((u) => u.includes(' tool ')), single.map((id) => `${id} tool 1.1.0`).sort(), `day ${day}: one upgrade helps`);
        assert.deepEqual(planned.filter((u) => / (core|one|two) /.test(u)), sets.flatMap((id) => ['core', 'one', 'two'].map((name) => `${id} ${name} 2.0.0`)).sort(), `day ${day}: a set helps`);
      }
    });
  }

  test('a set may need a step that closes nothing itself, through a chain', async () => {
    // a1 needs b1 needs c1; closing a needs a2, which needs b2, which needs c2
    for (const n of [1, 2]) {
      await released('c', `${n}.0.0`);
      await released('b', `${n}.0.0`, [['c', range(`${n}.0.0`, `${n + 1}.0.0`)]]);
      await released('a', `${n}.0.0`, [['b', range(`${n}.0.0`, `${n + 1}.0.0`)]]);
    }
    await advise('A1', 'a', '2.0.0');
    await runs('d1', { a: '1.0.0', b: '1.0.0', c: '1.0.0' });
    assert.deepEqual(await moves(0, 3), ['d1 a 2.0.0', 'd1 b 2.0.0', 'd1 c 2.0.0']);
    refused(await post('/plans', { day: 0, slots: 3 }, { token: TOKENS.ops }), 409, 'already_planned');
  });
}

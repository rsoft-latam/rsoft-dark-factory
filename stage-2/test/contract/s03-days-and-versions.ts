import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, advisoryBody, exposures, get, invalid, moveTo, ok, plan, post, refused, release, reset, scan, summary,
} from './client.ts';

const feed = { token: TOKENS.feed };

export default function (): void {
  beforeEach(() => reset());

  test('a version is three numbers of at most 9 digits without leading zeros', async () => {
    for (const version of ['0.0.0', '0.0.1', '10.20.30', '999999999.999999999.999999999']) {
      ok(await post('/releases', { package: 'libz', version, day: 0 }, feed), 201);
    }
    const bad: unknown[] = [
      '', '1', '1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03', '1.2.00', 'v1.2.3', '1.2.3-rc1', '1.2.3+b', ' 1.2.3',
      '1.2.3 ', '1.2.3\n', '\n1.2.3', '1..3', '.1.2', '1.2.', '-1.2.3', '+1.2.3', '1.2.x', '1,2,3', '1e1.0.0', '0x1.0.0',
      '1000000000.0.0', '0.1000000000.0', '0.0.1000000000', '\u0661.\u0662.\u0663', null, 1, 1.2, true, ['1.2.3'], { v: '1.2.3' },
    ];
    for (const version of bad) {
      invalid(await post('/releases', { package: 'libz', version, day: 0 }, feed), `release ${JSON.stringify(version)}`);
      invalid(
        await post('/deployments/d1/scans', { day: 0, packages: [{ package: 'libz', version }] }, { token: TOKENS.scanner }),
        `scan ${JSON.stringify(version)}`,
      );
      if (version === null) continue; // null is an open end in a range
      for (const range of [{ introduced: version, fixed: null }, { introduced: null, fixed: version }]) {
        invalid(await post('/advisories', advisoryBody('A1', { ranges: [range] }), feed), `range ${JSON.stringify(range)}`);
      }
    }
  });

  test('versions compare as numbers, component by component', async () => {
    const ordered = [
      '0.0.9', '0.0.10', '0.2.0', '0.10.0', '1.9.0', '1.9.10', '1.10.0', '2.0.0', '10.0.0',
      '999999999.999999999.999999998', '999999999.999999999.999999999',
    ];
    for (let i = 1; i < ordered.length; i++) {
      const [older, newer] = [ordered[i - 1], ordered[i]];
      ok(await post('/advisories', advisoryBody(`ok${i}`, { ranges: [{ introduced: older, fixed: newer }] }), feed), 201);
      invalid(
        await post('/advisories', advisoryBody(`bad${i}`, { ranges: [{ introduced: newer, fixed: older }] }), feed),
        `introduced ${newer}, fixed ${older}`,
      );
      invalid(
        await post('/advisories', advisoryBody(`same${i}`, { ranges: [{ introduced: newer, fixed: newer }] }), feed),
        `introduced = fixed = ${newer}`,
      );
    }
  });

  test('a range includes introduced, leaves out fixed, and null is an open end', async () => {
    const versions = ['0.9.9', '1.0.0', '1.1.0', '1.1.9', '1.2.0', '1.10.0', '3.0.0'];
    for (const version of versions) await release('libz', version);
    const cases: [string, { introduced: string | null; fixed: string | null }[], string[]][] = [
      ['both', [{ introduced: '1.0.0', fixed: '1.2.0' }], ['1.0.0', '1.1.0', '1.1.9']],
      ['from', [{ introduced: '1.2.0', fixed: null }], ['1.2.0', '1.10.0', '3.0.0']],
      ['until', [{ introduced: null, fixed: '1.1.0' }], ['0.9.9', '1.0.0']],
      ['all', [{ introduced: null, fixed: null }], versions],
      ['two', [{ introduced: null, fixed: '1.0.0' }, { introduced: '1.2.0', fixed: '1.10.0' }], ['0.9.9', '1.2.0']],
      ['overlap', [{ introduced: '1.0.0', fixed: '1.1.9' }, { introduced: '1.1.0', fixed: '1.2.0' }], ['1.0.0', '1.1.0', '1.1.9']],
    ];
    for (const [id, ranges] of cases) await advise(id, { ranges });
    for (const version of versions) {
      await scan('d1', 0, { libz: version });
      const open = (await exposures()).map((e: { advisory_id: string }) => e.advisory_id);
      const expected = cases.filter(([, , inside]) => inside.includes(version)).map(([id]) => id).sort();
      assert.deepEqual(open, expected, `running ${version}`);
    }
  });

  test('day is an integer, 0 or more', async () => {
    for (const day of [-1, 1.5, '1', true, null, [], {}, undefined]) {
      invalid(await post('/releases', { package: 'libz', version: '1.0.0', day }, feed), `release on day ${day}`);
      invalid(await post('/plans', { day, slots: 1 }, { token: TOKENS.ops }), `plan on day ${day}`);
    }
  });

  test('a day below the highest accepted one is stale and changes nothing', async () => {
    await release('libz', '1.0.0', 5);
    await advise('A1', { day: 5 });
    await scan('d1', 5, { libz: '1.0.0' });
    const before = [await summary(), await exposures(), (await get('/deployments/d1')).json];

    const stale = async (path: string, body: object, token: string): Promise<void> =>
      refused(await post(path, body, { token }), 409, 'stale_time', path);
    await stale('/releases', { package: 'libz', version: '2.0.0', day: 4 }, TOKENS.feed);
    await stale('/advisories', advisoryBody('A2', { day: 4 }), TOKENS.feed);
    await stale('/advisories/A1/exploited', { day: 4 }, TOKENS.feed);
    await stale('/deployments/d1/scans', { day: 4, packages: [] }, TOKENS.scanner);
    await stale('/deployments/d1/changes', { day: 4, criticality: 5 }, TOKENS.ops);
    await stale('/tokens', { team_id: 't1', token: 'tok-new', day: 4 }, TOKENS.ops);
    await stale('/plans', { day: 4, slots: 1 }, TOKENS.ops);

    assert.deepEqual([await summary(), await exposures(), (await get('/deployments/d1')).json], before);
    refused(await get('/advisories/A2'), 404, 'not_found');
    ok(await get('/deployments/d1', TOKENS.t1), 200);
    await release('libz', '2.0.0', 5); // the same day is still accepted, and 2.0.0 was not released
    await plan(5, 1);
  });

  test('only a 200 or 201 raises the highest day', async () => {
    await release('libz', '1.0.0', 2);
    await advise('A1', { day: 2 });
    refused(await post('/releases', { package: 'libz', version: '1.0.0', day: 9 }, feed), 409, 'already_released');
    refused(await post('/advisories', advisoryBody('A1', { day: 9 }), feed), 409, 'already_exists');
    refused(
      await post('/deployments/d1/scans', { day: 9, packages: [{ package: 'libz', version: '7.0.0' }] }, { token: TOKENS.scanner }),
      409, 'unknown_release',
    );
    refused(await post('/tokens', { team_id: 't1', token: TOKENS.t2, day: 9 }, { token: TOKENS.ops }), 409, 'token_taken');
    refused(await post('/tokens', { team_id: 'nobody', token: 'fresh', day: 9 }, { token: TOKENS.ops }), 404, 'not_found');
    invalid(await post('/plans', { day: 9, slots: -1 }, { token: TOKENS.ops }));
    assert.equal((await summary()).day, 2);
    await moveTo(3);
    assert.equal((await summary()).day, 3);
  });

  test('every accepted kind of request raises the highest day', async () => {
    const seen: number[] = [];
    const steps: (() => Promise<unknown>)[] = [
      () => release('libz', '1.0.0', 1),
      () => advise('A1', { day: 2 }),
      () => post('/advisories/A1/exploited', { day: 3 }, feed),
      () => scan('d1', 4, { libz: '1.0.0' }),
      () => post('/deployments/d1/changes', { day: 5, criticality: 2 }, { token: TOKENS.ops }),
      () => post('/tokens', { role: 'feed', token: 'tok-feed-2', day: 6 }, { token: TOKENS.ops }),
      () => plan(7, 0),
    ];
    for (const step of steps) {
      await step();
      seen.push((await summary()).day);
    }
    assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
  });

  test('package names', async () => {
    for (const name of ['a', '0', 'a-', 'a--b', 'constructor', 'x'.repeat(64)]) await release(name, '1.0.0');
    for (const name of ['', '-a', 'A', 'a_b', 'a.b', 'a b', 'a\n', 'é', 'x'.repeat(65), null, 7, ['a']]) {
      invalid(await post('/releases', { package: name, version: '1.0.0', day: 0 }, feed), `release of ${JSON.stringify(name)}`);
      invalid(await post('/advisories', advisoryBody('A1', { package: name }), feed), `advisory on ${JSON.stringify(name)}`);
    }
  });

  test('ids, also those that mean something to a URL or to JavaScript', async () => {
    const ids = ['.', '..', '__proto__', 'constructor', 'toString', 'a:b.c-d_e', 'Z', '0', 'y'.repeat(64)];
    for (const id of ids) {
      refused(await get(`/advisories/${id}`), 404, 'not_found', id);
      await advise(id);
      assert.equal(ok(await get(`/advisories/${id}`), 200).json.advisory.advisory_id, id);
    }
    assert.equal(ok(await get('/advisories/a%3Ab%2Ec-d_e'), 200).json.advisory.advisory_id, 'a:b.c-d_e');
    for (const id of ['', 'a b', 'a/b', 'a\n', 'é', 'y'.repeat(65), null, 7]) {
      invalid(await post('/advisories', advisoryBody('x', { advisory_id: id }), feed), `advisory_id ${JSON.stringify(id)}`);
    }
    await reset({
      deployments: ids.map((id) => ({ deployment_id: id, team_id: 't1', criticality: 1, windows: [0] })),
    });
    for (const id of ids) {
      assert.equal(ok(await get(`/deployments/${id}`), 200).json.deployment.deployment_id, id);
      await scan(id, 0, {});
    }
    refused(await get('/deployments/hasOwnProperty'), 404, 'not_found');
  });
}

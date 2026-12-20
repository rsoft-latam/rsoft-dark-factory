import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { TOKENS, advise, change, exploit, exposures, get, invalid, moveTo, ok, post, refused, release, reset, scan, scanBody, send, summary } from './client.ts';

const scanner = { token: TOKENS.scanner };
const opened = async (query = '') =>
  (await exposures(query)).map((e: { deployment_id: string; version: string; opened_day: number }) => [e.deployment_id, e.version, e.opened_day]);
const deployment = async (id: string, query = '') => ok(await get(`/deployments/${id}${query}`), 200).json.deployment;
const versions = (d: { packages: { version: string }[] }): string[] => d.packages.map((p) => p.version);

export default function (): void {
  beforeEach(async () => {
    await reset();
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) await release('libz', version);
    await advise('A1');                                               // from 1.0.0 up to 1.2.0
  });

  test('a scan may be 14 days late and no more', async () => {
    await moveTo(20);
    refused(await post('/deployments/d1/scans', scanBody(5, { libz: '1.0.0' }), scanner), 409, 'stale_time');
    const late = await scan('d1', 6, { libz: '1.0.0' });
    assert.deepEqual([versions(late.json.deployment), late.json.deployment.last_scan_day], [['1.0.0'], 6]);
    assert.equal((await summary()).day, 20);                          // it does not move the day
    assert.deepEqual(await opened(), [['d1', '1.0.0', 6]]);
    refused(await post('/advisories/A1/exploited', { day: 19 }, { token: TOKENS.feed }), 409, 'stale_time'); // nothing else may be late
    refused(await post('/deployments/d1/changes', { day: 19, criticality: 1 }, { token: TOKENS.ops }), 409, 'stale_time');
    refused(await post('/deployments/d2/scans', scanBody(6, { libz: '9.0.0' }), scanner), 409, 'unknown_release');
    await scan('d2', 34, {});
    refused(await post('/deployments/d1/scans', scanBody(19, {}), scanner), 409, 'stale_time');
    await scan('d1', 20, {});
  });

  test('a late scan changes what runs only until the next scan', async () => {
    await scan('d1', 2, { libz: '1.0.0' });
    await scan('d1', 10, { libz: '1.0.0' });
    assert.deepEqual(await opened(), [['d1', '1.0.0', 2]]);
    const late = await scan('d1', 5, { libz: '1.2.0' });              // it was fixed from day 5 to day 10
    assert.deepEqual([versions(late.json.deployment), late.json.deployment.last_scan_day], [['1.0.0'], 10]);
    assert.deepEqual(await opened(), [['d1', '1.0.0', 10]]);          // so what is open now is a newer exposure
    assert.deepEqual([await opened('?as_of=4'), await opened('?as_of=5'), await opened('?as_of=9')], [[['d1', '1.0.0', 2]], [], []]);
    assert.deepEqual([(await deployment('d1', '?as_of=7')).last_scan_day, versions(await deployment('d1', '?as_of=7'))], [5, ['1.2.0']]);
    await scan('d1', 5, { libz: '1.1.0' });                           // of two scans of a day the one accepted later counts,
    assert.deepEqual(await opened(), [['d1', '1.0.0', 5]]);           // and between the two it was fixed: new on day 5
    assert.deepEqual(await opened('?as_of=7'), [['d1', '1.1.0', 5]]);
    await scan('d1', 3, {});                                          // out of order among the late ones
    assert.deepEqual(await opened(), [['d1', '1.0.0', 5]]);
  });

  test('a late scan of a day comes after everything accepted with that day', async () => {
    await scan('d1', 4, { libz: '1.0.0' });
    ok(await post('/advisories/A1/amendments', { day: 5, ranges: [{ introduced: '1.1.0', fixed: null }] }, { token: TOKENS.feed }), 200);
    await moveTo(9);
    await scan('d1', 5, { libz: '1.1.0' });
    assert.deepEqual(await opened(), [['d1', '1.1.0', 5]]);
    assert.deepEqual(await opened('?as_of=4'), [['d1', '1.0.0', 4]]);
    ok(await post('/advisories/A1/withdrawal', { day: 12 }, { token: TOKENS.feed }), 200);
    await scan('d2', 11, { libz: '1.1.0' });                          // before the withdrawal, learned after it
    await scan('d3', 12, { libz: '1.1.0' });
    assert.deepEqual(await opened(), []);
    assert.deepEqual(await opened('?as_of=11'), [['d1', '1.1.0', 5], ['d2', '1.1.0', 11]]);
  });

  test('a late scan may come before the first one', async () => {
    await moveTo(8);
    await scan('d1', 8, { libz: '1.0.0' });
    assert.deepEqual(await opened(), [['d1', '1.0.0', 8]]);
    await scan('d1', 3, { libz: '1.0.0' });
    const [one] = await exposures();
    assert.deepEqual([one.opened_day, one.fix_by], [3, 33]);
    assert.equal((await deployment('d1', '?as_of=2')).last_scan_day, null);
    assert.equal((await deployment('d1', '?as_of=7')).last_scan_day, 3);
  });

  test('a late scan is repeated from its key', async () => {
    await moveTo(10);
    const first = await post('/deployments/d1/scans', scanBody(2, { libz: '1.0.0' }), { ...scanner, key: 'late' });
    ok(first, 200);
    await moveTo(40);
    const again = await post('/deployments/d1/scans', scanBody(2, { libz: '1.0.0' }), { ...scanner, key: 'late' });
    assert.deepEqual([again.status, again.json], [200, first.json]);
  });

  test('known: a day as it was known at the end of another', async () => {
    await scan('d1', 2, { libz: '1.0.0' });
    await moveTo(5);
    await scan('d2', 3, { libz: '1.0.0' });                           // accepted while the day was 5
    await moveTo(6);
    await scan('d2', 2, { libz: '1.1.0' });                           // accepted while the day was 6
    await exploit('A1', 8);
    await moveTo(9);
    await scan('d3', 4, { libz: '1.0.0' });
    const at = async (asOf: number, known?: number) => (await opened(`?as_of=${asOf}${known === undefined ? '' : `&known=${known}`}`)).map((e: unknown[]) => [e[0], e[2]]);
    assert.deepEqual(await at(4, 4), [['d1', 2]]);
    assert.deepEqual(await at(4, 5), [['d1', 2], ['d2', 3]]);
    assert.deepEqual(await at(4, 6), [['d1', 2], ['d2', 2]]);
    assert.deepEqual(await at(4, 8), [['d1', 2], ['d2', 2]]);
    assert.deepEqual(await at(4, 9), [['d1', 2], ['d2', 2], ['d3', 4]]);
    assert.deepEqual(await at(4), await at(4, 9));
    assert.deepEqual(await at(2, 5), [['d1', 2]]);
    const { day, open_exposures } = ok(await get('/summary?as_of=4&known=5'), 200).json;
    assert.deepEqual([day, open_exposures], [4, 2]);
    assert.equal(ok(await get('/summary?as_of=8&known=8'), 200).json.exploited_open, 2);
    // what was known on a day does not change any more
    const before = (await get('/exposures?as_of=4&known=8')).text;
    await scan('d3', 4, {});
    await scan('d1', 2, {});
    await moveTo(12);
    assert.equal((await get('/exposures?as_of=4&known=8')).text, before);
    // and the other parameters apply as well
    assert.deepEqual(await opened('?as_of=4&known=8&deployment_id=d2'), [['d2', '1.0.0', 2]]);
    assert.deepEqual(await opened('?as_of=4&known=8&limit=1&after=d1/A1'), [['d2', '1.0.0', 2]]);
    assert.deepEqual(await opened('?as_of=4&known=8&ecosystem=wren'), []);
  });

  test('known needs as_of and lies between it and the highest day', async () => {
    await moveTo(10);
    for (const path of ['/exposures', '/summary']) {
      for (const query of ['known=5', 'known=10', 'as_of=5&known=4', 'as_of=5&known=11', 'as_of=5&known=', 'as_of=5&known=x', 'as_of=5&known=7.5', 'as_of=5&known=-1', 'as_of=11&known=11', 'as_of=x&known=5']) {
        invalid(await get(`${path}?${query}`), `${path}?${query}`);
      }
      for (const query of ['as_of=5&known=5', 'as_of=5&known=10', 'as_of=10&known=10', 'known=3&as_of=0']) ok(await get(`${path}?${query}`), 200);
    }
    refused(await get('/summary?as_of=5&known=5', TOKENS.t1), 403, 'forbidden');
    ok(await get('/exposures?as_of=5&known=5', TOKENS.t1), 200);
  });

  test('a refused request is no cut', async () => {
    await scan('d1', 2, { libz: '1.0.0' });
    refused(await post('/releases', { package: 'libz', version: '1.0.0', day: 9 }, { token: TOKENS.feed }), 409, 'already_released');
    await scan('d2', 2, { libz: '1.0.0' });
    await change('d1', { day: 4, criticality: 1 });
    await scan('d3', 2, { libz: '1.0.0' });
    assert.deepEqual((await opened('?as_of=2&known=3')).map((e: unknown[]) => e[0]), ['d1', 'd2']);
    assert.deepEqual((await opened('?as_of=2&known=4')).map((e: unknown[]) => e[0]), ['d1', 'd2', 'd3']);
  });

  test('what was known travels with an export', async () => {
    await scan('d1', 2, { libz: '1.0.0' });
    await moveTo(5);
    await scan('d2', 3, { libz: '1.0.0' });
    await moveTo(7);
    await scan('d1', 1, { libz: '1.1.0' });
    ok(await post('/acceptances', { deployment_id: 'd1', advisory_id: 'A1', until: 9, day: 7 }, { token: TOKENS.ops }), 201);
    ok(await post('/advisories/A1/amendments', { day: 8, severity: 95 }, { token: TOKENS.feed }), 200);
    const pairs = Array.from({ length: 9 }, (_, a) => Array.from({ length: 9 - a }, (_, i) => `as_of=${a}&known=${a + i}`)).flat();
    const look = async (): Promise<string[]> => Promise.all(pairs.flatMap((q) => ['/exposures', '/summary'].map(async (p) => (await get(`${p}?${q}`)).text)));
    const before = await look();
    const text = ok(await send('GET', '/_test/export', undefined), 200).text;
    await reset();
    ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
    assert.deepEqual(await look(), before);
    await scan('d1', 0, {});
    assert.deepEqual((await look()).filter((_, i) => !pairs[i >> 1].endsWith('known=8')), before.filter((_, i) => !pairs[i >> 1].endsWith('known=8')));
  });

  test('a document of the stage-3 service goes on here, and what was known before is closed', async () => {
    const before = JSON.parse(readFileSync(new URL('stage-3-export.json', import.meta.url), 'utf8')) as {
      requests: { path: string; caller: keyof typeof TOKENS; key: string; body: unknown; status: number; answer: unknown }[];
      past: { summary: object; exposures: object[] }[]; shown: { advisories: object[] }; document: object;
    };
    ok(await send('POST', '/_test/import', before.document), 204);
    const asNow = (e: object): object => ({ ...e, accepted_until: null });
    const past = async (): Promise<void> => {
      for (const [day, then] of before.past.entries()) {
        assert.deepEqual((await get(`/summary?as_of=${day}`)).json, then.summary, `day ${day}`);
        assert.deepEqual((await get(`/exposures?as_of=${day}`)).json.exposures, then.exposures.map(asNow), `day ${day}`);
        for (let known = day; known < 10; known++) invalid(await get(`/exposures?as_of=${day}&known=${known}`), `as of ${day}, known on ${known}`);
        assert.deepEqual((await get(`/exposures?as_of=${day}&known=10`)).json.exposures, then.exposures.map(asNow), `day ${day}`);
      }
    };
    await past();
    for (const [i, id] of ['A1', 'A2'].entries()) assert.deepEqual((await get(`/advisories/${id}`)).json.advisory, { ...before.shown.advisories[i], amended_day: null, withdrawn_day: null });
    for (const { path, caller, key, body, status, answer } of before.requests) {
      const again = await post(path, body, { token: TOKENS[caller], key });
      assert.deepEqual([again.status, again.json], [status, answer], `${path} ${key}`);
    }
    const heron = (day: number, version: string): object => ({ day, packages: [{ ecosystem: 'heron', package: 'libz', version }] });
    refused(await post('/deployments/d2/scans', heron(9, '1.0'), scanner), 409, 'stale_time');
    ok(await post('/deployments/d2/scans', heron(12, '1.0'), scanner), 200);
    refused(await post('/deployments/d1/scans', heron(9, '1.0'), scanner), 409, 'stale_time'); // the floor stays
    ok(await post('/deployments/d1/scans', heron(10, '1.1'), scanner), 200);
    const floor = async (): Promise<void> => {
      invalid(await get('/summary?as_of=3&known=9'));
      ok(await get('/summary?as_of=3&known=11'), 200);
      refused(await post('/deployments/d3/scans', heron(9, '1.0'), scanner), 409, 'stale_time');
    };
    await floor();
    const text = ok(await send('GET', '/_test/export', undefined), 200).text;
    await reset();
    ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
    await floor();
    const edited = JSON.stringify(before.document).replace('libz', 'libx');
    invalid(await send('POST', '/_test/import', undefined, { raw: edited }), 'edited');
    await floor();
  });

  for (const stage of [1, 2, 3]) {
    const { document, shown } = JSON.parse(readFileSync(new URL(`stage-${stage}-export.json`, import.meta.url), 'utf8')) as {
      document: object; shown: { summary: { day: number } };
    };
    const floor = shown.summary.day;
    const exploited = async (query: string): Promise<boolean> =>
      (await exposures(query)).find((e: { advisory_id: string }) => e.advisory_id === 'A1').exploited;

    for (const [about, flagged, since] of [['before', floor + 3, 1], ['on', floor, floor], ['after', floor + 3, floor + 2]] as [string, number, number][]) {
      test(`stage ${stage} taken over on day ${floor}: an exploit found to have begun ${about} that day`, async () => {
        ok(await send('POST', '/_test/import', document), 204);
        const reply = ok(await post('/advisories/A1/exploited', { day: flagged, since }, { token: TOKENS.feed }), 200);
        assert.equal(reply.json.advisory.exploited_day, since);
        await moveTo(floor + 5);
        const look = async (): Promise<void> => {
          for (let day = floor; day <= floor + 5; day++) {
            assert.equal(await exploited(`?as_of=${day}`), since <= day, `as of day ${day}`);
            for (let known = day; known <= floor + 5; known++) {
              assert.equal(await exploited(`?as_of=${day}&known=${known}`), since <= day && flagged <= known, `as of day ${day}, known on ${known}`);
            }
            const [list, sum] = [await exposures(`?as_of=${day}`), ok(await get(`/summary?as_of=${day}`), 200).json];
            assert.deepEqual([sum.open_exposures, sum.exploited_open], [list.length, list.filter((e: { exploited: boolean }) => e.exploited).length], `day ${day}`);
          }
          assert.equal(await exploited(''), true);
          if (stage < 3) invalid(await get(`/exposures?as_of=${floor - 1}`));
          else assert.equal(await exploited(`?as_of=${floor - 1}`), since <= floor - 1);
        };
        await look();
        const text = ok(await send('GET', '/_test/export', undefined), 200).text;
        await reset();
        ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
        await look();
      });
    }

    test(`stage ${stage} taken over on day ${floor}: everything new works from there`, async () => {
      ok(await send('POST', '/_test/import', document), 204);
      const ops = { token: TOKENS.ops };
      const feed = { token: TOKENS.feed };
      const [first] = await exposures();
      const { deployment_id, advisory_id } = first;
      const { packages } = await deployment(deployment_id);
      const about = { deployment_id, advisory_id };
      ok(await post('/acceptances', { ...about, day: floor, until: floor + 1 }, ops), 201);
      await moveTo(floor + 4);
      ok(await post(`/deployments/${deployment_id}/scans`, { day: floor, packages: [] }, scanner), 200);       // late, on the first day there is
      ok(await post(`/deployments/${deployment_id}/scans`, { day: floor + 2, packages }, scanner), 200);
      ok(await post(`/advisories/${advisory_id}/amendments`, { day: floor + 5, severity: 100 }, feed), 200);
      const seen = async (query: string) =>
        (await exposures(`${query}&deployment_id=${deployment_id}`)).filter((e: { advisory_id: string }) => e.advisory_id === advisory_id)
          .map((e: { opened_day: number; fix_by: number; accepted_until: number | null }) => [e.opened_day, e.fix_by, e.accepted_until]);
      const look = async (): Promise<void> => {
        assert.deepEqual(await seen(`?as_of=${floor}&known=${floor}`), [[first.opened_day, first.fix_by, floor + 1]]);
        assert.deepEqual(await seen(`?as_of=${floor}`), []);
        assert.deepEqual((await seen(`?as_of=${floor + 2}`)).map((e: unknown[]) => e[0]), [floor + 2]);
        assert.deepEqual(await seen(`?as_of=${floor + 5}`), [[floor + 2, floor + 9, null]]);
      };
      await look();
      ok(await post(`/advisories/${advisory_id}/withdrawal`, { day: floor + 6 }, feed), 200);
      assert.deepEqual(await seen(`?as_of=${floor + 6}`), []);
      const text = ok(await send('GET', '/_test/export', undefined), 200).text;
      await reset();
      ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
      await look();
      assert.equal((await summary()).day, floor + 6);
      ok(await post('/plans', { day: floor + 7, slots: 3 }, ops), 201);
    });
  }
}

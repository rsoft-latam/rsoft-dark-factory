import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { TOKENS, advise, change, exploit, get, invalid, moveTo, ok, plan, post, refused, release, reset, scan, send, summary } from './client.ts';

interface Earlier {
  requests: { path: string; caller: keyof typeof TOKENS; key: string; body: unknown; status: number; answer: unknown }[];
  shown: { summary: { day: number }; exposures: { package: string }[]; deployments: object[]; advisories: object[] };
  document: Record<string, unknown>;
}
const earlier = (stage: number): Earlier => JSON.parse(readFileSync(new URL(`stage-${stage}-export.json`, import.meta.url), 'utf8'));
const load = (document: unknown) => send('POST', '/_test/import', document);
const listed = async (query: string, token: string = TOKENS.ops) =>
  ok(await get(`/exposures?${query}`, token), 200).json.exposures.map((e: { deployment_id: string; advisory_id: string }) => `${e.deployment_id}/${e.advisory_id}`);

export default function (): void {
  beforeEach(() => reset());

  /** d1 opens A1 on day 2, loses it on day 5, opens it again on day 9. */
  async function story(): Promise<void> {
    await release('libz', '1.0.0', 1);
    await release('libz', '1.1.0', 1);
    await release('libz', '1.2.0', 1);
    await advise('A1', { day: 1, severity: 90 });
    await scan('d1', 2, { libz: '1.0.0' });
    await exploit('A1', 4);
    await scan('d1', 5, { libz: '1.2.0' });
    await change('d1', { day: 6, criticality: 5, windows: [6] });
    await scan('d1', 9, { libz: '1.0.0' });
    await scan('d1', 9, { libz: '1.1.0' }); // the last word of the day counts
    await moveTo(20);
  }

  test('exposures, summary and deployments as they stood at the end of a day', async () => {
    await story();
    const row = { deployment_id: 'd1', advisory_id: 'A1', ecosystem: 'plain', package: 'libz', version: '1.0.0', via: ['libz'], opened_day: 2, fix_by: 9, exploited: false, overdue: false, accepted_until: null };
    const again = { ...row, version: '1.1.0', opened_day: 9, fix_by: 16, exploited: true };
    const expected: [number, object[], number][] = [
      [0, [], 0], [1, [], 0], [2, [row], 3 * 90], [3, [row], 3 * 90], [4, [{ ...row, exploited: true }], 3 * 90 * 10], [5, [], 0], [8, [], 0],
      [9, [again], 5 * 90 * 10], [16, [again], 5 * 90 * 10], [17, [{ ...again, overdue: true }], 5 * 90 * 50], [20, [{ ...again, overdue: true }], 5 * 90 * 50],
    ];
    const look = async (): Promise<void> => {
      for (const [day, exposures, risk] of expected) {
        assert.deepEqual(ok(await get(`/exposures?as_of=${day}`), 200).json, { exposures, has_more: false }, `day ${day}`);
        const open = exposures as { exploited: boolean; overdue: boolean }[];
        assert.deepEqual(ok(await get(`/summary?as_of=${day}`), 200).json, {
          day, open_exposures: open.length, overdue: open.filter((e) => e.overdue).length, exploited_open: open.filter((e) => e.exploited).length, risk,
        }, `day ${day}`);
      }
      const then = async (day: number) => {
        const { criticality, windows, packages, last_scan_day } = ok(await get(`/deployments/d1?as_of=${day}`), 200).json.deployment;
        return [criticality, windows, packages.map((p: { version: string }) => p.version), last_scan_day];
      };
      assert.deepEqual(await then(1), [3, [0, 3], [], null]);
      assert.deepEqual(await then(4), [3, [0, 3], ['1.0.0'], 2]);
      assert.deepEqual(await then(5), [3, [0, 3], ['1.2.0'], 5]);
      assert.deepEqual(await then(6), [5, [6], ['1.2.0'], 5]);
      assert.deepEqual(await then(9), [5, [6], ['1.1.0'], 9]);
      assert.deepEqual(await then(20), await then(9));
    };
    await look();
    const text = ok(await send('GET', '/_test/export', undefined), 200).text;
    await reset();
    ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
    await look(); // the history travels with the export
    assert.deepEqual((await get('/exposures')).json, (await get('/exposures?as_of=20')).json);
    assert.deepEqual(await summary(), (await get('/summary?as_of=20')).json);
  });

  test('an earlier day never changes again, and the present day still does', async () => {
    await story();
    const before = [(await get('/exposures?as_of=19')).text, (await get('/summary?as_of=19')).text, (await get('/deployments/d1?as_of=19')).text];
    assert.equal((await get('/summary?as_of=20')).json.open_exposures, 1);
    await advise('A2', { day: 20 });
    assert.equal((await get('/summary?as_of=20')).json.open_exposures, 2);
    await scan('d1', 20, {});
    await change('d1', { day: 20, criticality: 1 });
    assert.equal((await get('/summary?as_of=20')).json.open_exposures, 0);
    await plan(21, 5);
    assert.deepEqual([(await get('/exposures?as_of=19')).text, (await get('/summary?as_of=19')).text, (await get('/deployments/d1?as_of=19')).text], before);
  });

  test('the other parameters apply to the past as well', async () => {
    await release('libz', '1.0.0');
    ok(await post('/releases', { ecosystem: 'heron', package: 'libz', version: '1.0', day: 0 }, { token: TOKENS.feed }), 201);
    for (const id of ['A1', 'A2', 'A3']) await advise(id);
    await advise('H1', { ecosystem: 'heron', ranges: [{ introduced: null, fixed: null }] });
    for (const id of ['d1', 'd2', 'd3']) {
      ok(await post(`/deployments/${id}/scans`, { day: 1, packages: [{ package: 'libz', version: '1.0.0' }, { ecosystem: 'heron', package: 'libz', version: '1.0' }] }, { token: TOKENS.scanner }), 200);
    }
    for (const id of ['d1', 'd2', 'd3']) await scan(id, 2, {});
    const all = ['d1', 'd2', 'd3'].flatMap((d) => ['A1', 'A2', 'A3', 'H1'].map((a) => `${d}/${a}`));
    assert.deepEqual(await listed(''), []);
    assert.deepEqual(await listed('as_of=1'), all);
    assert.deepEqual(await listed('as_of=1', TOKENS.t1), all.slice(0, 8));
    assert.deepEqual(await listed('as_of=1&deployment_id=d2'), all.slice(4, 8));
    assert.deepEqual(await listed('as_of=1&ecosystem=heron'), ['d1/H1', 'd2/H1', 'd3/H1']);
    assert.deepEqual(await listed('as_of=1&after=d2/A2&limit=3'), all.slice(6, 9));
    assert.equal((await get('/exposures?as_of=1&limit=12')).json.has_more, false);
    assert.equal((await get('/exposures?as_of=1&limit=11')).json.has_more, true);
    refused(await get('/exposures?as_of=1&deployment_id=d3', TOKENS.t1), 404, 'not_found');
  });

  test('as_of is a day from 0 to the highest accepted one', async () => {
    await story();
    for (const path of ['/exposures', '/summary', '/deployments/d1']) {
      for (const bad of ['', '21', '-1', '1.5', 'x', '1e1', '0x1', '+1', ' 1', '1 ', 'null', '99999999999999999999']) invalid(await get(`${path}?as_of=${encodeURIComponent(bad)}`), `${path} as of "${bad}"`);
      ok(await get(`${path}?as_of=0`), 200);
      ok(await get(`${path}?as_of=20`), 200);
      refused(await get(`${path}?as_of=99`, null), 401, 'unauthenticated');
    }
    refused(await get('/summary?as_of=1', TOKENS.t1), 403, 'forbidden');
    refused(await get('/deployments/d3?as_of=99', TOKENS.t1), 404, 'not_found');
    refused(await get('/deployments/nope?as_of=99'), 404, 'not_found');
    ok(await get('/deployments/d1?as_of=3', TOKENS.t1), 200);
    ok(await get('/exposures?as_of=3', TOKENS.t1), 200);
    invalid(await get('/exposures?limit=0&as_of=99'));
  });

  for (const stage of [1, 2]) {
    test(`a document of the stage-${stage} service goes on here, and its past is closed`, async () => {
      const before = earlier(stage);
      const { day } = before.shown.summary;
      ok(await load(before.document), 204);
      const plain = (row: object): object => ({ ecosystem: 'plain', ...row });
      const shown = async (query: string): Promise<void> => {
        assert.deepEqual((await get(`/summary${query}`)).json, before.shown.summary);
        assert.deepEqual((await get(`/exposures${query}`)).json.exposures, before.shown.exposures.map((e) => ({ ...plain(e), via: [e.package], accepted_until: null })));
      };
      await shown('');
      await shown(`?as_of=${day}`);
      const floor = async (): Promise<void> => {
        for (const path of ['/exposures', '/summary', '/deployments/d1']) {
          for (let d = 0; d < day; d++) invalid(await get(`${path}?as_of=${d}`), `${path} as of day ${d}`);
          ok(await get(`${path}?as_of=${day}`), 200);
        }
      };
      await floor();
      for (const { path, caller, key, body, status, answer } of before.requests) {
        const again = await post(path, body, { token: TOKENS[caller], key });
        assert.deepEqual([again.status, again.json], [status, answer], `${path} ${key}`);
      }
      // it goes on: the day of the transfer stays readable, and so does the floor, also through an export of this stage
      await scan('d1', day + 2, {});
      await shown(`?as_of=${day}`);
      const text = ok(await send('GET', '/_test/export', undefined), 200).text;
      await reset();
      ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
      await floor();
      await shown(`?as_of=${day}`);
      assert.equal((await get(`/summary?as_of=${day + 1}`)).json.open_exposures, (before.shown.exposures).length);
      assert.deepEqual((await get('/exposures?deployment_id=d1')).json.exposures, []);
    });
  }

  test('an edited document of the stage-2 service is 422', async () => {
    const text = JSON.stringify(earlier(2).document);
    for (const [from, to] of [['1.1', '1.3'], ['d1', 'd9'], ['{', '{"extra":1,'], ['exposure-state/2', 'exposure-state/3']]) {
      assert.ok(text.includes(from), from);
      invalid(await send('POST', '/_test/import', undefined, { raw: text.replace(from, to) }), `${from} made ${to}`);
    }
  });
}

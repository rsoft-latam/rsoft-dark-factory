import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, exploit, exposures, get, invalid, moveTo, ok, refused, release, reset, scan, summary,
} from './client.ts';

const pair = (e: { deployment_id: string; advisory_id: string }): string => `${e.deployment_id}/${e.advisory_id}`;

export default function (): void {
  beforeEach(() => reset());

  test('opens through a scan and through a publication', async () => {
    await release('libz', '1.0.0');
    await advise('A1', { day: 2 });
    await scan('d1', 4, { libz: '1.0.0' });
    const first = {
      deployment_id: 'd1', advisory_id: 'A1', ecosystem: 'plain', package: 'libz', version: '1.0.0',
      via: ['libz'], opened_day: 4, fix_by: 34, exploited: false, overdue: false, accepted_until: null,
    };
    assert.deepEqual(ok(await get('/exposures'), 200).json, { exposures: [first], has_more: false });
    await advise('A0', { day: 6, severity: 90 });
    assert.deepEqual(await exposures(), [{ ...first, advisory_id: 'A0', opened_day: 6, fix_by: 13 }, first]);
    await advise('B1', { day: 6, package: 'other' });
    assert.equal((await exposures()).length, 2);
  });

  test('the fix-by day follows the severity', async () => {
    await release('libz', '1.0.0');
    const cases = [[100, 7], [90, 7], [89, 30], [70, 30], [69, 90], [40, 90], [39, 180], [0, 180]];
    for (const [severity] of cases) await advise(`S${severity}`, { severity });
    await scan('d1', 10, { libz: '1.0.0' });
    const seen = new Map((await exposures()).map((e: { advisory_id: string; fix_by: number }) => [e.advisory_id, e.fix_by]));
    assert.deepEqual(seen, new Map(cases.map(([s, days]): [string, number] => [`S${s}`, 10 + days]).sort(([a], [b]) => (a < b ? -1 : 1))));
  });

  test('closes when it stops holding and is new when it holds again', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) await release('libz', version);
    await advise('A1');
    await scan('d1', 1, { libz: '1.0.0' });
    await scan('d1', 5, { libz: '1.1.0' }); // another version inside the range: the same exposure
    const [still] = await exposures();
    assert.deepEqual([still.version, still.opened_day, still.fix_by], ['1.1.0', 1, 31]);
    await scan('d1', 6, { libz: '1.1.0' });
    assert.deepEqual(await exposures(), [still]);
    await scan('d1', 7, { libz: '1.2.0' });
    assert.deepEqual(await exposures(), []);
    await scan('d1', 9, { libz: '1.0.0' });
    assert.deepEqual((await exposures()).map((e: { opened_day: number; fix_by: number }) => [e.opened_day, e.fix_by]), [[9, 39]]);
    await scan('d1', 10, {}); // not running the package closes it too
    assert.deepEqual(await exposures(), []);
    await scan('d1', 10, { libz: '1.0.0' });
    assert.equal((await exposures())[0].opened_day, 10);
  });

  test('moving from one range of an advisory into another keeps the exposure', async () => {
    for (const version of ['1.0.0', '2.0.0', '3.0.0']) await release('libz', version);
    await advise('A1', { ranges: [{ introduced: '1.0.0', fixed: '1.5.0' }, { introduced: '3.0.0', fixed: null }] });
    await scan('d1', 1, { libz: '1.0.0' });
    await scan('d1', 2, { libz: '3.0.0' });
    const [one] = await exposures();
    assert.deepEqual([one.version, one.opened_day], ['3.0.0', 1]);
    await scan('d1', 3, { libz: '2.0.0' });
    assert.deepEqual(await exposures(), []);
  });

  test('is overdue once the highest day is past the fix-by day', async () => {
    await release('libz', '1.0.0');
    await advise('A1', { severity: 95 });
    await scan('d1', 0, { libz: '1.0.0' });
    await moveTo(7);
    assert.equal((await exposures())[0].overdue, false);
    assert.equal((await summary()).overdue, 0);
    await moveTo(8);
    assert.equal((await exposures())[0].overdue, true);
    assert.equal((await summary()).overdue, 1);
  });

  test('is listed by deployment, then advisory, character by character', async () => {
    const ids = ['d', 'd-1', 'd.1', 'd0', 'd:1', 'D', 'd_1', 'e'];
    await reset({ deployments: ids.map((id) => ({ deployment_id: id, team_id: 't1', criticality: 1, windows: [0] })) });
    await release('libz', '1.0.0');
    const advisories = ['a', 'A', 'a-1', 'a0', 'B', '_'];
    for (const id of advisories) await advise(id);
    for (const id of ids) await scan(id, 0, { libz: '1.0.0' });
    const expected = [...ids].sort().flatMap((d) => [...advisories].sort().map((a) => `${d}/${a}`));
    assert.deepEqual((await exposures()).map(pair), expected);

    // every page size walks the same list, and every position is a valid place to continue from
    for (const limit of [1, 7, 47, 48, 49, 500]) {
      const walked: string[] = [];
      for (let after = ''; ;) {
        const { exposures: page, has_more } = ok(await get(`/exposures?limit=${limit}${after}`), 200).json;
        walked.push(...page.map(pair));
        assert.equal(has_more, walked.length < expected.length, `limit ${limit} after ${walked.length}`);
        if (!has_more) break;
        assert.equal(page.length, limit);
        after = `&after=${encodeURIComponent(walked.at(-1) as string)}`;
      }
      assert.deepEqual(walked, expected, `limit ${limit}`);
    }
    // the place to continue from need not be an open exposure, and "/" need not be escaped
    assert.deepEqual((await exposures('?after=d/zzz')).map(pair), expected.filter((p) => !p.startsWith('D/') && !p.startsWith('d/')));
    assert.deepEqual(await exposures('?after=z/z'), []);
    assert.deepEqual((await exposures('?after=0/0')).map(pair), expected);
    assert.deepEqual((await exposures('?deployment_id=d-1&after=d-1/a')).map(pair), ['d-1/a-1', 'd-1/a0']);
    assert.deepEqual((await exposures('?deployment_id=d&after=d-1/a')).map(pair), []);
    assert.deepEqual((await exposures('?deployment_id=d%3A1&limit=1')).map(pair), ['d:1/A']);
  });

  test('the default limit is 100', async () => {
    await release('libz', '1.0.0');
    for (let i = 0; i < 101; i++) await advise(`A${i}`);
    await scan('d1', 0, { libz: '1.0.0' });
    const reply = (await get('/exposures')).json;
    assert.equal(reply.exposures.length, 100);
    assert.equal(reply.has_more, true);
    const next = (await get(`/exposures?after=${pair(reply.exposures[99])}`)).json;
    assert.equal(next.exposures.length, 1);
    assert.equal(next.has_more, false);
    assert.equal((await get('/exposures?limit=101')).json.has_more, false);
  });

  test('a team sees its own', async () => {
    await release('libz', '1.0.0');
    await advise('A1');
    for (const id of ['d1', 'd2', 'd3']) await scan(id, 0, { libz: '1.0.0' });
    assert.deepEqual((await exposures()).map(pair), ['d1/A1', 'd2/A1', 'd3/A1']);
    assert.deepEqual((await exposures('', TOKENS.t1)).map(pair), ['d1/A1', 'd2/A1']);
    assert.deepEqual((await exposures('', TOKENS.t2)).map(pair), ['d3/A1']);
    assert.deepEqual((await exposures('?deployment_id=d2', TOKENS.t1)).map(pair), ['d2/A1']);
    assert.equal((await get('/exposures?limit=2', TOKENS.t1)).json.has_more, false); // d3's is not t1's "more"
    refused(await get('/exposures?deployment_id=d3', TOKENS.t1), 404, 'not_found');
    refused(await get('/exposures?deployment_id=nope', TOKENS.t1), 404, 'not_found');
    refused(await get('/exposures?deployment_id=nope'), 404, 'not_found');
  });

  test('an invalid query is 422', async () => {
    for (const limit of ['0', '501', '-1', '1.5', 'x', '', '1x', '1e2', '0x10']) {
      invalid(await get(`/exposures?limit=${limit}`), `limit=${limit}`);
    }
    for (const after of ['', 'd1', 'd1/', '/A1', '/', 'd1/A1/x', 'd%201/A1', 'd1/A%201', `${'d'.repeat(65)}/A1`]) {
      invalid(await get(`/exposures?after=${after}`), `after=${after}`);
    }
  });

  test('flagged and overdue exposures count in the summary', async () => {
    await release('libz', '1.0.0');
    await advise('A1', { severity: 90 });
    await advise('A2', { severity: 40 });
    await scan('d1', 0, { libz: '1.0.0' });
    await scan('d3', 0, { libz: '1.0.0' });
    await exploit('A2', 8);
    assert.deepEqual(await summary(), {
      day: 8, open_exposures: 4, overdue: 2, exploited_open: 2, risk: (3 + 5) * 90 * 5 + (3 + 5) * 40 * 10,
    });
  });
}

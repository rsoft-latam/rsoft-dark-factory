import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TOKENS, advise, exposures, get, invalid, moveTo, ok, plan, post, refused, release, reset, scan, summary, type Reply } from './client.ts';

const feed = { token: TOKENS.feed };
const amend = (id: string, body: object, options: object = feed): Promise<Reply> => post(`/advisories/${id}/amendments`, body, options);
const withdraw = (id: string, body: object, options: object = feed): Promise<Reply> => post(`/advisories/${id}/withdrawal`, body, options);
const flag = (id: string, body: object): Promise<Reply> => post(`/advisories/${id}/exploited`, body, feed);
const record = async (id: string) => ok(await get(`/advisories/${id}`), 200).json.advisory;
const range = (introduced: string | null, fixed: string | null) => ({ introduced, fixed });

export default function (): void {
  beforeEach(async () => {
    await reset();
    for (const version of ['1.0.0', '1.2.0', '1.3.0']) await release('libz', version);
  });

  test('an amendment gives new ranges, a new severity, or both', async () => {
    await advise('A1', { day: 3 });
    const first = await record('A1');
    assert.deepEqual([first.amended_day, first.withdrawn_day], [null, null]);
    const ranges = [range('1.0.0', '1.3.0'), range(null, '0.5.0')];
    assert.deepEqual(ok(await amend('A1', { day: 12, ranges, severity: 85 }), 200).json, { advisory: { ...first, ranges, severity: 85, amended_day: 12 } });
    assert.deepEqual(ok(await amend('A1', { day: 13, severity: 20 }), 200).json, { advisory: { ...first, ranges, severity: 20, amended_day: 13 } });
    const one = [range(null, null)];
    ok(await amend('A1', { day: 13, ranges: one }), 200);
    assert.deepEqual(await record('A1'), { ...first, ranges: one, severity: 20, amended_day: 13 });
    assert.equal((await summary()).day, 13);
  });

  test('refusals of amendments and withdrawals, in their order', async () => {
    await advise('A1', { day: 3 });
    const one = range('1.0.0', '1.3.0');
    const bad: object[] = [
      { day: 5 }, {}, { severity: 5 }, { day: 5, severity: 101 }, { day: 5, severity: null }, { day: 5, severity: '5' }, { day: 5, ranges: [] }, { day: 5, ranges: null },
      { day: 5, ranges: Array(11).fill(one) }, { day: 5, ranges: [range('2.0.0', '1.0.0')] }, { day: 5, ranges: [range('1.0', null)] },
      { day: 5, severity: 5, likelihood: 5 }, { day: 5, severity: 5, package: 'libz' }, { day: '5', severity: 5 },
    ];
    for (const body of bad) invalid(await amend('A1', body), JSON.stringify(body));
    for (const body of [{}, { day: '5' }, { day: 5, reason: 'x' }, { day: -1 }]) invalid(await withdraw('A1', body), JSON.stringify(body));
    for (const call of [amend, withdraw]) {
      const body = call === amend ? { day: 5, severity: 5 } : { day: 5 };
      invalid(await call('A1', body, { ...feed, key: null }), 'no key');
      refused(await call('A1', body, { token: null }), 401, 'unauthenticated');
      for (const token of [TOKENS.ops, TOKENS.scanner, TOKENS.t1]) refused(await call('A1', body, { token }), 403, 'forbidden');
      refused(await call('nope', {}), 404, 'not_found');
      refused(await call('A1', { ...body, day: 2 }), 409, 'stale_time');
    }
    assert.equal((await record('A1')).amended_day, null);
  });

  test('a withdrawn advisory exposes nothing and cannot be revised', async () => {
    await advise('A1', { day: 3 });
    await scan('d1', 4, { libz: '1.0.0' });
    assert.equal((await exposures()).length, 1);
    const first = await record('A1');
    assert.deepEqual(ok(await withdraw('A1', { day: 14 }), 200).json, { advisory: { ...first, withdrawn_day: 14 } });
    assert.deepEqual(await exposures(), []);
    assert.equal((await exposures('?as_of=13')).length, 1);
    await scan('d2', 15, { libz: '1.0.0' });
    assert.deepEqual(await exposures(), []);
    await plan(17, 9);
    refused(await amend('A1', { day: 20, severity: 5 }), 409, 'withdrawn');
    refused(await withdraw('A1', { day: 20 }), 409, 'withdrawn');
    refused(await flag('A1', { day: 20 }), 409, 'withdrawn');
    refused(await flag('A1', { day: 20, since: 1 }), 409, 'withdrawn');
    refused(await post('/advisories', { advisory_id: 'A1', package: 'libz', ranges: [range(null, null)], severity: 5, likelihood: 5, day: 20 }, feed), 409, 'already_exists');
    assert.equal((await summary()).day, 17);
  });

  test('new ranges open and close exposures; a deployment still covered keeps its own', async () => {
    await advise('A1', { day: 1 });                                   // from 1.0.0 up to 1.2.0
    await scan('d1', 2, { libz: '1.0.0' });
    await scan('d2', 2, { libz: '1.2.0' });
    const opened = async (query = '') => (await exposures(query)).map((e: { deployment_id: string; opened_day: number }) => [e.deployment_id, e.opened_day]);
    ok(await amend('A1', { day: 5, ranges: [range('1.0.0', '1.3.0')] }), 200);
    assert.deepEqual(await opened(), [['d1', 2], ['d2', 5]]);
    ok(await amend('A1', { day: 7, ranges: [range('1.2.0', '1.3.0')] }), 200);
    assert.deepEqual(await opened(), [['d2', 5]]);
    ok(await amend('A1', { day: 9, ranges: [range(null, null)] }), 200);
    assert.deepEqual(await opened(), [['d1', 9], ['d2', 5]]);         // a new exposure of d1
    assert.deepEqual([await opened('?as_of=4'), await opened('?as_of=6'), await opened('?as_of=8')], [[['d1', 2]], [['d1', 2], ['d2', 5]], [['d2', 5]]]);
    ok(await amend('A1', { day: 10, ranges: [range('1.3.0', null)] }), 200);
    ok(await amend('A1', { day: 10, ranges: [range(null, null)] }), 200); // gone and back within a day: new on that day
    assert.deepEqual(await opened(), [['d1', 10], ['d2', 10]]);
  });

  test('the fix-by day and the weight follow the severity of the day read', async () => {
    await advise('A1', { day: 1, severity: 40 });
    await scan('d1', 2, { libz: '1.0.0' });                           // fix by 92
    ok(await amend('A1', { day: 10, severity: 90 }), 200);            // fix by 9: overdue at once
    const seen = async (query: string) => {
      const [e] = await exposures(query);
      return [e.opened_day, e.fix_by, e.overdue, ok(await get(`/summary${query}`), 200).json.risk];
    };
    assert.deepEqual(await seen(''), [2, 9, true, 3 * 90 * 5]);
    assert.deepEqual(await seen('?as_of=9'), [2, 92, false, 3 * 40]);
    ok(await amend('A1', { day: 10, severity: 70 }), 200);
    assert.deepEqual(await seen(''), [2, 32, false, 3 * 70]);
    assert.deepEqual(await seen('?as_of=10'), [2, 32, false, 3 * 70]);
  });

  test('an exploit found late counts from the day it began', async () => {
    await advise('A1', { day: 3, severity: 50 });
    await advise('A2', { day: 3, severity: 50 });
    await scan('d1', 4, { libz: '1.0.0' });
    await moveTo(20);
    for (const since of [-1, 31, 1.5, '5', null, true]) invalid(await flag('A1', { day: 30, since }), `since ${since}`);
    refused(await flag('A1', { day: 30, since: 2 }), 409, 'before_publication');
    assert.equal((await summary()).day, 20);
    const first = await record('A1');
    assert.deepEqual(ok(await flag('A1', { day: 30, since: 24 }), 200).json, { advisory: { ...first, exploited_day: 24 } });
    refused(await flag('A1', { day: 30, since: 2 }), 409, 'already_exploited');
    const exploited = async (query: string): Promise<number> => ok(await get(`/summary?${query}`), 200).json.exploited_open;
    assert.deepEqual([await exploited('as_of=23'), await exploited('as_of=24'), await exploited('as_of=30')], [0, 1, 1]);
    assert.deepEqual([await exploited('as_of=24&known=29'), await exploited('as_of=24&known=30')], [0, 1]);
    assert.equal(ok(await get('/summary?as_of=24'), 200).json.risk, 3 * 50 * 10 + 3 * 50);
    ok(await flag('A2', { day: 30, since: 3 }), 200);                 // the day of publication itself
    assert.equal((await record('A2')).exploited_day, 3);
    await advise('A3', { day: 30 });
    ok(await flag('A3', { day: 31, since: 31 }), 200);
    assert.equal((await record('A3')).exploited_day, 31);
  });

  test('revisions are repeated from their key', async () => {
    await advise('A1', { day: 3 });
    const first = ok(await amend('A1', { day: 5, severity: 10 }, { ...feed, key: 'a' }), 200);
    const gone = ok(await withdraw('A1', { day: 6 }, { ...feed, key: 'w' }), 200);
    await moveTo(9);
    const again = await amend('A1', { day: 5, severity: 10 }, { ...feed, key: 'a' });
    assert.deepEqual([again.status, again.json], [200, first.json]);
    assert.deepEqual((await withdraw('A1', { day: 6 }, { ...feed, key: 'w' })).json, gone.json);
    refused(await amend('A1', { day: 6 , severity: 1 }, { ...feed, key: 'w' }), 409, 'idempotency_key_reuse');
    assert.equal((await record('A1')).severity, 10);
  });
}

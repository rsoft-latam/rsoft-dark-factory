import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TOKENS, advise, exploit, exposures, get, invalid, moveTo, ok, plan, post, refused, release, reset, scan, summary, type Reply } from './client.ts';

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const accept = (deployment_id: string, advisory_id: string, day: number, until: number, token: string = TOKENS.ops): Promise<Reply> =>
  post('/acceptances', { deployment_id, advisory_id, until, day }, { token });

export default function (): void {
  beforeEach(async () => {
    await reset({ deployments: ['d1', 'd2', 'd3'].map((deployment_id, i) => ({ deployment_id, team_id: i < 2 ? 't1' : 't2', criticality: 2, windows: EVERY_DAY })) });
    for (const version of ['1.0.0', '1.2.0']) await release('libz', version);
    await advise('A1', { severity: 90 });
    for (const id of ['d1', 'd2', 'd3']) await scan(id, 1, { libz: '1.0.0' });   // fix by 8
  });

  test('an acceptance, and who may give it', async () => {
    assert.deepEqual(ok(await accept('d1', 'A1', 12, 40), 201).json, { acceptance: { deployment_id: 'd1', advisory_id: 'A1', from: 12, until: 40 } });
    assert.equal((await summary()).day, 12);
    ok(await accept('d1', 'A1', 12, 12, TOKENS.t1), 201);
    ok(await accept('d3', 'A1', 12, 13, TOKENS.t2), 201);
    refused(await accept('d3', 'A1', 12, 13, TOKENS.t1), 404, 'not_found');
    refused(await accept('nope', 'A1', 12, 13, TOKENS.t1), 404, 'not_found');
    refused(await accept('nope', 'nope', 12, 13), 404, 'not_found');
    for (const token of [TOKENS.feed, TOKENS.scanner]) refused(await accept('d1', 'A1', 12, 13, token), 403, 'forbidden');
    refused(await post('/acceptances', {}, { token: 'who' }), 401, 'unauthenticated');
    refused(await accept('d1', 'nope', 12, 13), 409, 'not_exposed');
    refused(await accept('d1', 'A1', 11, 13), 409, 'stale_time');
    refused(await accept('nope', 'A1', 11, 13), 409, 'stale_time');
    const body = { deployment_id: 'd1', advisory_id: 'A1', until: 13, day: 12 };
    invalid(await post('/acceptances', body, { token: TOKENS.ops, key: null }), 'no key');
    for (const bad of [
      { ...body, until: 11 }, { ...body, until: '13' }, { ...body, until: null }, { ...body, until: 12.5 }, { ...body, from: 12 }, { ...body, deployment_id: 1 },
      { ...body, advisory_id: null }, { deployment_id: 'd1', advisory_id: 'A1', day: 12 }, { deployment_id: 'd1', until: 13, day: 12 }, { advisory_id: 'A1', until: 13, day: 12 },
    ]) invalid(await post('/acceptances', bad, { token: TOKENS.ops }), JSON.stringify(bad));
    await scan('d2', 12, { libz: '1.2.0' });
    refused(await accept('d2', 'A1', 12, 13), 409, 'not_exposed');
  });

  test('an accepted exposure is listed, weighs nothing and is not overdue', async () => {
    await exploit('A1', 2);
    ok(await accept('d1', 'A1', 5, 20), 201);
    ok(await accept('d1', 'A1', 6, 10), 201);                         // a shorter one takes nothing away
    const seen = async (day: number) => {
      const [e] = await exposures(`?as_of=${day}&deployment_id=d1`);
      const { open_exposures, overdue, exploited_open, risk } = ok(await get(`/summary?as_of=${day}`), 200).json;
      return [e.accepted_until, e.exploited, e.overdue, e.fix_by, open_exposures, overdue, exploited_open, risk];
    };
    await moveTo(25);
    assert.deepEqual(await seen(4), [null, true, false, 8, 3, 0, 3, 3 * 1800]);
    assert.deepEqual(await seen(5), [20, true, false, 8, 3, 0, 3, 2 * 1800]);
    assert.deepEqual(await seen(9), [20, true, false, 8, 3, 2, 3, 2 * 9000]);
    assert.deepEqual(await seen(20), [20, true, false, 8, 3, 2, 3, 2 * 9000]);
    assert.deepEqual(await seen(21), [null, true, true, 8, 3, 3, 3, 3 * 9000]);
    assert.deepEqual((await exposures()).map((e: { accepted_until: null }) => e.accepted_until), [null, null, null]);
  });

  test('the highest until of those that cover the day', async () => {
    ok(await accept('d1', 'A1', 3, 6), 201);
    ok(await accept('d1', 'A1', 5, 5), 201);
    ok(await accept('d1', 'A1', 5, 9), 201);
    await moveTo(12);
    const until: (number | null)[] = [];
    for (let day = 2; day <= 10; day++) until.push((await exposures(`?as_of=${day}`))[0].accepted_until);
    assert.deepEqual(until, [null, 6, 6, 9, 9, 9, 9, 9, null]);
    assert.equal((await exposures('?as_of=4&known=4'))[0].accepted_until, 6);
    assert.equal((await exposures('?as_of=4&known=12'))[0].accepted_until, 6);
  });

  test('it belongs to the deployment and the advisory, also when the exposure comes back', async () => {
    ok(await accept('d1', 'A1', 3, 12), 201);
    await scan('d1', 4, { libz: '1.2.0' });
    assert.equal((await exposures()).length, 2);
    await scan('d1', 6, { libz: '1.0.0' });
    const [e] = await exposures();
    assert.deepEqual([e.deployment_id, e.opened_day, e.accepted_until], ['d1', 6, 12]);
  });

  test("rule 4 owes nothing to what is accepted on the plan's day", async () => {
    // The fix has a worse advisory of its own, so that only rule 4 asks for it.
    await advise('W1', { day: 1, severity: 100, ranges: [{ introduced: '1.2.0', fixed: null }] });
    for (const id of ['d1', 'd2']) ok(await accept(id, 'A1', 3, id === 'd1' ? 4 : 5), 201);
    const planned = async (day: number): Promise<string[]> => (await plan(day, 9)).map((u) => u.deployment_id).sort();
    assert.ok((await planned(3)).includes('d3'));
    assert.ok((await planned(5)).includes('d1'));                     // the day after its last one
    assert.ok((await planned(6)).includes('d2'));
    assert.deepEqual(await planned(7), ['d1', 'd2', 'd3']);
  });

  test('an acceptance is repeated from its key', async () => {
    const body = { deployment_id: 'd1', advisory_id: 'A1', until: 9, day: 3 };
    const first = ok(await post('/acceptances', body, { token: TOKENS.t1, key: 'yes' }), 201);
    const no = await post('/acceptances', { ...body, advisory_id: 'nope' }, { token: TOKENS.t1, key: 'no' });
    refused(no, 409, 'not_exposed');
    await moveTo(30);
    const again = await post('/acceptances', body, { token: TOKENS.t1, key: 'yes' });
    assert.deepEqual([again.status, again.json], [201, first.json]);
    assert.deepEqual((await post('/acceptances', { ...body, advisory_id: 'nope' }, { token: TOKENS.t1, key: 'no' })).json, no.json);
    refused(await post('/acceptances', { ...body, until: 10 }, { token: TOKENS.t1, key: 'yes' }), 409, 'idempotency_key_reuse');
  });
}

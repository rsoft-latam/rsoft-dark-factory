import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, change, exploit, exposures, get, invalid, moveTo, ok, plan, post, refused, release, reset, scan, summary,
} from './client.ts';

const ops = { token: TOKENS.ops };

export default function (): void {
  beforeEach(() => reset());

  test('a plan answers with its day, its slots and its upgrades', async () => {
    await release('libz', '1.0.0');
    await release('libz', '1.2.0');
    await advise('A1');
    await scan('d1', 4, { libz: '1.0.0' });
    const reply = ok(await post('/plans', { day: 7, slots: 12 }, ops), 201);
    assert.deepEqual(reply.json, {
      plan: { day: 7, slots: 12, upgrades: [{ deployment_id: 'd1', package: 'libz', version: '1.2.0' }] },
    });
    assert.equal((await summary()).day, 7);
  });

  test('a plan changes nothing a deployment runs', async () => {
    await release('libz', '1.0.0');
    await release('libz', '1.2.0');
    await advise('A1');
    await scan('d1', 0, { libz: '1.0.0' });
    const before = [(await get('/deployments/d1')).json, await exposures()];
    assert.equal((await plan(0, 1)).length, 1);
    assert.deepEqual([(await get('/deployments/d1')).json, await exposures()], before);
    assert.equal((await plan(3, 1)).length, 1); // the team did not carry it out: it is asked for again
  });

  test('slots', async () => {
    for (const slots of [-1, 1001, 1.5, '1', null, true]) invalid(await post('/plans', { day: 0, slots }, ops), `slots ${slots}`);
    await release('libz', '1.0.0');
    await release('libz', '1.2.0');
    await advise('A1');
    for (const id of ['d1', 'd2', 'd3']) await scan(id, 0, { libz: '1.0.0' });
    assert.equal((await plan(0, 0)).length, 0);
    assert.equal((await plan(7, 1)).length, 1);
    assert.equal((await plan(14, 2)).length, 2);
    assert.equal((await plan(21, 1000)).length, 3);
  });

  test('one plan per day', async () => {
    await plan(5, 1);
    refused(await post('/plans', { day: 5, slots: 1 }, ops), 409, 'already_planned');
    refused(await post('/plans', { day: 5, slots: 2 }, ops), 409, 'already_planned');
    await plan(6, 1);
    const replies = await Promise.all(Array.from({ length: 20 }, () => post('/plans', { day: 9, slots: 3 }, ops)));
    assert.deepEqual(replies.map((r) => r.status).sort(), [201, ...Array(19).fill(409)]);
    for (const reply of replies) if (reply.status === 409) refused(reply, 409, 'already_planned');
  });

  test('only inside the windows, only newer released versions, only what runs', async () => {
    await release('libz', '0.9.0');
    await release('libz', '1.0.0');
    await advise('A1');
    await advise('B1', { package: 'other', ranges: [{ introduced: null, fixed: null }] });
    await release('other', '1.0.0');
    await release('other', '2.0.0');
    await scan('d1', 0, { libz: '1.0.0' });
    await scan('d2', 0, { other: '1.0.0' });
    // 0.9.0 is clean but older, and no release of "other" is clean
    assert.ok((await plan(0, 10)).every((u) => u.package === 'other' && u.version === '2.0.0' && u.deployment_id === 'd2'));
    await release('libz', '1.10.0', 1);
    assert.ok((await plan(1, 10)).every((u) => u.deployment_id === 'd2')); // d1 has windows 0 and 3
    const third = (await plan(3, 10)).filter((u) => u.package === 'libz');
    assert.deepEqual(third, [{ deployment_id: 'd1', package: 'libz', version: '1.10.0' }]);
    await scan('d1', 4, {});
    assert.ok((await plan(7, 10)).every((u) => u.package === 'other'));
  });

  test('one upgrade per deployment and package closes what it can', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) await release('libz', version);
    await release('liby', '1.0.0');
    await release('liby', '1.2.0');
    await advise('A1', { ranges: [{ introduced: '1.0.0', fixed: '1.1.0' }] });
    await advise('A2', { ranges: [{ introduced: '1.0.0', fixed: '1.2.0' }] });
    await advise('A3', { package: 'liby' });
    await scan('d2', 0, { libz: '1.0.0', liby: '1.0.0' });
    const upgrades = await plan(0, 10);
    assert.deepEqual(upgrades.map((u) => u.package).sort(), ['liby', 'libz']);
  });

  test('the weight of an exposure', async () => {
    await release('libz', '1.0.0');
    await advise('A1', { severity: 90 });
    const risk = async (): Promise<number> => (await summary()).risk;
    assert.equal(await risk(), 0);
    await scan('d1', 1, { libz: '1.0.0' }); // fix by 8
    assert.equal(await risk(), 3 * 90);
    await exploit('A1', 8);
    assert.equal(await risk(), 3 * 90 * 10);
    await moveTo(9);
    assert.equal(await risk(), 3 * 90 * 10 * 5);
    await change('d1', { day: 9, criticality: 4 });
    assert.equal(await risk(), 4 * 90 * 10 * 5);
    await scan('d1', 9, {});
    assert.deepEqual(await summary(), { day: 9, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 });
  });

  test('severity 0 is an exposure without weight', async () => {
    await release('libz', '1.0.0');
    await release('libz', '1.2.0');
    await advise('A1', { severity: 0 });
    await scan('d1', 0, { libz: '1.0.0' });
    const { open_exposures, risk } = await summary();
    assert.deepEqual([open_exposures, risk], [1, 0]);
    assert.equal((await plan(0, 5)).length, 1); // rule 4 asks for it all the same
  });
}

import assert from "node:assert/strict";
import { appendFileSync, readFileSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Fleet } from "../../src/domain/fleet.ts";
import { Refusal } from "../../src/domain/refusal.ts";
import type { Service } from "../../src/service/service.ts";
import { advise, freshService, release, scan, send, startService, temporaryFolder } from "./support.ts";

const planOfDay7 = { type: "plan", slots: 3, day: 7 } as const;

/** A service with something of every kind in it, refusals included. */
function lived(folder?: string): Service {
  const service = freshService(folder);
  for (const version of ["1.0.0", "1.1.0", "1.2.0"]) release(service, version);
  release(service, "1.0.0");
  advise(service, "A1", 1, { ranges: [{ introduced: null, fixed: "1.2.0" }] });
  scan(service, "d1", 2, { "plain/libz": "1.0.0" });
  scan(service, "d2", 2, { "plain/libz": "1.1.0" });
  scan(service, "d1", 3, { "plain/libz": "1.1.0" });
  send(service, { type: "change", deployment_id: "d2", windows: [5, 0], day: 4 });
  send(service, { type: "exploited", advisory_id: "A1", since: 5, day: 5 });
  send(service, { type: "token", caller: { role: "feed" }, token: "feed-\ud83d\ude00", day: 5 });
  send(service, planOfDay7, "the-plan");
  return service;
}

test("a service that starts again continues where the last answer left it", () => {
  const folder = temporaryFolder();
  const before = lived(folder);
  const after = startService(folder);
  assert.equal(after.export().toString(), before.export().toString());
  const repeated = send(after, planOfDay7, "the-plan");
  assert.equal(repeated.status, 201);
  assert.equal(repeated.body.plan.upgrades.length, 2);
  assert.equal(after.fleet.callers.withToken("feed"), undefined);
  assert.deepEqual(after.fleet.callers.withToken("feed-\ud83d\ude00"), { role: "feed" });
});

test("a last line cut short is dropped, and the journal goes on after it", () => {
  const folder = temporaryFolder();
  const file = join(folder, "journal-4.ndjson");
  const before = lived(folder).export().toString();
  appendFileSync(file, '{"caller":"ops","key":"half"');
  const second = startService(folder);
  assert.equal(second.export().toString(), before);
  release(second, "2.0.0", 9);
  const third = startService(folder);
  assert.equal(third.export().toString(), second.export().toString());
  truncateSync(file, readFileSync(file).length - 1);
  assert.equal(startService(folder).export().toString(), before);
});

test("an import makes another service the same, durably, with the same retries", () => {
  const document = JSON.parse(lived().export().toString());
  const folder = temporaryFolder();
  const other = freshService(folder);
  other.import(document);
  assert.equal(other.export().toString(), JSON.stringify(document));
  assert.equal(startService(folder).export().toString(), JSON.stringify(document));
  assert.equal(send(other, planOfDay7, "the-plan").status, 201);
  assert.throws(() => send(other, { ...planOfDay7, slots: 4 }, "the-plan"), Refusal);
});

test("an import of anything else is refused and changes nothing", () => {
  const service = lived();
  const before = service.export().toString();
  const document = JSON.parse(before);
  const edited = { ...document, state: document.state.replace("A1", "A2") };
  const foreign = [null, [], {}, "x", 5, edited, { ...document, more: 1 },
    { ...document, format: "exposure-state/5" }, { seal: document.seal, state: document.state }];
  for (const one of foreign) {
    assert.throws(() => service.import(one), { code: "validation_failed" });
  }
  assert.equal(service.export().toString(), before);
});

test("an answer is repeated as it was, whatever happened since", () => {
  const service = freshService();
  release(service, "1.0.0");
  const command = {
    type: "scan", deployment_id: "d1", packages: [{ package: "plain/libz", version: "1.0.0" }], day: 1,
  } as const;
  const first = send(service, command, "k");
  send(service, { type: "change", deployment_id: "d1", criticality: 1, windows: [6], day: 2 });
  scan(service, "d1", 3, {});
  assert.deepEqual(send(service, command, "k"), first);
  const early = { type: "release", package: "plain/libz", version: "3.0.0", requires: [], day: 1 } as const;
  const refused = send(service, early, "late");
  assert.equal(refused.body.error.code, "stale_time");
  assert.deepEqual(send(service, early, "late"), refused);
  assert.equal(service.fleet.day, 3);
});

test("a request that fails half way changes nothing, and its key can be used again", (t) => {
  const folder = temporaryFolder();
  const service = lived(folder);
  const before = service.export().toString();
  const flag = { type: "withdrawal", advisory_id: "A1", day: 20 } as const;
  const broken = t.mock.method(Fleet.prototype, "withdrawAdvisory", function (this: Fleet) {
    this.advisories.flag("A1", 0, 0);
    throw new Error("made to fail");
  });
  assert.throws(() => send(service, flag, "again"), /made to fail/);
  assert.equal(service.fleet.day, 7);
  assert.equal(service.export().toString(), before);
  assert.equal(startService(folder).export().toString(), before);
  assert.equal(broken.mock.callCount(), 1);

  broken.mock.restore();
  assert.equal(send(service, flag, "again").status, 200);
  assert.equal(service.fleet.day, 20);
  assert.equal(startService(folder).export().toString(), service.export().toString());
});

/** An entry that moves the day on and then fails. */
function failing(key: string): string {
  const effect = { type: "withdrawal", advisory_id: "nobody", day: 20 };
  return `${JSON.stringify({ caller: "ops", key, request: "r", effect })}\n`;
}

test("a last entry that cannot be carried out is dropped at the start, with a line in the log", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const folder = temporaryFolder();
  const before = lived(folder).export().toString();
  appendFileSync(join(folder, "journal-4.ndjson"), failing("last"));
  const second = startService(folder);
  assert.equal(second.export().toString(), before);
  assert.equal(log.mock.callCount(), 1);
  release(second, "2.0.0", 9);
  assert.equal(startService(folder).export().toString(), second.export().toString());
  assert.equal(log.mock.callCount(), 1);
});

test("the service does not start without an entry that was answered, and keeps its journal", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const folder = temporaryFolder();
  const file = join(folder, "journal-4.ndjson");
  lived(folder);
  appendFileSync(file, failing("first") + failing("last"));
  const before = readFileSync(file, "utf8");
  assert.throws(() => startService(folder), TypeError);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal(log.mock.callCount(), 0);
});

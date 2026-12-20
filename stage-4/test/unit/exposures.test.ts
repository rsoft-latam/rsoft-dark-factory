import { ALL } from "../../src/domain/moments.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { listExposures, summarize } from "../../src/domain/queries.ts";
import { advise, freshService, open, release, scan, send } from "./support.ts";

function published() {
  const service = freshService();
  for (const version of ["1.0.0", "1.1.0", "1.2.0"]) release(service, version);
  return service;
}

test("an exposure opens through a scan or through the publication, whichever is later", () => {
  const service = published();
  scan(service, "d1", 1, { "plain/libz": "1.0.0" });
  advise(service, "A1", 4);
  scan(service, "d2", 6, { "plain/libz": "1.1.0" });
  assert.deepEqual(open(service), ["d1 A1 1.0.0 4 34", "d2 A1 1.1.0 6 36"]);
});

test("a move inside the ranges keeps the exposure; leaving them and coming back opens a new one", () => {
  const service = published();
  advise(service, "A1", 0);
  scan(service, "d1", 1, { "plain/libz": "1.0.0" });
  scan(service, "d1", 3, { "plain/libz": "1.1.0" });
  assert.deepEqual(open(service), ["d1 A1 1.1.0 1 31"]);
  scan(service, "d1", 4, { "plain/libz": "1.2.0" });
  assert.deepEqual(open(service), []);
  scan(service, "d1", 9, { "plain/libz": "1.1.0" });
  assert.deepEqual(open(service), ["d1 A1 1.1.0 9 39"]);
  scan(service, "d1", 10, {});
  assert.deepEqual(open(service), []);
});

test("the fix-by day follows the severity at its edges", () => {
  const service = published();
  scan(service, "d1", 0, { "plain/libz": "1.0.0" });
  const severities = [100, 90, 89, 70, 69, 40, 39, 0];
  severities.forEach((severity, i) => advise(service, `A${i}`, 10, { severity }));
  assert.deepEqual(
    service.fleet.exposures.all(service.fleet.day).map((one) => one.fix_by - 10),
    [7, 7, 30, 30, 90, 90, 180, 180],
  );
});

test("the summary weighs exploited and overdue exposures, overdue from the day after fix-by", () => {
  const service = published();
  advise(service, "A1", 0, { severity: 90 });
  scan(service, "d1", 0, { "plain/libz": "1.0.0" });
  assert.equal(summarize(service.fleet, { day: service.fleet.day, cut: ALL }).risk, 3 * 90);
  send(service, { type: "exploited", advisory_id: "A1", since: 7, day: 7 });
  assert.deepEqual(summarize(service.fleet, { day: service.fleet.day, cut: ALL }), {
    day: 7, open_exposures: 1, overdue: 0, exploited_open: 1, risk: 3 * 90 * 10,
  });
  send(service, { type: "change", deployment_id: "d1", criticality: 5, day: 8 });
  assert.deepEqual(summarize(service.fleet, { day: service.fleet.day, cut: ALL }), {
    day: 8, open_exposures: 1, overdue: 1, exploited_open: 1, risk: 5 * 90 * 10 * 5,
  });
  assert.deepEqual(open(service), ["d1 A1 1.0.0 0 7"]);
});

test("pages continue after any pair of ids, also one that is not listed", () => {
  const service = published();
  for (const id of ["A-", "A.", "A1", "a"]) advise(service, id, 0);
  for (const id of ["d1", "d2"]) scan(service, id, 0, { "plain/libz": "1.0.0" });
  const page = (limit: number, after: [string, string] | null) => {
    const listed = listExposures(service.fleet, {
      deploymentIds: ["d1", "d2"], limit, ecosystem: null, view: { day: service.fleet.day, cut: ALL },
      after: after && { deployment_id: after[0], advisory_id: after[1] },
    });
    return [listed.exposures.map((one: any) => `${one.deployment_id}/${one.advisory_id}`), listed.has_more];
  };
  assert.deepEqual(page(3, null), [["d1/A-", "d1/A.", "d1/A1"], true]);
  assert.deepEqual(page(4, null), [["d1/A-", "d1/A.", "d1/A1", "d1/a"], true]);
  assert.deepEqual(page(8, null)[1], false);
  assert.deepEqual(page(2, ["d1", "A1"]), [["d1/a", "d2/A-"], true]);
  assert.deepEqual(page(4, ["d1", "z"]), [["d2/A-", "d2/A.", "d2/A1", "d2/a"], false]);
  assert.deepEqual(page(5, ["d1-x", "A"])[0], ["d2/A-", "d2/A.", "d2/A1", "d2/a"]);
  assert.deepEqual(page(5, ["d2", "a"]), [[], false]);
});

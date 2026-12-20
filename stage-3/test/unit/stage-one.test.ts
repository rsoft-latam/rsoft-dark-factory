import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { respond } from "../../src/http/app.ts";
import { freshService, send, startService, temporaryFolder } from "./support.ts";

/** An export of the stage-1 service, and the requests it got with its answers, byte by byte. */
const { document, asked } = JSON.parse(
  readFileSync(new URL("fixtures/stage-1.json", import.meta.url), "utf8"),
);

function moved(folder?: string) {
  const service = freshService(folder);
  service.import(document);
  return service;
}

function post(service: ReturnType<typeof moved>, one: any) {
  const { token, key } = one;
  const path = one.path.split("/").slice(1);
  const body = Buffer.from(JSON.stringify(one.body));
  return respond(service, { method: "POST", path, query: new URLSearchParams(), token, key, body });
}

test("every answer completed before the export is repeated exactly", () => {
  const folder = temporaryFolder();
  const first = moved(folder);
  const again = freshService();
  again.import(JSON.parse(first.export().toString()));
  for (const service of [first, startService(folder), again]) {
    for (const one of asked) {
      const { status, text } = post(service, one);
      assert.deepEqual([status, text], [one.status, one.text], one.key);
    }
    assert.equal(service.fleet.day, 7);
  }
});

test("the quarter goes on, with every package in plain", () => {
  const service = moved();
  const [first] = service.fleet.exposures.all();
  assert.deepEqual(first, {
    deployment_id: "d1", advisory_id: "A1", package: "plain/libz", version: "1.0.0",
    opened_day: 2, fix_by: 32,
  });
  assert.equal(service.fleet.exposures.all().length, 2);
  const planned = send(service, { type: "plan", slots: 5, day: 14 });
  assert.equal(planned.body.plan.upgrades.length, 2);
  assert.equal(planned.body.plan.upgrades[0].ecosystem, "plain");
});

test("a stage-1 document that was changed is refused", () => {
  const service = freshService();
  const changed = { ...document, state: document.state.replace("A1", "A2") };
  const relabelled = { ...document, format: "exposure-state/2" };
  for (const one of [changed, relabelled]) {
    assert.throws(() => service.import(one), { code: "validation_failed" });
  }
});

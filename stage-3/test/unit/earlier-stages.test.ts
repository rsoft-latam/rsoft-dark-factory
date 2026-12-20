import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { respond } from "../../src/http/app.ts";
import type { Service } from "../../src/service/service.ts";
import { freshService, startService, temporaryFolder } from "./support.ts";

/** An export of each earlier service, and the requests it got with its answers, byte by byte. */
const stages = ["stage-1", "stage-2"].map((name) => ({
  name,
  ...JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), "utf8")),
}));
const [stageOne, stageTwo] = stages;

function moved(document: object, folder?: string): Service {
  const service = freshService(folder);
  service.import(document);
  return service;
}

/** The service itself, started again, and after one more export and import. */
function copies(document: object): Service[] {
  const folder = temporaryFolder();
  const service = moved(document, folder);
  return [service, startService(folder), moved(JSON.parse(service.export().toString()))];
}

function ask(service: Service, method: string, url: string, one: { token: string; key?: string; body?: object }) {
  const [path, query] = url.split("?");
  const body = Buffer.from(one.body ? JSON.stringify(one.body) : "");
  const { status, text } = respond(service, {
    method, path: path!.split("/").slice(1), query: new URLSearchParams(query),
    token: one.token, key: one.key ?? null, body,
  });
  return { status, text: text.toString() };
}

const read = (service: Service, url: string) => {
  const { status, text } = ask(service, "GET", url, { token: "ops" });
  return { status, body: JSON.parse(text) };
};

for (const { name, document, asked } of stages) {
  test(`every answer the ${name} service gave is repeated exactly`, () => {
    for (const service of copies(document)) {
      for (const one of asked) {
        const { status, text } = ask(service, "POST", one.path, one);
        assert.deepEqual([status, text], [one.status, one.text], one.key);
      }
    }
  });

  test(`a ${name} document that was changed is refused`, () => {
    const service = freshService();
    const changed = { ...document, state: document.state.replace("A1", "A2") };
    const relabelled = { ...document, format: "exposure-state/3" };
    for (const one of [changed, relabelled]) {
      assert.throws(() => service.import(one), { code: "validation_failed" });
    }
  });
}

test("the stage-2 fleet is shown as it was, and its past begins on its highest day", () => {
  for (const service of copies(stageTwo.document)) {
    const { exposures } = read(service, "/exposures").body;
    const withoutVia = exposures.map(({ via, ...rest }: { via: string[] }) => {
      assert.deepEqual(via, ["libz"]);
      return rest;
    });
    assert.deepEqual(withoutVia, stageTwo.shown.exposures.exposures);
    assert.deepEqual(read(service, "/summary").body, stageTwo.shown.summary);
    assert.deepEqual(read(service, "/deployments/d1").body, stageTwo.shown.deployment);
    for (const path of ["/exposures", "/summary", "/deployments/d1"]) {
      assert.equal(read(service, `${path}?as_of=7`).status, 422);
      assert.deepEqual(read(service, `${path}?as_of=8`), read(service, path));
    }
  }
});

test("the day an older service ended on can still be read when days have passed", () => {
  const last = stageTwo.shown;
  for (const service of copies(stageTwo.document)) {
    const scan = { day: 20, packages: [] };
    ask(service, "POST", "/deployments/d1/scans", { token: "scanner", key: "new", body: scan });
    assert.deepEqual(read(service, "/summary?as_of=8").body, last.summary);
    assert.deepEqual(read(service, "/deployments/d1?as_of=8").body, last.deployment);
    const past = read(service, "/exposures?as_of=8").body.exposures;
    assert.deepEqual(past.map((one: any) => one.opened_day), last.exposures.exposures.map((one: any) => one.opened_day));
    assert.equal(read(service, "/summary?as_of=20").body.open_exposures, 1);
  }
});

test("a stage-1 quarter goes on, with every package in plain", () => {
  const service = moved(stageOne.document);
  assert.deepEqual(service.fleet.exposures.all()[0], {
    deployment_id: "d1", advisory_id: "A1", package: "plain/libz", version: "1.0.0",
    opened_day: 2, fix_by: 32,
  });
  assert.equal(read(service, "/exposures?as_of=6").status, 422);
  assert.equal(read(service, "/exposures?as_of=7").body.exposures.length, 2);
});

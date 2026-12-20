/** A small fleet and a service on a temporary folder, for the tests in this folder. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "../../src/domain/callers.ts";
import type { Command } from "../../src/domain/commands.ts";
import { Planning } from "../../src/domain/planning.ts";
import type { Planner } from "../../src/domain/planning.ts";
import { shown } from "../../src/domain/answers.ts";
import { startingPlan } from "../../src/planner/starting.ts";
import { Service } from "../../src/service/service.ts";
import { Journal } from "../../src/storage/journal.ts";

export const setup = {
  teams: [
    { team_id: "t1", token: "token-1" },
    { team_id: "t2", token: "token-2" },
  ],
  deployments: [
    { deployment_id: "d2", team_id: "t2", criticality: 5, windows: [0, 3] },
    { deployment_id: "d1", team_id: "t1", criticality: 3, windows: [0] },
  ],
  feed_token: "feed",
  scanner_token: "scanner",
  ops_token: "ops",
};

export function temporaryFolder(): string {
  return mkdtempSync(join(tmpdir(), "exposure-"));
}

export function startService(folder = temporaryFolder(), planner: Planner = startingPlan) {
  return new Service(new Journal(folder), new Planning(planner));
}

export function freshService(folder?: string, planner?: Planner): Service {
  const service = startService(folder, planner);
  service.reset(setup);
  return service;
}

let keys = 0;

/** Submits a command with a key of its own. The caller does not matter to the rules. */
export function send(service: Service, command: Command, key = `key-${keys++}`) {
  const caller: Caller = { role: "ops" };
  const { status, body } = service.submit({ caller, key, request: JSON.stringify(command), command });
  return { status, body: shown(body) as any };
}

export function release(service: Service, version: string, day = 0, name = "plain/libz") {
  return send(service, { type: "release", package: name, version, requires: [], day });
}

export function advise(service: Service, advisoryId: string, day: number, more: object = {}) {
  return send(service, {
    type: "advisory", advisory_id: advisoryId, package: "plain/libz",
    ranges: [{ introduced: "1.0.0", fixed: "1.2.0" }],
    severity: 75, likelihood: 100, day, ...more,
  });
}

export function scan(service: Service, id: string, day: number, running: Record<string, string>) {
  const packages = Object.entries(running).map(([name, version]) => ({ package: name, version }));
  return send(service, { type: "scan", deployment_id: id, packages, day });
}

export function open(service: Service) {
  return service.fleet.exposures.all(service.fleet.day).map((one) =>
    [one.deployment_id, one.advisory_id, one.version, one.opened_day, one.fix_by].join(" "));
}

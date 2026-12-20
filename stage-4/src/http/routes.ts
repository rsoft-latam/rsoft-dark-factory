/** Every endpoint: who may call it, how its input is read and what it answers. */
import type { Answer } from "../domain/answers.ts";
import { advisoryAnswer, json, recordAnswer } from "../domain/answers.ts";
import { maySee } from "../domain/callers.ts";
import type { Caller } from "../domain/callers.ts";
import type { Command } from "../domain/commands.ts";
import type { Advisory, Deployment } from "../domain/model.ts";
import { listExposures, recordOn, summarize } from "../domain/queries.ts";
import { Refusal } from "../domain/refusal.ts";
import type { Service } from "../service/service.ts";
import {
  readAcceptance, readAdvisory, readAmendment, readChange, readExploited, readFreeze, readPlan,
  readRelease, readScan, readToken, readWithdrawal, readYank,
} from "./bodies.ts";
import { readDay, readExposureQuery, readView } from "./queries.ts";

type Role = Caller["role"];

interface Endpoint {
  readonly method: "GET" | "POST";
  /** The parts of the path; `*` stands for an id. */
  readonly path: readonly string[];
  readonly roles: readonly Role[];
}

/** An endpoint that changes state, with an idempotency key. */
export interface CommandRoute extends Endpoint {
  readonly method: "POST";
  /** Throws `not_found` for an unknown id in the path. */
  readonly find?: (service: Service, id: string) => unknown;
  readonly read: (body: unknown, id: string, caller: Caller, service: Service) => Command;
}

export interface QueryRoute extends Endpoint {
  readonly method: "GET";
  readonly answer: (service: Service, caller: Caller, id: string, query: URLSearchParams) => Answer;
}

const commands: CommandRoute[] = [
  { method: "POST", path: ["tokens"], roles: ["ops"], read: readToken },
  { method: "POST", path: ["releases"], roles: ["feed"], read: readRelease },
  { method: "POST", path: ["advisories"], roles: ["feed"], read: readAdvisory },
  {
    method: "POST",
    path: ["advisories", "*", "exploited"],
    roles: ["feed"],
    find: findAdvisory,
    read: readExploited,
  },
  {
    method: "POST",
    path: ["advisories", "*", "amendments"],
    roles: ["feed"],
    find: findAdvisory,
    read: (body, id, _caller, service) => readAmendment(body, id, service),
  },
  {
    method: "POST",
    path: ["advisories", "*", "withdrawal"],
    roles: ["feed"],
    find: findAdvisory,
    read: readWithdrawal,
  },
  {
    method: "POST",
    path: ["acceptances"],
    roles: ["team", "ops"],
    read: (body, _id, caller) => readAcceptance(body, caller),
  },
  {
    method: "POST",
    path: ["deployments", "*", "scans"],
    roles: ["scanner"],
    find: findDeployment,
    read: readScan,
  },
  {
    method: "POST",
    path: ["deployments", "*", "changes"],
    roles: ["ops"],
    find: findDeployment,
    read: readChange,
  },
  { method: "POST", path: ["plans"], roles: ["ops"], read: readPlan },
  { method: "POST", path: ["yanks"], roles: ["feed"], read: readYank },
  {
    method: "POST",
    path: ["freezes"],
    roles: ["team", "ops"],
    read: (body, _id, caller) => readFreeze(body, caller),
  },
];

const queries: QueryRoute[] = [
  {
    method: "GET",
    path: ["advisories", "*"],
    roles: ["ops"],
    answer: (service, _caller, id) => advisoryAnswer(200, findAdvisory(service, id)),
  },
  {
    method: "GET",
    path: ["deployments", "*"],
    roles: ["team", "ops"],
    answer: (service, caller, id, query) => {
      const { deployment_id } = findVisible(service, caller, id);
      const day = readDay(query, service.fleet);
      return recordAnswer(recordOn(service.fleet, deployment_id, day));
    },
  },
  {
    method: "GET",
    path: ["exposures"],
    roles: ["team", "ops"],
    answer: (service, caller, _id, query) => {
      const only = query.get("deployment_id");
      const deploymentIds =
        only === null
          ? visibleIds(service, caller)
          : [findVisible(service, caller, only).deployment_id];
      const page = { deploymentIds, ...readExposureQuery(query, service.fleet) };
      return json(200, listExposures(service.fleet, page));
    },
  },
  {
    method: "GET",
    path: ["summary"],
    roles: ["ops"],
    answer: ({ fleet }, _caller, _id, query) => json(200, summarize(fleet, readView(query, fleet))),
  },
];

export const routes: readonly (CommandRoute | QueryRoute)[] = [...commands, ...queries];

function findAdvisory(service: Service, id: string): Advisory {
  const advisory = service.fleet.advisories.get(id);
  if (!advisory) throw new Refusal("not_found", "there is no such advisory");
  return advisory;
}

function findDeployment(service: Service, id: string): Deployment {
  const deployment = service.fleet.deployments.get(id);
  if (!deployment) throw new Refusal("not_found", "there is no such deployment");
  return deployment;
}

/** A deployment the caller may see. Another team's is as unknown as one that does not exist. */
function findVisible(service: Service, caller: Caller, id: string): Deployment {
  const deployment = findDeployment(service, id);
  if (!maySee(caller, deployment)) throw new Refusal("not_found", "there is no such deployment");
  return deployment;
}

function visibleIds(service: Service, caller: Caller): string[] {
  const ids: string[] = [];
  for (const deployment of service.fleet.deployments.values()) {
    if (maySee(caller, deployment)) ids.push(deployment.deployment_id);
  }
  return ids;
}

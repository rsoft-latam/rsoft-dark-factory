/**
 * What the service answers. Answers to commands are kept for as long as the state is (section
 * 12), so the two big ones refer to the records they show instead of holding a text.
 */
import { ecosystemOf, nameOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Caller } from "./callers.ts";
import type { Advisory, Deployment, DeploymentRecord, Plan, Release } from "./model.ts";
import type { Refusal } from "./refusal.ts";

/** Answers the stage-1 service gave are repeated as they were: they name no ecosystem. */
export type Form = "stage-1" | "current";

export type AnswerBody =
  | { readonly kind: "json"; readonly value: object }
  | { readonly kind: "deployment"; readonly record: DeploymentRecord; readonly form: Form }
  | { readonly kind: "plan"; readonly plan: Plan; readonly form: Form };

export interface Answer {
  readonly status: number;
  readonly body: AnswerBody;
}

export function json(status: number, value: object): Answer {
  return { status, body: { kind: "json", value } };
}

export function releaseAnswer({ package: key, version, day }: Release): Answer {
  return json(201, { release: { ...packageFields(key), version, day } });
}

export function yankAnswer({ package: key, version }: Release, day: number): Answer {
  return json(200, { yank: { ...packageFields(key), version, day } });
}

export function advisoryAnswer(status: number, advisory: Advisory): Answer {
  const { advisory_id, package: key, ...rest } = advisory;
  return json(status, { advisory: { advisory_id, ...packageFields(key), ...rest } });
}

export function tokenAnswer(caller: Caller, day: number): Answer {
  const { role } = caller;
  return json(200, { token: role === "team" ? { team_id: caller.team_id, day } : { role, day } });
}

export function freezeAnswer(deploymentId: string, from: number, until: number, day: number) {
  return json(201, { freeze: { deployment_id: deploymentId, from, until, day } });
}

export function planAnswer(plan: Plan, form: Form = "current"): Answer {
  return { status: 201, body: { kind: "plan", plan, form } };
}

/** The deployment as it is now: later changes to it do not change the answer. */
export function deploymentAnswer(deployment: Deployment): Answer {
  const { packages: _, frozen: __, ...record } = deployment;
  return { status: 200, body: { kind: "deployment", record, form: "current" } };
}

export function refusalAnswer(refusal: Refusal): Answer {
  return json(refusal.status, { error: { code: refusal.code, message: refusal.message } });
}

/** The fields that name a package in a record. */
export function packageFields(key: PackageKey, form: Form = "current") {
  const name = { package: nameOf(key) };
  return form === "stage-1" ? name : { ecosystem: ecosystemOf(key), ...name };
}

/** The JSON value an answer shows. */
export function shown(body: AnswerBody): object {
  switch (body.kind) {
    case "json":
      return body.value;
    case "plan": {
      const { day, slots, upgrades } = body.plan;
      const shownUpgrades = upgrades.map(({ deployment_id, package: key, version }) => ({
        deployment_id,
        ...packageFields(key, body.form),
        version,
      }));
      return { plan: { day, slots, upgrades: shownUpgrades } };
    }
    case "deployment": {
      const { record } = body;
      return {
        deployment: {
          deployment_id: record.deployment_id,
          team_id: record.team_id,
          criticality: record.criticality,
          windows: record.windows,
          packages: record.running.map(({ release, written }) => ({
            ...packageFields(release.package, body.form),
            version: written,
          })),
          last_scan_day: record.last_scan_day,
        },
      };
    }
  }
}

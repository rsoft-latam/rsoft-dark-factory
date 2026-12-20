/**
 * What the service answers. Answers to commands are kept for as long as the state is (section
 * 12), so the two big ones refer to the records they show instead of holding a text.
 */
import type { Caller } from "./callers.ts";
import type { Advisory, Deployment, DeploymentRecord, Plan, Release } from "./model.ts";
import type { Refusal } from "./refusal.ts";

export type AnswerBody =
  | { readonly kind: "json"; readonly value: object }
  | { readonly kind: "deployment"; readonly record: DeploymentRecord }
  | { readonly kind: "plan"; readonly plan: Plan };

export interface Answer {
  readonly status: number;
  readonly body: AnswerBody;
}

export function json(status: number, value: object): Answer {
  return { status, body: { kind: "json", value } };
}

export function releaseAnswer(release: Release): Answer {
  return json(201, { release });
}

export function advisoryAnswer(status: number, advisory: Advisory): Answer {
  return json(status, { advisory });
}

export function tokenAnswer(caller: Caller, day: number): Answer {
  const { role } = caller;
  return json(200, { token: role === "team" ? { team_id: caller.team_id, day } : { role, day } });
}

export function planAnswer(plan: Plan): Answer {
  return { status: 201, body: { kind: "plan", plan } };
}

/** The deployment as it is now: later changes to it do not change the answer. */
export function deploymentAnswer(deployment: Deployment): Answer {
  const { packages: _, ...record } = deployment;
  return { status: 200, body: { kind: "deployment", record } };
}

export function refusalAnswer(refusal: Refusal): Answer {
  return json(refusal.status, { error: { code: refusal.code, message: refusal.message } });
}

/** The JSON value an answer shows. */
export function shown(body: AnswerBody): object {
  switch (body.kind) {
    case "json":
      return body.value;
    case "plan":
      return { plan: body.plan };
    case "deployment": {
      const { record } = body;
      return {
        deployment: {
          deployment_id: record.deployment_id,
          team_id: record.team_id,
          criticality: record.criticality,
          windows: record.windows,
          packages: record.running.map((one) => ({ package: one.package, version: one.version })),
          last_scan_day: record.last_scan_day,
        },
      };
    }
  }
}

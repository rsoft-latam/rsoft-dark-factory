/**
 * What the service answers. Answers to commands are kept for as long as the state is (section
 * 12), so the two big ones refer to the records they show instead of holding a text.
 */
import { ecosystemOf, nameOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Acceptance } from "./acceptances.ts";
import type { Caller } from "./callers.ts";
import type { Advisory, Deployment, DeploymentRecord, Plan, Release, UpgradeGroup } from "./model.ts";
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

export function releaseAnswer({ package: key, version, day, requires }: Release): Answer {
  const shownRequires = requires.map((one) => ({ package: nameOf(one.package), range: one.range }));
  return json(201, { release: { ...packageFields(key), version, day, requires: shownRequires } });
}

export function yankAnswer({ package: key, version }: Release, day: number): Answer {
  return json(200, { yank: { ...packageFields(key), version, day } });
}

export function advisoryAnswer(status: number, advisory: Advisory): Answer {
  const { advisory_id, package: key, ranges, severity, likelihood, ...days } = advisory;
  const shownAdvisory = { advisory_id, ...packageFields(key), ranges, severity, likelihood, ...days };
  return json(status, { advisory: shownAdvisory });
}

export function tokenAnswer(caller: Caller, day: number): Answer {
  const { role } = caller;
  return json(200, { token: role === "team" ? { team_id: caller.team_id, day } : { role, day } });
}

export function freezeAnswer(deploymentId: string, from: number, until: number, day: number) {
  return json(201, { freeze: { deployment_id: deploymentId, from, until, day } });
}

export function acceptanceAnswer(acceptance: Acceptance): Answer {
  const { deployment_id, advisory_id, from, until } = acceptance;
  return json(201, { acceptance: { deployment_id, advisory_id, from, until } });
}

export function planAnswer(plan: Plan, form: Form = "current"): Answer {
  return { status: 201, body: { kind: "plan", plan, form } };
}

export function recordAnswer(record: DeploymentRecord): Answer {
  return { status: 200, body: { kind: "deployment", record, form: "current" } };
}

/** A deployment's record at this moment, which later changes leave alone. */
export function recordOf(deployment: Deployment): DeploymentRecord {
  const { packages: _, frozen: __, scans: ___, ...record } = deployment;
  return record;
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
      const { day, slots, groups } = body.plan;
      const upgrades = groups.flatMap(({ package: key, version, deployment_ids }) => {
        const upgrade = { ...packageFields(key, body.form), version };
        return deployment_ids.map((deployment_id) => ({ deployment_id, ...upgrade }));
      });
      return { plan: { day, slots, upgrades } };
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

/** The texts of the latest upgrades shown: a burst of plans often repeats some. */
const recentUpgrades = new Map<readonly UpgradeGroup[], { form: Form; text: string }>();
const MOST_RECENT = 8;

/**
 * The text an answer is sent as: the JSON of `shown`. A plan's text is put together by group,
 * because making and writing thousands of objects takes longer than making the plan.
 */
export function textOf(body: AnswerBody): string {
  if (body.kind !== "plan") return JSON.stringify(shown(body));
  const { day, slots, groups } = body.plan;
  const start = JSON.stringify({ day, slots }).slice(0, -1);
  return `{"plan":${start},"upgrades":[${upgradesText(groups, body.form)}]}}`;
}

function upgradesText(groups: readonly UpgradeGroup[], form: Form): string {
  const recent = recentUpgrades.get(groups);
  if (recent?.form === form) return recent.text;
  const upgrades: string[] = [];
  for (const { package: key, version, deployment_ids } of groups) {
    const rest = JSON.stringify({ ...packageFields(key, form), version }).slice(1);
    for (const id of deployment_ids) upgrades.push(`{"deployment_id":${JSON.stringify(id)},${rest}`);
  }
  const text = upgrades.join(",");
  recentUpgrades.set(groups, { form, text });
  if (recentUpgrades.size > MOST_RECENT) {
    const [oldest] = recentUpgrades.keys();
    recentUpgrades.delete(oldest!);
  }
  return text;
}

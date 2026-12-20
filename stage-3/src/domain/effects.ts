/**
 * The changes an accepted command makes. An effect carries everything that was decided, so
 * applying it again to the same state always gives the same result: the journal relies on it.
 */
import type { Caller } from "./callers.ts";
import type { Command } from "./commands.ts";
import type { Fleet } from "./fleet.ts";
import type { Advisory, Deployment, Release, UpgradeGroup } from "./model.ts";
import type { Answer } from "./answers.ts";
import {
  advisoryAnswer, freezeAnswer, planAnswer, recordAnswer, releaseAnswer, tokenAnswer, yankAnswer,
} from "./answers.ts";

export type Effect =
  | Exclude<Command, { type: "token" | "plan" | "freeze" }>
  | { readonly type: "token"; readonly caller: Caller; readonly digest: string; readonly day: number }
  | {
      readonly type: "freeze";
      readonly deployment_id: string;
      readonly from: number;
      readonly until: number;
      readonly day: number;
    }
  | {
      readonly type: "plan";
      readonly slots: number;
      readonly groups: readonly UpgradeGroup[];
      readonly day: number;
    };

/** Makes the change and returns the answer to the request that asked for it. */
export function applyEffect(fleet: Fleet, effect: Effect): Answer {
  if (effect.day > fleet.day) fleet.beginDay(effect.day);
  const answer = change(fleet, effect);
  if (effect.type !== "plan" && effect.type !== "token") fleet.state = {};
  return answer;
}

function change(fleet: Fleet, effect: Effect): Answer {
  switch (effect.type) {
    case "release": {
      const { package: key, version, day, requires } = effect;
      const release: Release = { package: key, version, day, requires, yanked: false };
      fleet.catalog.add(release);
      return releaseAnswer(release);
    }
    case "advisory": {
      const advisory: Advisory = {
        advisory_id: effect.advisory_id,
        package: effect.package,
        ranges: effect.ranges,
        severity: effect.severity,
        likelihood: effect.likelihood,
        published_day: effect.day,
        exploited_day: null,
      };
      fleet.publishAdvisory(advisory);
      return advisoryAnswer(201, advisory);
    }
    case "exploited": {
      const advisory = fleet.advisories.get(effect.advisory_id)!;
      return advisoryAnswer(200, fleet.flagExploited(advisory, effect.day));
    }
    case "scan": {
      const deployment = deploymentOf(fleet, effect.deployment_id);
      const running = effect.packages.map((one) => ({
        release: fleet.catalog.find(one.package, one.version)!,
        written: one.version,
      }));
      fleet.recordScan(deployment, running, effect.day);
      return recordAnswer(fleet.noteRecord(deployment, effect.day));
    }
    case "change": {
      const deployment = deploymentOf(fleet, effect.deployment_id);
      if (effect.criticality !== undefined) fleet.setCriticality(deployment, effect.criticality);
      if (effect.windows !== undefined) deployment.windows = effect.windows;
      return recordAnswer(fleet.noteRecord(deployment, effect.day));
    }
    case "yank": {
      const release = fleet.catalog.find(effect.package, effect.version)!;
      release.yanked = true;
      return yankAnswer(release, effect.day);
    }
    case "freeze": {
      const { deployment_id, from, until, day } = effect;
      const deployment = deploymentOf(fleet, deployment_id);
      deployment.frozen = [...deployment.frozen, { from, until }];
      return freezeAnswer(deployment_id, from, until, day);
    }
    case "token":
      fleet.callers.give(effect.caller, effect.digest);
      return tokenAnswer(effect.caller, effect.day);
    case "plan": {
      const plan = { day: effect.day, slots: effect.slots, groups: effect.groups };
      fleet.plans.set(plan.day, plan);
      return planAnswer(plan);
    }
  }
}

function deploymentOf(fleet: Fleet, deploymentId: string): Deployment {
  return fleet.deployments.get(deploymentId)!;
}

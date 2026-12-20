/**
 * The changes an accepted command makes. An effect carries everything that was decided, so
 * applying it again to the same state always gives the same result: the journal relies on it.
 */
import type { Caller } from "./callers.ts";
import type { Command } from "./commands.ts";
import type { Fleet } from "./fleet.ts";
import type { Advisory, Deployment, Release, UpgradeGroup } from "./model.ts";
import type { Moment } from "./moments.ts";
import type { Answer } from "./answers.ts";
import {
  acceptanceAnswer, advisoryAnswer, freezeAnswer, planAnswer, recordAnswer, releaseAnswer, tokenAnswer, yankAnswer,
} from "./answers.ts";

export type Effect =
  | Exclude<Command, { type: "token" | "plan" | "freeze" | "acceptance" }>
  | { readonly type: "token"; readonly caller: Caller; readonly digest: string; readonly day: number }
  | {
      readonly type: "freeze";
      readonly deployment_id: string;
      readonly from: number;
      readonly until: number;
      readonly day: number;
    }
  | {
      readonly type: "acceptance";
      readonly deployment_id: string;
      readonly advisory_id: string;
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
  const answer = change(fleet, effect, fleet.accept(effect.day));
  // Not every scan changes the fleet of today: `recordScan` sees to it.
  if (!["plan", "token", "scan"].includes(effect.type)) fleet.state = {};
  return answer;
}

function change(fleet: Fleet, effect: Effect, at: Moment): Answer {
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
        amended_day: null,
        withdrawn_day: null,
      };
      fleet.publishAdvisory(advisory, at);
      return advisoryAnswer(201, advisory);
    }
    case "exploited": {
      fleet.flagExploited(effect.advisory_id, effect.since, at);
      return advisoryAnswer(200, fleet.advisories.get(effect.advisory_id)!);
    }
    case "amendment": {
      const { advisory_id, ranges, severity } = effect;
      fleet.amendAdvisory(advisory_id, { ranges, severity }, at);
      return advisoryAnswer(200, fleet.advisories.get(advisory_id)!);
    }
    case "withdrawal":
      fleet.withdrawAdvisory(effect.advisory_id, at);
      return advisoryAnswer(200, fleet.advisories.get(effect.advisory_id)!);
    case "acceptance": {
      const { deployment_id, advisory_id, until, day } = effect;
      const acceptance = { deployment_id, advisory_id, from: day, until };
      fleet.acceptRisk(acceptance);
      return acceptanceAnswer(acceptance);
    }
    case "scan": {
      const deployment = deploymentOf(fleet, effect.deployment_id);
      const running = effect.packages.map((one) =>
        fleet.catalog.install(fleet.catalog.find(one.package, one.version)!, one.version),
      );
      fleet.recordScan(deployment, running, at);
      return recordAnswer(fleet.keepRecord(deployment));
    }
    case "change": {
      const deployment = deploymentOf(fleet, effect.deployment_id);
      const { criticality, windows } = effect;
      fleet.setUp(deployment, { criticality, windows }, at);
      return recordAnswer(fleet.keepRecord(deployment));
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

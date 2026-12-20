/** The requests that change state, once their bodies are known to be well formed. */
import type { PackageKey, Range } from "../versions/index.ts";
import type { Caller } from "./callers.ts";
import type { Requirement } from "./model.ts";

export type Command =
  | {
      readonly type: "release";
      readonly package: PackageKey;
      readonly version: string;
      readonly requires: readonly Requirement[];
      readonly day: number;
    }
  | {
      readonly type: "advisory";
      readonly advisory_id: string;
      readonly package: PackageKey;
      readonly ranges: readonly Range[];
      readonly severity: number;
      readonly likelihood: number;
      readonly day: number;
    }
  | {
      readonly type: "exploited";
      readonly advisory_id: string;
      /** The day from which it has been exploited. */
      readonly since: number;
      readonly day: number;
    }
  | {
      readonly type: "amendment";
      readonly advisory_id: string;
      readonly ranges?: readonly Range[];
      readonly severity?: number;
      readonly day: number;
    }
  | { readonly type: "withdrawal"; readonly advisory_id: string; readonly day: number }
  | {
      readonly type: "acceptance";
      readonly deployment_id: string;
      readonly advisory_id: string;
      readonly until: number;
      readonly day: number;
      /** Who asks: a team may accept risks only for its own deployments. */
      readonly by: Caller;
    }
  | {
      readonly type: "scan";
      readonly deployment_id: string;
      readonly packages: readonly { readonly package: PackageKey; readonly version: string }[];
      readonly day: number;
    }
  | {
      readonly type: "change";
      readonly deployment_id: string;
      readonly criticality?: number;
      readonly windows?: readonly number[];
      readonly day: number;
    }
  | { readonly type: "token"; readonly caller: Caller; readonly token: string; readonly day: number }
  | { readonly type: "plan"; readonly slots: number; readonly day: number }
  | { readonly type: "yank"; readonly package: PackageKey; readonly version: string; readonly day: number }
  | {
      readonly type: "freeze";
      readonly deployment_id: string;
      readonly from: number;
      readonly until: number;
      readonly day: number;
      /** Who asks: a team may freeze only its own deployments. */
      readonly by: Caller;
    };

/** The requests that change state, once their bodies are known to be well formed. */
import type { Range } from "../version.ts";
import type { Caller } from "./callers.ts";

export type Command =
  | { readonly type: "release"; readonly package: string; readonly version: string; readonly day: number }
  | {
      readonly type: "advisory";
      readonly advisory_id: string;
      readonly package: string;
      readonly ranges: readonly Range[];
      readonly severity: number;
      readonly likelihood: number;
      readonly day: number;
    }
  | { readonly type: "exploited"; readonly advisory_id: string; readonly day: number }
  | {
      readonly type: "scan";
      readonly deployment_id: string;
      readonly packages: readonly { readonly package: string; readonly version: string }[];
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
  | { readonly type: "plan"; readonly slots: number; readonly day: number };

import type { z } from "zod";
import { activityMethods } from "./activity";
import { approvalsMethods } from "./approvals";
import { decisionAssistMethods } from "./decision-assist";
import { decisionModelsMethods } from "./decision-models";
import { diagnosticsLogsMethods } from "./diagnostics-logs";
import { liveStreamMethods } from "./live-stream";
import type { HostRpcMethodDefinition } from "./methods";
import { ollamaMethods } from "./ollama";
import { secretsOwnerMethods } from "./secrets-owner";
import { sessionLifecycleMethods } from "./session-lifecycle";
import { sideThreadsMethods } from "./side-threads";

/** Method inventories of feature contracts, composed once so `methods.ts` needs one entry. */
export function featureMethods(
  workflow: (
    requiredCapability: string,
    params: z.ZodType,
    result: z.ZodType,
    query?: boolean,
  ) => HostRpcMethodDefinition,
) {
  return {
    ...decisionAssistMethods(workflow),
    ...decisionModelsMethods(workflow),
    ...activityMethods(workflow),
    ...approvalsMethods(workflow),
    ...diagnosticsLogsMethods(workflow),
    ...liveStreamMethods(workflow),
    ...ollamaMethods(workflow),
    ...secretsOwnerMethods(workflow),
    ...sessionLifecycleMethods(workflow),
    ...sideThreadsMethods(workflow),
  };
}

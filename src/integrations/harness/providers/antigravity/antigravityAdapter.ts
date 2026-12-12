import {
  bindAntigravitySession,
  cancelAntigravityTurn,
  forgetAntigravitySession,
  respondAntigravityApproval,
  respondAntigravityQuestion,
  sendAntigravityTurn,
  antigravitySteerReady,
  steerAntigravityTurn,
  stopAntigravitySession,
} from "./antigravity";
import { antigravitySteerSupported } from "./antigravitySteer";
import { refreshAntigravityCatalog } from "./antigravityCatalog";
import { generateAntigravitySessionTitle } from "./antigravityTitle";
import { runAntigravityTextPrompt } from "./antigravityText";
import {
  bindAntigravityStreamSession,
  cancelAntigravityStreamTurn,
  forgetAntigravityStreamSession,
  sendAntigravityStreamTurn,
  stopAntigravityStreamSession,
} from "./antigravityStream";
import { resolveAntigravityBinary } from "../../core/child";
import { leanContext } from "../../core/nativeToolLimits";
import type { SendTurnInput } from "../../core/types";
import { registerHarness, type HarnessAdapter } from "../../core/registry";
import { settleProviderRetirements } from "../../core/providerRetirement";
import { assertProviderOperation, finishProviderOperation } from "../turnWriter";

/**
 * Transport comes from the binary the host found, not the platform: ACP where
 * the ACP server exists, agy headless stream-json where only the CLI does.
 * A session only ever uses one, so lifecycle calls reach both safely.
 */
async function sendTurn(input: SendTurnInput): Promise<void> {
  if (leanContext(input.modelSettings)) {
    assertProviderOperation(input.operationContext);
    finishProviderOperation(input.operationContext);
    throw new Error(
      "Antigravity chat-only mode is unavailable: its active agent still exposes tools.",
    );
  }
  const binary = await resolveAntigravityBinary();
  if (binary.transport === "stream-json") {
    return sendAntigravityStreamTurn(input, binary);
  }
  return sendAntigravityTurn(input);
}

export const antigravityAdapter: HarnessAdapter = {
  id: "antigravity",
  live: true,
  // Only `agy acp` joins a follow-up into the running turn; the probe sets this.
  get canSteer() {
    return antigravitySteerSupported();
  },
  sendTurn,
  steerTurn: steerAntigravityTurn,
  steerReady: antigravitySteerReady,
  cancelTurn: async (sessionId, context) => {
    await settleProviderRetirements([
      cancelAntigravityTurn(sessionId, context),
      cancelAntigravityStreamTurn(sessionId, context),
    ]);
  },
  respondApproval: respondAntigravityApproval,
  respondQuestion: respondAntigravityQuestion,
  stopSession: async (sessionId, context) => {
    await settleProviderRetirements([
      stopAntigravitySession(sessionId, context),
      stopAntigravityStreamSession(sessionId, context),
    ]);
  },
  forgetSession: async (sessionId, context) => {
    await settleProviderRetirements([
      forgetAntigravitySession(sessionId, context),
      forgetAntigravityStreamSession(sessionId, context),
    ]);
  },
  bindSession: (threadId, providerSessionId, cwd, accountId) => {
    bindAntigravitySession(threadId, providerSessionId, cwd, accountId);
    bindAntigravityStreamSession(threadId, providerSessionId, cwd, accountId);
  },
  refreshCatalog: refreshAntigravityCatalog,
  generateTitle: generateAntigravitySessionTitle,
  runTextPrompt: runAntigravityTextPrompt,
};

let registered = false;

export function ensureAntigravityRegistered(): void {
  if (registered) return;
  registerHarness(antigravityAdapter);
  registered = true;
}

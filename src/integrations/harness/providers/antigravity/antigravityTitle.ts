import type { HarnessOperationContext } from "../../core/types";
import type { GeneratedSessionTitle } from "@bycoda/core/session-title";
import { generateSessionTitle } from "../../core/titleGeneration";
import { runAntigravityTextPrompt } from "./antigravityText";

/** Antigravity text turn that returns a sidebar title, or null on failure. */
export async function generateAntigravitySessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  model?: string;
  modelSettings?: Record<string, string>;
  providerAccountId?: string;
  operationContext?: HarnessOperationContext;
}): Promise<GeneratedSessionTitle | null> {
  return generateSessionTitle(input, runAntigravityTextPrompt);
}

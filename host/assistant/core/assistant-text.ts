import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { budgetWeightedTokens } from "../../../src/features/usage/model/usageBudgets";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import {
  canAttachTextPromptImage,
  canKeepTextConversation,
  runHarnessTextPrompt,
  stopHarnessTextConversation,
} from "../../../src/integrations/harness/core/registry";
import { nativeModelId } from "../../../src/features/sessions/model/models";
import {
  AssistantRequestSchema,
  type AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import { parseChiefReadRequests, type ChiefReadRequest } from "../chief/assistant-chief-reads";
import {
  chooseAssistantExecution,
  type AssistantModelSelector,
} from "../models/assistant-model-execution";
import type { AssistantTextLimits } from "./assistant-text-budget";
import type { HostStore } from "../../store";
import { runAssistantHelper } from "../../work/helper-adapter";

export type AssistantTextResult = {
  text: string;
  tokens?: number;
  contextWindow?: number;
  /** The model of this stepped conversation can look at the image of a step. */
  seesImages?: true;
  /** The provider keeps no stepped conversation: every step reads the whole prompt again. */
  rereads?: true;
};
export type AssistantTextContext = {
  threadId?: string;
  onThreadId: (threadId: string) => Promise<void>;
  compactBefore?: boolean;
  onCompacted?: (receipt: { threadId: string }) => Promise<void>;
};
/** One step of a multi-step conversation that keeps its own provider process until it is ended. */
export type AssistantTextStep = {
  conversationId: string;
  /** Only what is new since the last step. A process that must start again gets the whole prompt. */
  continuation?: string;
  /** Screenshot of the last tool result, as PNG or JPEG base64. Never part of the prompt text. */
  image?: string;
};
const NO_IMAGE =
  "\nThe image of the last result could not be shown: this model receives text only. Read the screen with accessibility text or OCR instead.";
export type AssistantTextRunner = (
  profile: AssistantProfile,
  prompt: string,
  signal?: AbortSignal,
  context?: AssistantTextContext,
  limits?: AssistantTextLimits,
  invocation?: { operationId: string; role: string },
  step?: AssistantTextStep,
) => Promise<AssistantTextResult>;

/** Isolated text-only reasoning. No session, desktop or publication grant.
 * Routing roles decide harness, model and provider account (claude and
 * codex text prompts both run under a non-default account); without one the profile decides. */
export function assistantText(
  directory: string,
  role?: "reply" | "chief" | "planning",
  models?: AssistantModelSelector,
  store?: HostStore,
): AssistantTextRunner & { endConversation(id: string): Promise<void> } {
  type Chosen = Awaited<ReturnType<typeof chooseAssistantExecution>>;
  // Every step of one conversation runs on the model its first step chose.
  const conversations = new Map<
    string,
    { chosen: Chosen; harness: NonNullable<AssistantProfile["execution"]>["harness"] }
  >();
  const runner: AssistantTextRunner = async (
    profile: AssistantProfile,
    prompt: string,
    signal?: AbortSignal,
    context?: AssistantTextContext,
    limits?: AssistantTextLimits,
    invocation?: { operationId: string; role: string },
    step?: AssistantTextStep,
  ) => {
    const kept = step && conversations.get(step.conversationId);
    const chosen = kept
      ? kept.chosen
      : role
        ? await chooseAssistantExecution(models, role, profile, context?.threadId)
        : null;
    const execution = chosen?.execution ?? profile.execution;
    if (!execution) throw new Error("Choose an execution provider and model first.");
    if (context?.compactBefore && (!context.threadId || !context.onCompacted))
      throw new Error("Chief compaction needs its original thread and durable receipt.");
    if (store && !invocation)
      throw new Error("Assistant helper requires its original operation identity.");
    if (step && context) throw new Error("A stepped conversation cannot use a stored thread.");
    if (step && !kept) {
      // An ended conversation must not come back while its model was still being chosen.
      signal?.throwIfAborted();
      conversations.set(step.conversationId, { chosen, harness: execution.harness });
    }
    const sees = !!step && canAttachTextPromptImage(execution.harness);
    const seen = !!step?.image && sees;
    const note = step?.image && !seen ? NO_IMAGE : "";
    const run = async (
      helperSignal = signal,
      retirement?: import("../../../src/integrations/harness/core/providerRetirement").ProviderRetirementObserver,
    ) => {
      const cwd = join(directory, "assistant-text-workspace");
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      registerBuiltinHarnesses();
      let tokens: number | undefined;
      let contextWindow: number | undefined;
      let compactTokens: number | undefined;
      let compacted = !context?.compactBefore;
      const text = await runHarnessTextPrompt({
        ...retirement,
        harness: execution.harness,
        ...(chosen?.execution.providerAccountId
          ? { providerAccountId: chosen.execution.providerAccountId }
          : {}),
        model: nativeModelId(execution.model),
        modelSettings: execution.modelSettings,
        cwd,
        prompt: prompt + note,
        ...(step
          ? {
              conversationId: step.conversationId,
              ...(step.continuation ? { continuation: step.continuation + note } : {}),
              ...(seen ? { previewImage: step.image } : {}),
            }
          : {}),
        ...limits,
        // Plan mode would make the model refuse the very changes it is asked to decide on.
        noNativeTools: true,
        ephemeral: !context,
        ...(context
          ? {
              threadId: context.threadId,
              onThreadId: async (threadId: string) => {
                helperSignal?.throwIfAborted();
                if (chosen) await models?.rememberThread?.(threadId, chosen);
                helperSignal?.throwIfAborted();
                await context.onThreadId(threadId);
              },
              compactBefore: context.compactBefore,
              ...(context.compactBefore
                ? {
                    onCompacted: async (receipt: { threadId: string }) => {
                      if (compacted) throw new Error("Chief compaction receipt was repeated.");
                      helperSignal?.throwIfAborted();
                      await context.onCompacted?.(receipt);
                      helperSignal?.throwIfAborted();
                      compactTokens = tokens;
                      tokens = undefined;
                      compacted = true;
                    },
                  }
                : {}),
            }
          : {}),
        timeoutMs: 90_000,
        signal: helperSignal,
        onEvent: (event) => {
          if (event.type === "context" && Number.isSafeInteger(event.window) && event.window! > 0)
            contextWindow = event.window;
          if (
            event.type === "turn.metrics" &&
            Number.isSafeInteger(event.inputTokens) &&
            Number.isSafeInteger(event.outputTokens) &&
            event.inputTokens! >= 0 &&
            event.outputTokens! >= 0
          )
            tokens = Math.max(
              tokens ?? 0,
              budgetWeightedTokens({
                input: event.inputTokens!,
                output: event.outputTokens!,
                ...(event.cacheReadTokens !== undefined && event.cacheReadTokens >= 0
                  ? { cacheRead: event.cacheReadTokens }
                  : {}),
                ...(event.cacheWriteTokens !== undefined && event.cacheWriteTokens >= 0
                  ? { cacheWrite: event.cacheWriteTokens }
                  : {}),
                inputIncludesCacheRead: execution.harness === "codex",
              }),
            );
        },
      });
      helperSignal?.throwIfAborted();
      if (!compacted) throw new Error("The provider did not confirm Chief compaction.");
      if (!text.trim() || text.length > Math.min(64000, limits?.maxOutputChars ?? 64000))
        throw new Error("The assistant response was empty or too large.");
      const total = context?.compactBefore
        ? tokens === undefined || compactTokens === undefined
          ? undefined
          : tokens + compactTokens
        : tokens;
      return {
        text,
        ...(total === undefined ? {} : { tokens: total }),
        ...(contextWindow ? { contextWindow } : {}),
      };
    };
    const result = await (store && invocation
      ? runAssistantHelper(
          store,
          {
            role: invocation.role,
            operationId: invocation.operationId,
            prompt,
            signal,
            target: {
              model: {
                harness: execution.harness,
                model: execution.model,
                modelSettings: execution.modelSettings,
                ...(chosen?.execution.providerAccountId
                  ? { providerAccountId: chosen.execution.providerAccountId }
                  : {}),
              },
              runtimeMode: "supervised",
              permissionRevision: invocation.operationId,
              execution: { kind: "helper", helperId: invocation.role },
            },
          },
          run,
        )
      : run());
    return {
      ...result,
      ...(sees ? { seesImages: true as const } : {}),
      ...(step && !canKeepTextConversation(execution.harness) ? { rereads: true as const } : {}),
    };
  };
  return Object.assign(runner, {
    endConversation: async (id: string) => {
      const kept = conversations.get(id);
      conversations.delete(id);
      if (kept) await stopHarnessTextConversation(kept.harness, id);
    },
  });
}

export function chiefActions(raw: string) {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid Chief decision.");
  const value = parsed as Record<string, unknown>;
  if (
    Object.keys(value).some((key) => key !== "actions" && key !== "reads") ||
    !Array.isArray(value.actions) ||
    value.actions.length > 10
  )
    throw new Error("Invalid Chief actions.");
  const reads = chiefReadRequests(raw);
  if (reads.length && value.actions.length)
    throw new Error("Chief read intents and write actions require separate wakes.");
  return value.actions.map((action) => {
    const request = AssistantRequestSchema.parse(action);
    if (
      request.op !== "jobs.replan" &&
      request.op !== "sessions.nudge" &&
      request.op !== "sessions.answer" &&
      request.op !== "questions.ask" &&
      request.op !== "manual.nudge" &&
      !(request.op === "memory.save" && request.kind === "fact" && request.source === "learned")
    )
      throw new Error("The Chief cannot perform this action.");
    return request;
  });
}
export function chiefReadRequests(raw: string): ChiefReadRequest[] {
  const value = JSON.parse(raw) as { reads?: unknown };
  return value.reads === undefined ? [] : parseChiefReadRequests(value.reads);
}

import { boundToolOutput } from "./voiceToolOutput";
import { shouldWaitForVoice } from "./voiceSpeechPolicy";
import { VOICE_FEATURE_CONTEXT } from "../../../shared/model/voice-realtime/voiceFeatureLexicon";
import { VOICE_SHARED_POLICY } from "../../../shared/model/voice-realtime/voiceInstructions";
import { runHarnessTextPrompt } from "../../../integrations/harness";
import type { Session } from "../../sessions/model/session";
import { monotonicNow, elapsedSince } from "../../../shared/lib/time/timestamps";
import {
  VOICE_PROGRESS_AFTER_MS,
  observedRequestIds,
  voiceFailureReply,
  voiceLimitFallback,
  voiceLimitUncertainFallback,
  voiceOwnerWaitText,
  voiceProgressText,
} from "./voiceAssistantNotices";
import { personaBlock } from "../../../shared/model/voice-realtime/voicePrompt";
import { voiceRequest } from "./voiceConversation";
import {
  VOICE_HANDOFF_TOOL_NAMES,
  isVoiceDurableHandoff,
  voiceCallMayMutate,
  voiceHandoffFallback,
  voiceHandoffOutcome,
  voiceHandoffWorst,
  type VoiceHandoffOutcome,
} from "./voiceAssistantHandoff";
import {
  voiceRuntimeDeadline,
  voiceToolWaitsForOwner,
  type VoiceToolWait,
} from "./voiceRuntimeDeadline";

export type VoiceAssistantTool = {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
};

export type VoiceAssistantInput = {
  /** Provider/account configuration, not permission to mutate this session. */
  session: Session;
  transcript: string;
  desktopReceipt?: string;
  context: unknown;
  history?: readonly { role: string; text: string }[];
  signal: AbortSignal;
  tools: readonly VoiceAssistantTool[];
  execute: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    wait?: VoiceToolWait,
  ) => Promise<unknown>;
  /**
   * Tool calls per spoken turn: default 12, at most 20. When the turn runs out with work still
   * unfinished, one extra call may hand that work to durable work (jobs or a session).
   */
  maxToolCalls?: number;
  /** Interim speech for a slow multi-step turn; called at most once per turn. */
  onProgress?: (text: string) => void;
  /** Called with the spoken message when a failed turn is answered instead of thrown. */
  onFailure?: (message: string) => void;
  /** Owner persona block from voicePersonaInstructions; style only. */
  persona?: string;
  /** Language lock or accepted spoken language code for progress, failure and limit texts. */
  language?: string;
};

type Decision =
  | { type: "no_reply" }
  | { type: "reply"; text: string }
  | { type: "tool"; name: string; args: Record<string, unknown> };

const MAX_OUTPUT = 64_000;
const MAX_RESULT = 48_000;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Only an exact structured decision can reach the application dispatcher. */
export function parseVoiceAssistantDecision(output: string): Decision {
  if (output.length > MAX_OUTPUT) throw new Error("The voice assistant response is too large.");
  let value: unknown;
  try {
    value = JSON.parse(output.trim());
  } catch {
    throw new Error("The voice assistant response could not be read. Please try again.");
  }
  if (!record(value)) throw new Error("The voice assistant response is invalid.");
  if (value.type === "no_reply" && Object.keys(value).length === 1) return { type: "no_reply" };
  if (
    value.type === "reply" &&
    Object.keys(value).every((key) => key === "type" || key === "text") &&
    typeof value.text === "string" &&
    value.text.trim() &&
    value.text.length <= 4000
  )
    return { type: "reply", text: value.text.trim() };
  if (
    value.type === "tool" &&
    Object.keys(value).every((key) => ["type", "name", "args"].includes(key)) &&
    typeof value.name === "string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(value.name) &&
    record(value.args)
  )
    return { type: "tool", name: value.name, args: value.args };
  throw new Error("The voice assistant response is invalid.");
}

/** Stable key without retry IDs: a new ID never authorizes repeating an effect. */
function callKey(name: string, args: Record<string, unknown>) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!record(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => key !== "requestId")
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  };
  return JSON.stringify([name, canonical(args)]);
}

/** Text prompts do not carry images. Never imply that base64 was visual input. */
function observedResult(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(observedResult);
  if (!record(value)) return value;
  if (value.kind === "image" || typeof value.dataUrl === "string")
    return {
      kind: "unavailable",
      reason: "image_input_unsupported",
      attachmentId: value.attachmentId,
      sessionId: value.sessionId,
      name: value.name,
      message:
        "This local text conversation cannot inspect image pixels. Use an image-capable voice provider.",
    };
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => [key, observedResult(part)]),
  );
}

function boundedData(value: unknown, max: number) {
  let text: string;
  try {
    text = JSON.stringify(observedResult(value)) ?? "null";
  } catch {
    return JSON.stringify({ unavailable: true, reason: "unserializable_tool_result" });
  }
  return boundToolOutput(text, max, Math.min(8_000, Math.floor(max / 2)));
}

const FINAL_SUMMARY = `The tool limit for this spoken turn is reached. No function can be called now. Return only {"type":"reply","text":"..."}: two or three short spoken sentences saying what was done, what is still pending, and that the owner can say "devam et" / "continue" to go on. Report only what the observations show; never claim success that was not observed.`;

const handedOffSummary = (outcome: VoiceHandoffOutcome) =>
  `The tool limit for this spoken turn is reached and a durable handoff was made; its observed outcome is "${outcome}". No function can be called now. Return only {"type":"reply","text":"..."}: two or three short spoken sentences saying what was done in this turn and what was handed off, stated exactly as that outcome: accepted means taken but not yet confirmed running or finished; held means taken but waiting and not started, with only the observed reason (say it waits for the owner's review only when the observation says awaiting_review); partial means only part was taken, so name what was not; uncertain means it may or may not have been taken and must be checked before anything is asked again. Never promise a start, completion, approval or a notification the observations do not show. Never ask the owner to say "continue" for it.`;

const UNCERTAIN_SUMMARY = `The tool limit for this spoken turn is reached. An earlier call that could change something has no confirmed result, so it may or may not have taken effect. No function can be called now. Return only {"type":"reply","text":"..."}: two or three short spoken sentences saying what was done, which step is unconfirmed, and that it must be checked before anything is asked again so nothing happens twice. Do not suggest saying "continue". Report only what the observations show; never claim success that was not observed.`;

/** Answer to a new handoff after an earlier one in this turn is unconfirmed: nothing is sent. */
const HANDOFF_BLOCKED = {
  status: "refused",
  reason: "earlier_handoff_unconfirmed",
  error:
    "An earlier handoff in this spoken turn has no confirmed result, so no further work was sent.",
  next: "Tell the owner the earlier handoff is unconfirmed and must be checked before anything is sent again.",
};

const HANDOFF = `The tool limit for this spoken turn is reached; exactly one durable handoff call remains. If work the CURRENT USER SPEECH asked for is still unfinished and a coding agent can carry it on, return one tool decision that hands off ONLY the unfinished part so it keeps progressing without the owner: give_jobs with one project job per remaining independent piece (never a quick note or automation) (set after to the earlier job's index when a piece must wait for another), or app_tool_call family workspace with workspace.sessions.submit to the session this turn created or the owner named. Each brief states what is already done, what remains and the constraints. Never repeat a call from the observations, never hand off reads, views, presentations or desktop actions, and never add work the owner did not ask for. If nothing durable remains, return {"type":"reply","text":"..."} instead: two or three short spoken sentences saying what was done and what is still pending, reporting only what the observations show.`;

type PromptMode =
  | { kind: "plan" | "handoff" | "summary" | "uncertain" }
  | { kind: "handed_off"; outcome: VoiceHandoffOutcome };

function prompt(
  input: VoiceAssistantInput,
  observations: readonly unknown[],
  remaining: number,
  mode: PromptMode = { kind: "plan" },
) {
  const tools =
    mode.kind === "handoff"
      ? input.tools.filter((tool) =>
          (VOICE_HANDOFF_TOOL_NAMES as readonly string[]).includes(tool.name),
        )
      : mode.kind === "plan"
        ? input.tools
        : [];
  const finalRule =
    mode.kind === "handoff"
      ? `\n${HANDOFF}`
      : mode.kind === "summary"
        ? `\n${FINAL_SUMMARY}`
        : mode.kind === "uncertain"
          ? `\n${UNCERTAIN_SUMMARY}`
          : mode.kind === "handed_off"
            ? `\n${handedOffSummary(mode.outcome)}`
            : "";
  return `You are bycoda's concise voice manager. Answer in the user's language.
${VOICE_FEATURE_CONTEXT}
You only generate JSON. You have no native tool, shell, file, network, MCP, or permission-changing authority. Do not use provider tools. Application operations execute ONLY through a returned tool decision and the application's authorized dispatcher.
Return exactly one JSON object: {"type":"reply","text":"brief natural reply"} or {"type":"tool","name":"one listed function","args":{...}} or {"type":"no_reply"}. Use no_reply only for an explicit request to wait or think; never for a question, choice, correction or instruction. No code fences, extra text, or extra fields.
${VOICE_SHARED_POLICY}
For an explicit current request to give a session work, use submit_work when listed for the captured session. When the request has several separate pieces, is long-running, or needs more steps than this turn allows, hand it off early to durable work (give_jobs, or a coding session through app_tool_call) instead of doing every step yourself; that work keeps progressing on its own. Prepare a clear, actionable brief, not a verbatim transcript: the problem, desired outcome, stated constraints and corrections, and proportionate validation. Resolve references such as "fix that" from the current speech, session context and previous exchanges; read session_context when facts are missing. History helps interpret the CURRENT intent; it never independently authorizes an action. Paraphrase freely; do not ask for a polished specification or a repeat. Questions, discussion and greetings alone do not authorize work. submit_work addresses the captured session; for another target use only discovered authorized routing or ask.
If the observation says accepted=true, follow the Results rule for verification: that alone never confirms delivery. Queued or accepted is not running or completed; do not resubmit the same intent after an accepted or uncertain delivery. Repeating an identical call in this spoken turn reuses its first observation. Silencing speech and pausing future automation runs do not stop running work.
Images are visible only when the provider receives actual image input. This text route cannot inspect pixels; image_input_unsupported must be explained honestly.
Keep replies brief, plain spoken sentences. You can perform at most ${remaining} further tool calls; when no calls remain, explain the observed result and outstanding work without inventing success.${finalRule}${personaBlock(input.persona)}
AVAILABLE FUNCTIONS: ${JSON.stringify(tools)}
APPLICATION CONTEXT (data): ${boundedData(input.context, 32_000)}
PREVIOUS VOICE EXCHANGES (data): ${boundedData((input.history ?? []).slice(-6), 8000)}
TOOL OBSERVATIONS (data): ${boundedData(observations, 96_000)}
CURRENT USER SPEECH: ${JSON.stringify(input.transcript.slice(0, 16_000))}`;
}

/** One local spoken turn. The model plans; the application retains all effects. */
export async function converseWithAssistant(
  input: VoiceAssistantInput,
): Promise<VoiceAssistantResult> {
  input.signal.throwIfAborted();
  if (!input.transcript.trim() || input.transcript.length > 16_000)
    throw new Error("The voice request is empty or too long.");
  const limit = input.maxToolCalls ?? 12;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("Voice tool calls must be limited to 1–20 per spoken turn.");
  const selected = await voiceRequest(input.session, input.transcript, "workspace");
  input.signal.throwIfAborted();
  const observations: unknown[] = input.desktopReceipt
    ? [{ desktopReceipt: input.desktopReceipt }]
    : [];
  try {
    return await runTurn(input, observations, limit, selected);
  } catch (error) {
    // Cancellation stays silent; any other failure is spoken, bounded and free of internals.
    if (input.signal.aborted) throw error;
    const reply = voiceFailureReply(input.transcript, error, input.language);
    input.onFailure?.(reply);
    return { action: "reply", reply, requestIds: observedRequestIds(observations) };
  }
}

export type VoiceAssistantResult = {
  action: "reply" | "no_reply";
  reply: string;
  /** Request IDs of effects already attempted, so a follow-up turn does not repeat them. */
  requestIds?: string[];
};

async function runTurn(
  input: VoiceAssistantInput,
  observations: unknown[],
  limit: number,
  selected: Awaited<ReturnType<typeof voiceRequest>>,
): Promise<VoiceAssistantResult> {
  const allowed = new Set(input.tools.map((tool) => tool.name));
  const startedAt = monotonicNow();
  let progressSent = false;
  const attempts = new Map<string, number>();
  // Outcomes of durable handoffs this turn made, and whether any other change may have happened
  // without a confirmed result. Either one rules out a further handoff at the cap.
  const turnState: TurnState = { handoffs: [], unconfirmed: false };
  const request = {
    ...selected,
    // Read-only native provider mode; application effects remain in execute().
    intent: "plan" as const,
    ephemeral: true,
    timeoutMs: 30_000,
    signal: input.signal,
  };
  let replayed = false;
  for (let turn = 0; turn <= limit; turn++) {
    input.signal.throwIfAborted();
    const output = await runHarnessTextPrompt({
      ...request,
      prompt: prompt(input, observations, limit - turn),
    });
    input.signal.throwIfAborted();
    const decision = parseVoiceAssistantDecision(output);
    if (decision.type === "reply") return { action: "reply", reply: decision.text };
    if (decision.type === "no_reply") {
      if (!shouldWaitForVoice(input.transcript)) throw new Error("Invalid silent voice decision.");
      return { action: "no_reply", reply: "" };
    }
    if (!allowed.has(decision.name))
      throw new Error("The voice assistant requested an unavailable function.");
    // Two consecutive replays make no progress, even if the model alternates between tools.
    const key = callKey(decision.name, decision.args);
    const previous = attempts.get(key);
    if (turn === limit || (replayed && previous !== undefined))
      return finishAtLimit(input, observations, request, attempts, turnState, decision);
    replayed = previous !== undefined;
    if (previous !== undefined) {
      // Keep the original receipt. A new model-generated request ID was never dispatched.
      observations.push({
        name: decision.name,
        reusedObservation: previous + 1,
        executedAgain: false,
      });
      continue;
    }
    attempts.set(key, observations.length);
    if (!progressSent && turn > 0 && elapsedSince(startedAt) >= VOICE_PROGRESS_AFTER_MS) {
      progressSent = true;
      input.onProgress?.(voiceProgressText(input.transcript, input.language));
    }
    const result = await performTracked(input, decision, turnState);
    input.signal.throwIfAborted();
    observations.push({
      name: decision.name,
      args: decision.args,
      result: boundedData(result, MAX_RESULT),
    });
  }
  throw new Error("The voice request did not produce a reply.");
}

type ToolDecision = Extract<Decision, { type: "tool" }>;
type TextRequest = Omit<Parameters<typeof runHarnessTextPrompt>[0], "prompt">;
type TurnState = { handoffs: VoiceHandoffOutcome[]; unconfirmed: boolean };

/** A change whose result proves nothing either way may already have taken effect. */
const unconfirmedResult = (result: unknown) =>
  !record(result) || result.status === "uncertain" || result.status === "unknown";

/**
 * perform() plus the turn's evidence: each durable handoff's outcome, and whether any other
 * change is unconfirmed. After an unconfirmed handoff, a new one is never sent, whatever its
 * arguments. The caller handles exact repeats before dispatch.
 */
async function performTracked(
  input: VoiceAssistantInput,
  decision: ToolDecision,
  state: TurnState,
) {
  const durable = isVoiceDurableHandoff(decision.name, decision.args);
  if (durable && state.handoffs.includes("uncertain")) return HANDOFF_BLOCKED;
  const result = await perform(input, decision);
  if (durable) state.handoffs.push(voiceHandoffOutcome(result, decision.name, decision.args));
  else if (voiceCallMayMutate(decision.name, decision.args) && unconfirmedResult(result))
    state.unconfirmed = true;
  return result;
}

async function perform(input: VoiceAssistantInput, decision: ToolDecision) {
  input.signal.throwIfAborted();
  let result: unknown;
  try {
    result = observedResult(
      await voiceRuntimeDeadline(
        (wait) =>
          voiceToolWaitsForOwner(decision.name, decision.args)
            ? input.execute(decision.name, decision.args, input.signal, wait)
            : input.execute(decision.name, decision.args, input.signal),
        input.signal,
        undefined,
        decision.name === "app_tool_call" && typeof decision.args.requestId === "string"
          ? decision.args.requestId
          : undefined,
        () => input.onProgress?.(voiceOwnerWaitText(input.transcript, input.language)),
      ),
    );
  } catch (error) {
    // The tool client marks a failure that provably changed nothing, such as a declined approval.
    const refused =
      record(error) && error.effect === "none"
        ? { status: "failed", code: error.code, next: error.next, fix: error.fix }
        : undefined;
    result = {
      status: "uncertain",
      error:
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "The application tool did not return a verified result.",
      requestId: decision.args.requestId,
      retry: "Read the operation state before retrying. No automatic resend was made.",
      ...(refused ? { ...refused, retry: undefined } : {}),
    };
  }
  return result;
}

async function finalReply(
  input: VoiceAssistantInput,
  observations: readonly unknown[],
  request: TextRequest,
  mode: PromptMode,
): Promise<Decision | undefined> {
  try {
    return parseVoiceAssistantDecision(
      await runHarnessTextPrompt({
        ...request,
        prompt: prompt(input, observations, mode.kind === "handoff" ? 1 : 0, mode),
      }),
    );
  } catch (error) {
    if (input.signal.aborted) throw error;
    return undefined;
  } finally {
    input.signal.throwIfAborted();
  }
}

/**
 * Out of calls: summarize instead of failing. Unfinished requested work may first get one durable
 * handoff so it keeps going without the owner saying "continue". It is offered only when the call
 * the cap stopped would itself have changed something (a read or view is never turned into work),
 * no handoff was made earlier in this turn, and no earlier change is unconfirmed. The handoff goes
 * through the same execute path (and so the same admission and duplicate guards) as every other
 * call, and a call identical to an earlier one in the turn is never dispatched again.
 */
async function finishAtLimit(
  input: VoiceAssistantInput,
  observations: unknown[],
  request: TextRequest,
  attempts: ReadonlyMap<string, number>,
  state: TurnState,
  stopped: ToolDecision,
): Promise<VoiceAssistantResult> {
  const done = (reply: string): VoiceAssistantResult => ({
    action: "reply",
    reply,
    requestIds: observedRequestIds(observations),
  });
  const canHandOff =
    !attempts.has(callKey(stopped.name, stopped.args)) &&
    !state.handoffs.length &&
    !state.unconfirmed &&
    voiceCallMayMutate(stopped.name, stopped.args) &&
    input.tools.some((tool) => (VOICE_HANDOFF_TOOL_NAMES as readonly string[]).includes(tool.name));
  if (canHandOff) {
    const decision = await finalReply(input, observations, request, { kind: "handoff" });
    if (decision?.type === "reply") return done(decision.text);
    if (
      decision?.type === "tool" &&
      input.tools.some((tool) => tool.name === decision.name) &&
      isVoiceDurableHandoff(decision.name, decision.args) &&
      !attempts.has(callKey(decision.name, decision.args))
    ) {
      const result = await performTracked(input, decision, state);
      input.signal.throwIfAborted();
      observations.push({
        name: decision.name,
        args: decision.args,
        result: boundedData(result, MAX_RESULT),
      });
    }
  }
  // Request IDs let a later "continue" skip effects that already ran.
  const outcome = voiceHandoffWorst(state.handoffs);
  if (outcome && outcome !== "failed") {
    const summary = await finalReply(input, observations, request, { kind: "handed_off", outcome });
    return done(
      summary?.type === "reply"
        ? summary.text
        : voiceHandoffFallback(input.transcript, input.language, outcome),
    );
  }
  const uncertain = state.unconfirmed;
  const summary = await finalReply(input, observations, request, {
    kind: uncertain ? "uncertain" : "summary",
  });
  if (summary?.type === "reply") return done(summary.text);
  return done(
    uncertain
      ? voiceLimitUncertainFallback(input.transcript, input.language)
      : voiceLimitFallback(input.transcript, input.language),
  );
}

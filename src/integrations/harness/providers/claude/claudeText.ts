import {
  captureTextInput,
  prepareTextProcess,
  runTextOperation,
  textPreviewAttachment,
} from "../../core/textSource";
import { isTauri } from "@tauri-apps/api/core";
import { captureByteTurnWriter } from "../turnWriter";
import { killChild } from "../../core/child";
import {
  settleProviderRetirements,
  withProviderRetirement,
  observeProviderProbeCleanup,
  createProviderRetirementLedger,
  preserveProviderFailure,
} from "../../core/providerRetirement";
import { continueAfterFailure, settledTail } from "../../../../shared/lib/promiseQueue";
import { modelsFor, nativeModelId } from "../../../../features/sessions/model/models";
import {
  createChildProcessHandle,
  resolveClaudeBinary,
  spawnChild,
  unwatchChild,
  watchChild,
  type ChildProcessHandle,
} from "../../core/child";
import { isAgentToolName } from "../../core/preview";
import { pushExitStderrTail } from "../../core/exitDiagnostics";
import { nativeReadOnly, ReadOnlyUnsupportedError } from "../../core/nativeToolLimits";
import {
  assistantTextBlocks,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  inputJsonDeltaFromEvent,
  isClaudeUltracodeEffort,
  normalizeClaudeCliEffort,
  parseJsonLine,
  previewFromTool,
  resolveClaudeApiModelId,
  streamDeltaFromEvent,
  stringField,
  summarizeToolRequest,
  toolKindFromName,
  toolStartFromEvent,
  toolTitle,
  createJsonRecordAccumulator,
  turnStatusFromResult,
  turnMetricsFromResult,
  usageFromResult,
} from "./claudeProtocol";
import type { TurnIntent } from "../../../../features/sessions/model/session";
import type { HarnessEvent, HarnessOperationContext } from "../../core/types";
import type { TextPromptInput } from "../../core/registry";
import { withoutOutsideCommand } from "../../core/ownerText";
import { mergeStream } from "../../core/streamText";
import { utilityOutputExceeded, validateTextOutputLimit } from "../../core/textOutput";
import type { ClaudeCliSettings } from "./claudeProtocol";

const retirements = createProviderRetirementLedger("claude.text", killChild);

const TEXT_CHILD_ID = "bycoda-claude-text";
const REQUEST_TIMEOUT_MS = 45_000;
/** The CLI's alias for its newest Haiku, so a retired version is never asked for. */
const TEXT_MODEL = "haiku";

type TextSettings = {
  advisor?: string;
  subagentModel?: string;
  subagentPolicy?: string;
  key: string;
  launchModel: string;
  effort?: string;
  promptEffort?: string;
  settings: ClaudeCliSettings;
  permissionMode?: "plan";
  /** Leaves only the tools that read. A CLI that refuses this limit exits without an answer. */
  nativeReadOnly?: boolean;
  /** No tool at all. A CLI that refuses this limit exits without an answer too. */
  noNativeTools?: boolean;
  /** A run in someone else's checkout reads only the owner's own Claude settings. */
  settingSources?: "user";
  allowedTools: string[];
};

type InFlightTool = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  inputJson: ReturnType<typeof createJsonRecordAccumulator>;
  title: string;
};

type LiveText = {
  child: ChildProcessHandle;
  cwd: string;
  providerAccountId?: string;
  model: string;
  settingsKey: string;
  persistent: boolean;
  threadId?: string;
  /** The warm conversation that owns this process; such a process serves no other prompt. */
  conversationId?: string;
  collecting: boolean;
  output: string;
  outputLimit?: number;
  reasoningChars?: number;
  closed: boolean;
  /** The CLI refused the read-only limit. It exited, so it answered nothing. */
  refused?: Error;
  ready: boolean;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  readyDone: (() => void) | null;
  onEvent?: (event: HarnessEvent) => void;
  toolsByIndex: Map<number, InFlightTool>;
  toolsById: Map<string, InFlightTool>;
  compacting?: boolean;
  compactionConfirmed?: boolean;
};

let live: LiveText | null = null;
let pendingSetup: LiveText | null = null;
let turns: Promise<void> = Promise.resolve();
/**
 * Processes beside the shared one: untrusted-checkout runs (one prompt each) and warm
 * conversations (one process for all their steps). They never join `live` or the queue.
 */
const ownRuns = new Set<LiveText>();

function textSettings(
  model: string,
  modelSettings?: Record<string, string>,
  intent?: TurnIntent,
  maxOutputTokens?: number,
  webLookup?: TextPromptInput["webLookup"],
  noNativeTools = false,
): TextSettings {
  const allowedTools = webFetchRules(webLookup);
  const effort = modelSettings?.effort?.trim() || undefined;
  const context = modelSettings?.context?.trim() || undefined;
  const thinking = modelSettings?.thinking;
  const fast = modelSettings?.fast === "true";
  const readOnly = intent === "plan";
  const nativeLimit = nativeReadOnly(modelSettings);
  const advisor = modelSettings?.advisor;
  const subagentModel = modelSettings?.subagentModel;
  const subagentPolicy = modelSettings?.subagentPolicy;
  const settings: ClaudeCliSettings = {};
  if (maxOutputTokens !== undefined)
    settings.env = { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens) };
  if (thinking === "true" || thinking === "false")
    settings.alwaysThinkingEnabled = thinking === "true";
  if (fast) settings.fastMode = true;
  if (isClaudeUltracodeEffort(effort)) settings.ultracode = true;
  return {
    key: JSON.stringify({
      effort,
      context,
      thinking,
      fast,
      readOnly,
      nativeLimit,
      noNativeTools,
      advisor,
      subagentModel,
      subagentPolicy,
      maxOutputTokens,
      allowedTools,
    }),
    allowedTools,
    advisor,
    subagentModel,
    subagentPolicy,
    launchModel: resolveClaudeApiModelId(model, context),
    effort: normalizeClaudeCliEffort(effort, model),
    promptEffort: effort,
    settings,
    ...(readOnly ? { permissionMode: "plan" as const } : {}),
    ...(nativeLimit ? { nativeReadOnly: true } : {}),
    ...(noNativeTools ? { noNativeTools: true } : {}),
  };
}

/** Pre-allow only a domain-scoped fetch; Claude denies every other unlisted tool without a prompt tool. */
function webFetchRules(webLookup: TextPromptInput["webLookup"]): string[] {
  return (webLookup?.domains ?? []).map((domain) => {
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain))
      throw new Error("Web lookup domain must be a plain hostname.");
    return `WebFetch(domain:${domain})`;
  });
}

function pickTextModel(requested?: string): string {
  const selected = requested?.trim();
  if (selected) return selected.startsWith("claude:") ? nativeModelId(selected) : selected;
  const models = modelsFor("claude");
  const haiku = models.find((model) =>
    /haiku/i.test(`${model.nativeId ?? ""} ${model.name} ${model.id}`),
  );
  return haiku?.nativeId ?? TEXT_MODEL;
}

export async function stopClaudeTextPrompt(conversationId?: string): Promise<void> {
  if (conversationId) {
    await settleProviderRetirements(conversationRuns(conversationId).map((run) => dropLive(run)));
    return;
  }
  await settleProviderRetirements([dropLive(), ...[...ownRuns].map((run) => dropLive(run))]);
}

const conversationRuns = (conversationId: string) =>
  [...ownRuns].filter((run) => run.conversationId === conversationId);

export function warmupClaudeText(
  cwd: string,
  options?: { providerAccountId?: string; model?: string; modelSettings?: Record<string, string> },
): Promise<void> {
  if (!cwd || cwd === "~") return Promise.resolve();
  const run = continueAfterFailure(turns, async () => {
    if (!options) return void (await ensureLive(cwd));
    // Same model and settings as promptOnLive, so the next matching prompt reuses this process.
    const model = pickTextModel(options.model);
    await ensureLive(
      cwd,
      options.providerAccountId,
      model,
      textSettings(model, options.modelSettings),
    );
  });
  turns = settledTail(run);
  return observeProviderProbeCleanup(run);
}

export async function runClaudeTextPrompt(input: TextPromptInput): Promise<string> {
  input = captureTextInput(input);
  // A run in someone else's checkout can take many minutes; the shared queue serves short
  // helper prompts, so it runs beside the queue in a process of its own.
  // A conversation keeps its own process between steps, which a helper prompt must not replace.
  if (input.untrustedCwd || input.conversationId)
    return runTextOperation(input.operationContext, () => promptOnLive(input));
  const run = turns
    .catch(() => undefined)
    .then(() => runTextOperation(input.operationContext, () => promptOnLive(input)));
  turns = settledTail(run);
  return run;
}

async function promptOnLive(input: TextPromptInput): Promise<string> {
  input.signal?.throwIfAborted();
  if (
    isTauri() &&
    !input.operationContext?.nativeControlTurn &&
    !input.operationContext?.hostRun &&
    (input.ephemeral === false || input.threadId || input.compactBefore)
  )
    throw new Error("Standalone text generation requires a new ephemeral thread.");
  if (input.compactBefore && (input.ephemeral !== false || !input.threadId || !input.onCompacted))
    throw new Error("Claude compaction requires its exact persistent utility thread and receipt.");
  if (input.untrustedCwd && (input.ephemeral === false || input.threadId || input.compactBefore))
    throw new Error("A prompt in an untrusted checkout needs a new ephemeral thread.");
  if (input.conversationId && (input.ephemeral === false || input.threadId || input.untrustedCwd))
    throw new Error("A warm conversation owns an ephemeral thread of its own.");
  const model = pickTextModel(input.model);
  validateTextOutputLimit(input.maxOutputTokens);
  validateTextOutputLimit(input.maxOutputChars);
  const settings: TextSettings = {
    ...textSettings(
      model,
      input.modelSettings,
      input.intent,
      input.maxOutputTokens,
      input.webLookup,
      input.noNativeTools,
    ),
    ...(input.untrustedCwd ? { settingSources: "user" as const } : {}),
  };
  // The allowance shrinks at every step and is a launch setting, so it must not end the process.
  if (input.conversationId)
    settings.key = textSettings(
      model,
      input.modelSettings,
      input.intent,
      undefined,
      input.webLookup,
      input.noNativeTools,
    ).key;
  const kept = input.conversationId
    ? await keptConversation(input, model, settings.key)
    : undefined;
  const session =
    kept ??
    (input.untrustedCwd || input.conversationId
      ? await startLive(
          input.cwd,
          input.providerAccountId,
          model,
          settings,
          input.operationContext,
          input,
          true,
        )
      : await ensureLive(
          input.cwd,
          input.providerAccountId,
          model,
          settings,
          input.operationContext,
          input,
        ));
  const prompt = kept ? (input.continuation ?? input.prompt) : input.prompt;
  let answered = false;
  let write: Awaited<ReturnType<ReturnType<typeof captureByteTurnWriter>>>;
  try {
    prepareTextProcess(session.child, input.operationContext);
    write = await captureByteTurnWriter(
      session.child,
      input.operationContext?.nativeControlTurn,
      input.operationContext,
    )();
    input.signal?.throwIfAborted();
  } catch (error) {
    return preserveProviderFailure(session.refused ?? error, dropLive(session), input);
  }
  session.output = "";
  session.outputLimit = input.maxOutputChars;
  session.reasoningChars = 0;
  session.collecting = true;
  session.onEvent = input.onEvent;
  session.toolsByIndex = new Map();
  session.toolsById = new Map();
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abortHandler: (() => void) | undefined;
  const abortPromise = input.signal
    ? new Promise<never>((_, reject) => {
        const cancel = () => {
          session.turnFailed?.(new Error("By-the-way request cancelled"));
          reject(new Error("By-the-way request cancelled"));
        };
        abortHandler = cancel;
        input.signal!.addEventListener("abort", cancel, { once: true });
        if (input.signal!.aborted) cancel();
      })
    : null;

  return withProviderRetirement(
    async () => {
      if (input.compactBefore) {
        session.compacting = true;
        session.compactionConfirmed = false;
        const completed = new Promise<void>((resolve, reject) => {
          session.turnDone = resolve;
          session.turnFailed = reject;
        });
        completed.catch(() => undefined);
        const compact = async () => {
          await write(JSON.stringify(buildClaudeUserMessage({ text: "/compact" })));
          await completed;
        };
        await Promise.race([
          compact(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Claude text compaction timed out")),
              timeoutMs,
            );
          }),
          ...(abortPromise ? [abortPromise] : []),
        ]);
        clearTimeout(timeout);
        timeout = undefined;
        input.signal?.throwIfAborted();
        if (!session.compactionConfirmed || session.threadId !== input.threadId)
          throw new Error(
            "Claude Code did not confirm context compaction for the original Chief thread.",
          );
        await input.onCompacted!({ threadId: session.threadId! });
        input.signal?.throwIfAborted();
        session.compacting = false;
        session.output = "";
        session.reasoningChars = 0;
        session.toolsByIndex.clear();
        session.toolsById.clear();
      }
      const turnPromise = new Promise<void>((resolve, reject) => {
        session.turnDone = resolve;
        session.turnFailed = reject;
      });
      turnPromise.catch(() => undefined);
      // The CLI may have exited before this turn could hear about it.
      if (session.refused) throw session.refused;

      await write(
        JSON.stringify(
          buildClaudeUserMessage({
            // Built for one answer, often from text the owner did not type, so nothing in it runs.
            text: withoutOutsideCommand(prompt, ""),
            attachments: textPreviewAttachment(input.previewImage),
            skillText: "",
            effort: settings.promptEffort,
          }),
        ),
      );

      await Promise.race([
        turnPromise,
        new Promise<void>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Claude text generation timed out")),
            timeoutMs,
          );
        }),
        ...(abortPromise ? [abortPromise] : []),
      ]);

      const output = session.output.trim();
      if (!output) throw new Error("Claude returned empty output.");
      answered = true;
      return output;
    },
    async () => {
      clearTimeout(timeout);
      if (abortHandler && input.signal) {
        input.signal.removeEventListener("abort", abortHandler);
      }
      session.collecting = false;
      session.turnDone = null;
      session.turnFailed = null;
      // An answered step leaves its conversation warm; its owner ends it. Anything else retires.
      if (!answered || !input.conversationId || session.closed) await dropLive(session);
    },
    input,
  ).catch((error: unknown) => {
    // A write to the CLI that just exited fails first, with a less useful reason.
    throw session.refused ?? error;
  });
}

/** The conversation's process when it can take the next step; a changed or dead one is retired. */
async function keptConversation(
  input: TextPromptInput,
  model: string,
  settingsKey: string,
): Promise<LiveText | undefined> {
  const runs = conversationRuns(input.conversationId!);
  if (runs.some((run) => run.collecting))
    throw new Error("The previous step of this conversation is still running.");
  const kept = runs.find(
    (run) =>
      !run.closed &&
      run.cwd === input.cwd &&
      run.providerAccountId === input.providerAccountId &&
      run.model === model &&
      run.settingsKey === settingsKey,
  );
  await settleProviderRetirements(runs.filter((run) => run !== kept).map((run) => dropLive(run)));
  return kept && !kept.closed ? kept : undefined;
}

async function ensureLive(
  cwd: string,
  providerAccountId?: string,
  requestedModel?: string,
  requestedSettings?: TextSettings,
  operationContext?: HarnessOperationContext,
  context?: Pick<
    TextPromptInput,
    "ephemeral" | "threadId" | "onThreadId" | "retirementIdentity" | "onRetired"
  >,
): Promise<LiveText> {
  const model = pickTextModel(requestedModel);
  const settings = requestedSettings ?? textSettings(model);
  const current = live;
  if (current && !current.closed) {
    prepareTextProcess(current.child, operationContext);
    await captureByteTurnWriter(
      current.child,
      operationContext?.nativeControlTurn,
      operationContext,
    )();
    if (live !== current || current.closed) throw new Error("Claude text generator stopped");
  }
  if (
    current &&
    live === current &&
    !current.closed &&
    current.cwd === cwd &&
    current.providerAccountId === providerAccountId &&
    current.model === model &&
    current.settingsKey === settings.key &&
    current.persistent === (context?.ephemeral === false) &&
    (!context?.threadId || context.threadId === current.threadId)
  ) {
    if (current.threadId) await context?.onThreadId?.(current.threadId);
    return current;
  }
  return startLive(cwd, providerAccountId, model, settings, operationContext, context);
}

async function startLive(
  cwd: string,
  providerAccountId?: string,
  model = pickTextModel(),
  settings = textSettings(model),
  operationContext?: HarnessOperationContext,
  context?: Pick<
    TextPromptInput,
    "ephemeral" | "threadId" | "onThreadId" | "retirementIdentity" | "onRetired" | "conversationId"
  >,
  /** A process beside the shared one: it neither replaces nor becomes `live`. */
  own = false,
): Promise<LiveText> {
  const previous = own ? undefined : captureDrop();
  const child = createChildProcessHandle(
    own ? `${TEXT_CHILD_ID}-${crypto.randomUUID()}` : TEXT_CHILD_ID,
    operationContext?.nativeControlTurn,
    operationContext?.nativeControlTurn ? undefined : "utility",
  );
  prepareTextProcess(child, operationContext, true);
  retirements.admitPending(child);
  const session: LiveText = {
    child,
    cwd,
    providerAccountId,
    model,
    settingsKey: settings.key,
    persistent: context?.ephemeral === false,
    ...(context?.ephemeral === false ? { threadId: context.threadId || crypto.randomUUID() } : {}),
    ...(own && context?.conversationId ? { conversationId: context.conversationId } : {}),
    collecting: false,
    output: "",
    closed: false,
    ready: false,
    turnDone: null,
    turnFailed: null,
    readyDone: null,
    toolsByIndex: new Map(),
    toolsById: new Map(),
  };
  // The shared process gives way to its successor; an own process leaves it alone.
  const current = () => !session.closed && (own ? ownRuns.has(session) : pendingSetup === session);
  if (own) ownRuns.add(session);
  else pendingSetup = session;
  const stopping = previous ? dropLive(undefined, previous) : Promise.resolve();
  try {
    await stopping;
    if (!current()) throw new Error("Claude text generator stopped");
    const { path } = await resolveClaudeBinary();
    if (!current()) throw new Error("Claude text generator stopped");
    if (session.threadId) await context?.onThreadId?.(session.threadId);
    const stderrTail: string[] = [];
    watchChild(
      session.child,
      (line) => handleLine(session, line),
      () => {
        session.closed = true;
        if (live === session) live = null;
        if (
          (settings.nativeReadOnly || settings.noNativeTools) &&
          stderrTail.some((line) => /unknown option.*--tools\b/i.test(line))
        )
          session.refused = new ReadOnlyUnsupportedError("Claude Code");
        session.turnFailed?.(session.refused ?? new Error("Claude text generator exited"));
        session.readyDone?.();
        session.turnDone = null;
        session.turnFailed = null;
        session.readyDone = null;
      },
      (line) => pushExitStderrTail(stderrTail, line),
    );
    await spawnChild(
      session.child,
      path,
      buildClaudeSpawnArgs({
        isolated: true,
        persistSession: session.persistent,
        ...(session.persistent
          ? context?.threadId
            ? { resume: context.threadId }
            : { sessionId: session.threadId }
          : {}),
        model: settings.launchModel,
        advisor: settings.advisor,
        subagentModel: settings.subagentModel,
        subagentPolicy: settings.subagentPolicy,
        effort: settings.effort,
        settings: settings.settings,
        permissionMode: settings.permissionMode,
        nativeReadOnly: settings.nativeReadOnly,
        noNativeTools: settings.noNativeTools,
        allowedTools: settings.allowedTools,
        ...(settings.settingSources ? { settingSources: settings.settingSources } : {}),
      }),
      cwd,
      { provider: "claude", id: providerAccountId ?? "default" },
      "claude",
    );
    if (!current()) throw new Error("Claude text generator stopped");
    await captureByteTurnWriter(child, operationContext?.nativeControlTurn, operationContext)();
    if (own) return session;
    pendingSetup = null;
    live = session;
    // Do not wait for `init`: current CLIs emit it only after the first message,
    // and stream-json input is buffered until startup finishes. Waiting delayed
    // every cold prompt (and any prompt queued behind a warmup) by 8 s.
    return session;
  } catch (error) {
    return preserveProviderFailure(
      session.refused ?? error,
      settleProviderRetirements([stopping, dropLive(session)]),
      context,
    );
  }
}

function captureDrop() {
  return {
    targets: [
      ...new Set([live, pendingSetup].filter((entry): entry is LiveText => entry !== null)),
    ],
    cohort: retirements.cohort(TEXT_CHILD_ID),
  };
}
async function dropLive(
  expected?: LiveText,
  captured?: ReturnType<typeof captureDrop>,
): Promise<void> {
  const snapshot = captured ?? captureDrop();
  const targets = expected ? [expected] : snapshot.targets;
  for (const current of targets) {
    if (live === current) live = null;
    if (pendingSetup === current) pendingSetup = null;
    ownRuns.delete(current);
    current.closed = true;
    current.readyDone?.();
    current.turnFailed?.(new Error("Claude text generator stopped"));
    current.turnDone = null;
    current.turnFailed = null;
    current.readyDone = null;
    unwatchChild(current.child);
  }
  await (expected
    ? retirements.retire(targets.map((current) => current.child))
    : settleProviderRetirements([
        snapshot.cohort.retire(),
        retirements.retire(targets.map((current) => current.child)),
      ]));
}

function handleLine(session: LiveText, line: string): void {
  const rec = parseJsonLine(line);
  if (!rec) return;
  const type = stringField(rec, "type");
  if (
    type === "system" &&
    (stringField(rec, "subtype") === "init" || stringField(rec, "subtype") === "initialized")
  ) {
    session.ready = true;
    session.readyDone?.();
    session.readyDone = null;
  }
  if (!session.collecting) return;
  if (
    session.compacting &&
    type === "system" &&
    stringField(rec, "subtype") === "compact_boundary"
  ) {
    if (stringField(rec, "session_id") === session.threadId) session.compactionConfirmed = true;
    return;
  }
  if (type === "assistant") {
    const snapshot = assistantTextBlocks(rec).join("");
    if (snapshot) {
      const output = mergeStream(session.output, snapshot);
      if (!acceptOutput(session, output, session.reasoningChars ?? 0)) return;
      session.output = output;
    }
    return;
  }
  if (type === "stream_event") {
    handleStreamEvent(session, rec);
    return;
  }
  if (type === "result") {
    if (session.compacting && stringField(rec, "session_id") !== session.threadId) {
      session.turnFailed?.(
        new Error("Claude compaction result does not identify its original thread."),
      );
      return;
    }
    const usage = usageFromResult(rec);
    if (usage) session.onEvent?.({ type: "usage", ...usage });
    const metrics = turnMetricsFromResult(rec);
    if (metrics) session.onEvent?.({ type: "turn.metrics", ...metrics });
    const result = turnStatusFromResult(rec);
    if (result.status === "failed" || (session.compacting && result.status !== "completed")) {
      session.turnFailed?.(new Error(result.error ?? "Claude turn failed"));
    } else {
      session.turnDone?.();
    }
    session.turnDone = null;
    session.turnFailed = null;
  }
}

function handleStreamEvent(session: LiveText, rec: Record<string, unknown>): void {
  const delta = streamDeltaFromEvent(rec);
  if (delta) {
    if (delta.kind === "assistant") {
      if (!acceptOutput(session, session.output + delta.text, session.reasoningChars ?? 0)) return;
      session.output += delta.text;
      session.onEvent?.({ type: "message.delta", text: delta.text });
    } else {
      const reasoningChars = (session.reasoningChars ?? 0) + delta.text.length;
      if (!acceptOutput(session, session.output, reasoningChars)) return;
      session.reasoningChars = reasoningChars;
      session.onEvent?.({ type: "reasoning.delta", text: delta.text });
    }
    return;
  }

  const started = toolStartFromEvent(rec);
  if (started) {
    const tool: InFlightTool = {
      id: started.id,
      name: started.name,
      input: started.input,
      inputJson: createJsonRecordAccumulator(),
      title: toolTitle(started.name, started.input),
    };
    if (started.index >= 0) session.toolsByIndex.set(started.index, tool);
    session.toolsById.set(started.id, tool);
    session.onEvent?.({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
        ? { agentModel: stringField(tool.input, "model") }
        : {}),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
    });
    return;
  }

  const jsonDelta = inputJsonDeltaFromEvent(rec);
  if (!jsonDelta) return;
  const tool = session.toolsByIndex.get(jsonDelta.index);
  if (!tool) return;
  const parsed = tool.inputJson.append(jsonDelta.partial);
  if (!parsed) return;
  tool.input = parsed;
  tool.title = toolTitle(tool.name, parsed);
  session.onEvent?.({
    type: "tool.updated",
    callId: tool.id,
    title: tool.title,
    kind: toolKindFromName(tool.name),
    ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
      ? { agentModel: stringField(tool.input, "model") }
      : {}),
    status: "pending",
    detail: summarizeToolRequest(tool.name, parsed),
    preview: previewFromTool(tool.name, parsed),
  });
}

function acceptOutput(session: LiveText, output: string, reasoningChars: number): boolean {
  if (!utilityOutputExceeded(output, reasoningChars, session.outputLimit)) return true;
  session.collecting = false;
  session.turnFailed?.(
    new Error(
      "The utility response exceeded its local text allowance; provider usage is uncertain.",
    ),
  );
  return false;
}

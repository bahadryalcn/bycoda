import { voiceToolErrorDetails, voiceToolResult } from "../../../../host/voice/voice-tool-error";
import {
  captureVoiceToolHost,
  featureHost,
  hostFeatureRequest,
  resolveSessionProjectId,
} from "../../connections/model/hostFeatureClient";
import { remoteRequest, remoteSessionFor } from "../../connections/model/connections";
import {
  AssistantVoiceDisclosureSchema,
  type AssistantVoiceDisclosureSource,
} from "../../../shared/model/assistantVoiceContext";
import {
  voiceDesktopInputAction,
  voiceSocialAccountless,
  voiceThreadToolAllowed,
} from "../../../shared/model/voiceToolScope";
import { VOICE_ADDRESS_REVIEW_ACTION } from "../../../shared/model/outboundAddresses";
import {
  isVoiceServiceAction,
  isVoiceToolFamily,
  readVoiceToolCatalog,
  VOICE_TOOL_ACTION,
  selectVoiceTools,
  type VoiceToolFamily,
  type VoiceToolSelection,
} from "./voiceToolCatalog";

/** The app captures this context; model arguments never choose the source authority. */
export type VoiceToolTarget = {
  cwd: string;
  sessionId?: string;
  threadId?: string;
  environmentId?: string;
  causalContext?: {
    id: string;
    environmentId?: string;
    receive: (
      context: unknown,
      disclosure: unknown,
      requestId: string,
      expectedSource?: AssistantVoiceDisclosureSource,
    ) => void;
  };
};
export type VoiceToolCall = {
  /** Local-only. The model cannot supply a signal or invoke the cancellation endpoint. */
  desktopSignal?: AbortSignal;
  family: VoiceToolFamily;
  action: string;
  accountId?: string;
  input: Record<string, unknown>;
  /** Reuse for an uncertain invocation. Individual tool schemas may also require an input requestId. */
  requestId?: string;
};

export const VOICE_TOOLS_CAPABILITY = "voice.tools.v1";

const isTrimmedId = (value: string, max: number) =>
  value.length > 0 && value.length <= max && value.trim() === value;

const isObservationAction = (action: string) =>
  ["observations.read", "observations.ack", "observations.resnapshot"].includes(action);

function targetEnvironmentId(target: VoiceToolTarget): string | undefined {
  return target.causalContext?.environmentId ?? target.environmentId;
}

function source(target: VoiceToolTarget): { sessionId?: string; threadId?: string } {
  if (!target.cwd.trim() && !target.threadId)
    throw new Error("Open a verified assistant conversation before using tools.");
  if (!target.cwd.trim() && target.sessionId !== undefined)
    throw new Error("A coding session requires its exact project target.");
  if (target.sessionId !== undefined && !isTrimmedId(target.sessionId, 300))
    throw new Error("The voice tool session is invalid.");
  const sessionId =
    target.sessionId && target.cwd.startsWith("remote://")
      ? (remoteSessionFor(target.sessionId) ?? target.sessionId)
      : target.sessionId;
  if (target.threadId !== undefined && !isTrimmedId(target.threadId, 200))
    throw new Error("The assistant thread identity is invalid.");
  if (
    target.causalContext &&
    (target.cwd.startsWith("remote://") ||
      !target.threadId ||
      !isTrimmedId(target.causalContext.id, 200))
  )
    throw new Error("The voice tool result could not be verified. Check its original operation.");
  if (target.cwd.startsWith("remote://") && !sessionId)
    throw new Error("Open a session on this Host before using project tools.");
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(!target.cwd.startsWith("remote://") && target.threadId
      ? { threadId: target.threadId }
      : {}),
  };
}

/** Most recently discovered tool ids per exact target; only used to reject ids that never existed
 * or project-only ids called without a projectPath. */
const MAX_DISCOVERED_TARGETS = 20;
const discoveredIds = new Map<string, { ids: string[]; requiresProject: Set<string> }>();

function targetKey(target: VoiceToolTarget): string {
  return JSON.stringify([
    target.cwd,
    target.sessionId,
    target.threadId,
    targetEnvironmentId(target),
  ]);
}

export function forgetDiscoveredVoiceTools() {
  discoveredIds.clear();
}

function rememberCatalog(
  target: VoiceToolTarget,
  catalog: ReturnType<typeof readVoiceToolCatalog>,
) {
  const key = targetKey(target);
  discoveredIds.delete(key);
  discoveredIds.set(key, {
    ids: catalog.map((tool) => `${tool.family}:${tool.action}`),
    requiresProject: new Set(
      catalog
        .filter((tool) => tool.requiresProject === true)
        .map((tool) => `${tool.family}:${tool.action}`),
    ),
  });
  if (discoveredIds.size > MAX_DISCOVERED_TARGETS)
    discoveredIds.delete(discoveredIds.keys().next().value as string);
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Up to three catalog ids closest to the invented one (same-family prefix words rank first). */
function nearestToolIds(ids: readonly string[], wanted: string): string[] {
  const wantedParts = wanted.split(/[.:_]/);
  return ids
    .map((id, index) => ({
      id,
      index,
      score:
        editDistance(id, wanted) -
        5 * id.split(/[.:_]/).filter((part) => wantedParts.includes(part)).length,
    }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .slice(0, 3)
    .map((entry) => entry.id);
}

/** Never caches permission-sensitive catalogs across sessions, projects or reconnects. */
export async function discoverVoiceTools(
  target: VoiceToolTarget,
  selection: VoiceToolSelection = {},
) {
  const threadTarget =
    !target.cwd.startsWith("remote://") && target.sessionId && target.threadId
      ? { ...target, sessionId: undefined }
      : undefined;
  try {
    const context = source(target);
    const response = !target.cwd.trim()
      ? await (
          await captureVoiceToolHost(targetEnvironmentId(target))
        ).request<unknown>("voice.tools.list", context)
      : await hostFeatureRequest<unknown>(
          target.cwd,
          VOICE_TOOLS_CAPABILITY,
          "voice.tools.list",
          context,
        );
    const catalog = readVoiceToolCatalog(response);
    if (threadTarget) {
      const threadTools = catalog.filter(
        (tool) =>
          voiceThreadToolAllowed(tool.family, tool.action) &&
          !(tool.family === "conversation" && voiceDesktopInputAction(tool.action)),
      );
      rememberCatalog(threadTarget, threadTools);
      rememberCatalog(
        target,
        catalog.filter((tool) => !threadTools.includes(tool)),
      );
    } else {
      rememberCatalog(target, catalog);
    }
    return selectVoiceTools(catalog, selection);
  } catch (error) {
    // A failed refresh must not leave an older catalog that could reject a now-valid tool.
    discoveredIds.delete(targetKey(target));
    if (threadTarget) discoveredIds.delete(targetKey(threadTarget));
    throw error;
  }
}

/** No success conversion and no automatic retries: accepted/queued/uncertain remain distinct. */
export async function callVoiceTool(
  target: VoiceToolTarget,
  call: VoiceToolCall,
): Promise<unknown> {
  let dispatched = false;
  try {
    const value = await dispatchVoiceTool(target, call, () => {
      dispatched = true;
    });
    return voiceToolResult(value, call.action);
  } catch (error) {
    const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
    const wire =
      /^(?:Host rejected request: )?(?:\[[A-Z_]+\] )?\[voice:([A-Z_]+):(none|unknown|applied)\]/u.exec(
        text,
      );
    // Older Hosts bracket these six codes only for definitive refusals.
    const legacy =
      /^(?:Host rejected request: )?\[(VOICE_TOOL_UNKNOWN|VOICE_TOOL_INVALID_PARAMS|DESKTOP_RELAY_TIMEOUT|DESKTOP_RELAY_BUSY|EPIC_MISSING|INTENT_REFUSED)\] /u.test(
        text,
      );
    const details = voiceToolErrorDetails(
      wire ? { code: wire[1], delivery: wire[2] === "applied" ? "delivered" : wire[2] } : error,
      wire ? wire[2] === "none" : !dispatched || legacy || call.action === "desktop.windows.list",
      typeof call.action === "string" ? call.action : "",
    );
    const local =
      !dispatched &&
      (text.startsWith("[VOICE_TOOL_UNKNOWN]") ||
        text === "Open a session on this Host before using project tools." ||
        text === "Open a verified assistant conversation before using tools." ||
        text === "A coding session requires its exact project target." ||
        text === "The voice tool session is invalid." ||
        text === "The assistant thread identity is invalid.");
    const prefix = details.effect === "none" ? "[" + details.code + "] " : "";
    const message = local ? text : prefix + details.error;
    throw Object.assign(
      new Error(
        message +
          " (code=" +
          details.code +
          ", effect=" +
          details.effect +
          ", next=" +
          details.next +
          ") " +
          details.fix,
      ),
      details,
    );
  }
}

/**
 * Asks the Host about addresses in a call this client runs itself. Returns the refusal, or undefined
 * when the call may go on.
 */
export async function refusedClientToolAddresses(
  thread: { id: string; environmentId?: string },
  requestId: string,
  review: { tool: string; content: unknown },
) {
  try {
    const bound = await captureVoiceToolHost(thread.environmentId);
    await bound.request("voice.tools.call", {
      threadId: thread.id,
      requestId,
      family: "conversation",
      action: VOICE_ADDRESS_REVIEW_ACTION,
      input: review,
    });
    return undefined;
  } catch (error) {
    // Nothing ran yet, whatever went wrong.
    const { code, error: cause, next, fix } = voiceToolErrorDetails(error, true);
    return {
      status: "refused" as const,
      accepted: false as const,
      code,
      error: `An address in this request was not approved. ${cause}`,
      next,
      fix,
    };
  }
}

const isInterruptible = (action: string) =>
  action.startsWith("desktop.") || isVoiceServiceAction(action);

async function dispatchVoiceTool(
  target: VoiceToolTarget,
  call: VoiceToolCall,
  dispatch: () => void,
) {
  const context = source(target);
  if (
    !isVoiceToolFamily(call.family) ||
    !VOICE_TOOL_ACTION.test(call.action) ||
    call.action.length > 200 ||
    !call.input ||
    typeof call.input !== "object" ||
    Array.isArray(call.input) ||
    (call.requestId !== undefined && !isTrimmedId(call.requestId, 300)) ||
    (target.causalContext && !call.requestId) ||
    (call.accountId !== undefined &&
      (!(
        call.family === "social" ||
        (call.family === "conversation" && isObservationAction(call.action))
      ) ||
        !!target.cwd.trim() ||
        !isTrimmedId(call.accountId, 200))) ||
    (!target.cwd.trim() &&
      call.family === "social" &&
      !voiceSocialAccountless(call.action) &&
      !call.accountId)
  )
    throw new Error("The voice tool request is invalid.");
  const known = discoveredIds.get(targetKey(target));
  const fullId = `${call.family}:${call.action}`;
  if (known && !known.ids.includes(fullId))
    // Nothing is sent: an invented family/action pair never reaches the Host.
    throw new Error(
      `[VOICE_TOOL_UNKNOWN] Unknown voice tool ${fullId}. Nearest catalog ids: ${nearestToolIds(known.ids, fullId).join(", ")}. Call app_tools_list again to refresh.`,
    );
  if (!target.cwd.trim() && known?.requiresProject.has(fullId))
    throw new Error(
      `Voice tool ${fullId} requires an explicit visible projectPath. Discover projects with workspace.projects.list and retry with projectPath.`,
    );
  const nativeLibrary =
    call.family === "conversation" &&
    isObservationAction(call.action) &&
    (call.input.nativeLibrary === true || call.input.source === "native-session");
  const params = {
    ...context,
    family: call.family,
    action: call.action,
    ...(call.accountId ? { accountId: call.accountId } : {}),
    input: call.input,
    ...(call.requestId === undefined ? {} : { requestId: call.requestId }),
    ...(target.causalContext ? { causalContextId: target.causalContext.id } : {}),
  };
  // Capture the exact transport subject once; a later cache refresh must not
  // route this operation to a replacement Host/project while proof is pending.
  let expectedSource: AssistantVoiceDisclosureSource | undefined;
  const interrupt =
    call.family === "conversation" && isInterruptible(call.action) && call.requestId
      ? call.desktopSignal
      : undefined;
  async function invoke(
    send: (
      method: "voice.tools.call" | "voice.tools.cancelDesktop",
      input: Record<string, unknown>,
    ) => Promise<unknown>,
  ) {
    if (!interrupt) {
      dispatch();
      return send("voice.tools.call", params);
    }
    interrupt.throwIfAborted();
    const cancel = () => {
      // Preserve the original receipt even after cancellation. Never replay input
      // or fall back to a machine-wide Stop if an older Host lacks this method.
      void send("voice.tools.cancelDesktop", {
        ...context,
        action: call.action,
        requestId: call.requestId,
      }).catch(() =>
        console.warn(
          "[voice.desktop] Could not confirm cancellation. Check the operation outcome.",
        ),
      );
    };
    interrupt.addEventListener("abort", cancel, { once: true });
    try {
      dispatch();
      return await send("voice.tools.call", params);
    } finally {
      interrupt.removeEventListener("abort", cancel);
    }
  }
  const result = !target.cwd.trim()
    ? await (async () => {
        const bound = await captureVoiceToolHost(targetEnvironmentId(target));
        expectedSource = {
          environmentId: bound.machine.environmentId,
          threadId: context.threadId!,
          ...(call.accountId ? { accountId: call.accountId } : {}),
          ...(nativeLibrary ? { nativeLibrary: true } : {}),
          family: call.family,
          action: call.action,
        };
        return invoke((method, payload) => bound.request<unknown>(method, payload));
      })()
    : target.causalContext || interrupt
      ? await (async () => {
          const bound = await featureHost(target.cwd, VOICE_TOOLS_CAPABILITY);
          const projectId = target.causalContext
            ? bound.projectId
            : await resolveSessionProjectId(
                target.cwd,
                bound.machine,
                bound.projectId,
                context.sessionId,
              );
          expectedSource = {
            environmentId: bound.machine.environmentId,
            projectId: bound.projectId,
            threadId: context.threadId!,
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
            ...(nativeLibrary ? { nativeLibrary: true } : {}),
            family: call.family,
            action: call.action,
          };
          return invoke((method, payload) =>
            interrupt
              ? remoteRequest<unknown>(
                  bound.machine.id,
                  method,
                  { ...payload, projectId },
                  false,
                  false,
                  bound.machine.environmentId,
                )
              : remoteRequest<unknown>(bound.machine.id, method, { ...payload, projectId }),
          );
        })()
      : await invoke((method, payload) =>
          hostFeatureRequest<unknown>(target.cwd, VOICE_TOOLS_CAPABILITY, method, payload),
        );
  if (!target.causalContext) return result;
  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    Object.keys(result).some(
      (key) => !["value", "voiceContext", "voiceDisclosure"].includes(key),
    ) ||
    !Object.prototype.hasOwnProperty.call(result, "value")
  )
    throw new Error("The voice tool result could not be verified. Check its original operation.");
  const envelope = result as { value: unknown; voiceContext?: unknown; voiceDisclosure?: unknown };
  const disclosure = AssistantVoiceDisclosureSchema.parse(envelope.voiceDisclosure);
  if (disclosure.source) {
    if (
      !expectedSource ||
      Object.keys(expectedSource).some(
        (key) =>
          disclosure.source?.[key as keyof AssistantVoiceDisclosureSource] !==
          expectedSource?.[key as keyof AssistantVoiceDisclosureSource],
      ) ||
      disclosure.source.sessionId !== expectedSource.sessionId ||
      disclosure.source.projectId !== expectedSource.projectId ||
      disclosure.source.accountId !== expectedSource.accountId ||
      disclosure.source.nativeLibrary !== expectedSource.nativeLibrary
    )
      throw new Error("The voice tool result could not be verified. Check its original operation.");
  } else if (!disclosure.verified) {
    // Older Hosts cannot authenticate previously unsupported tool output. Never
    // replay a possibly applied operation to obtain a different receipt.
    throw new Error("The voice tool result could not be verified. Check its original operation.");
  }
  target.causalContext.receive(
    envelope.voiceContext,
    envelope.voiceDisclosure,
    call.requestId ?? "",
    expectedSource,
  );
  return envelope.value;
}

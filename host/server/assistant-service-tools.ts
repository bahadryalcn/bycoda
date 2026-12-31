import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  assertAssistantPathAllowed,
  resolveAssistantFolder,
} from "../assistant/folders/assistant-folders";
import type {
  RoomManagementAdmission,
  RoomManagementCall,
} from "../assistant/management/assistant-management-turn";
import {
  ASSISTANT_SERVICE_LIMIT_MS,
  assistantCriticalExclusions,
} from "../assistant/management/assistant-permissions";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { WebSearchResponse } from "../../src/shared/model/host-contracts/web-research";
import { escapeReview } from "../personal/errors";
import { personalToolCatalog } from "../personal/tools";
import { VoiceToolError } from "../voice/voice-tool-error";
import { isVoiceWindowAction } from "../voice/voice-window-tools";
import { captureRoomProject } from "../assistant/management/assistant-management-dispatch";
import { pathKey } from "../../src/shared/lib/paths";
import { isSmartHomeConversationTool } from "../smart-home/smart-home-tools";
import { normalizeWebReadUrl } from "../web-research/web-read";
import { isWebResearchConversationTool } from "../web-research/web-research-tools";
import { existingPath } from "../workspaces/workspace";
import { unknownAddresses } from "./assistant-address-review";
import { askOwner } from "./assistant-approval";
import { homeReviewFields } from "./assistant-home-review";
import type { ServerBindings } from "./bindings";
import { diagnosisPorts } from "./voice-diagnosis";

type Services = Pick<
  ServerBindings,
  "assistant" | "connections" | "conversationDesktop" | "desktopControl" | "desktopHelper"
>;

/** Time kept after the owner's answer, so an approved change is never cut off by the limit. */
const EFFECT_RESERVE_MS = 30_000;

/** Real line breaks for reading. A character that could disguise the text becomes its visible escape. */
function readable(value: unknown): unknown {
  if (typeof value === "string") return escapeReview(value.replace(/\r\n?/g, "\n"));
  if (Array.isArray(value)) return value.map(readable);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readable(item)]));
  return value;
}

/** The dialog shows each top-level field on its own, so a JSON review becomes its fields. */
function reviewFields(review: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(review);
    if (value && typeof value === "object" && !Array.isArray(value))
      return readable(value) as Record<string, unknown>;
  } catch {
    // Plain text stays one field.
  }
  return { review: readable(review) };
}

/** Runs something in the voice window the owner talks to, with that window's own checks. */
async function callVoiceWindow(
  { connections, assistant }: Services,
  { action, threadId, input }: RoomManagementCall,
  admission: RoomManagementAdmission,
  signal: AbortSignal,
) {
  if (admission.unattended)
    throw new VoiceToolError("VOICE_WINDOW_CLOSED", "Nobody is in a voice call now.", true);
  const { windows } = connections;
  const device = admission.deviceHash;
  if (action === "voice.window.tools")
    return windows.tools(threadId, device, input.names as string[] | undefined);
  const { value, projectPaths } = await windows.call(
    threadId,
    device,
    String(input.name),
    input.input as Record<string, unknown>,
    {
      readOnly: action === "voice.window.read",
      signal,
      images: admission.seesImages === true,
    },
  );
  if (!projectPaths.length) return value;
  // The answer may only go on to a model while every project it tells about stays visible.
  const { projects = [] } = await assistant.request({ op: "projects.list" }, "owner");
  const known = new Map(projects.map((project) => [pathKey(project.path), project]));
  const named = new Set(projectPaths.map(pathKey));
  if ([...named].some((key) => !known.has(key)))
    return {
      status: "completed",
      note: "The owner's window shows it. Its content belongs to a project this computer cannot verify, so it is not repeated here.",
    };
  for (const key of named) {
    const project = known.get(key)!;
    captureRoomProject(project.id, project.path);
  }
  return value;
}

export async function callAssistantService(
  services: Services,
  call: RoomManagementCall,
  admission: RoomManagementAdmission,
  current: () => Promise<boolean>,
  cwd?: string,
) {
  const { connections, conversationDesktop, assistant } = services;
  const { action, threadId, input, projectId } = call;
  const started = monotonicNow();
  const limit = AbortSignal.timeout(ASSISTANT_SERVICE_LIMIT_MS);
  const signal = AbortSignal.any([
    connections.signal,
    limit,
    ...(admission.signal ? [admission.signal] : []),
  ]);
  const authorized = async () => !signal.aborted && (await current()) && !signal.aborted;
  if (!(await authorized()) || !!projectId !== !!cwd)
    throw new Error("Assistant authority unavailable.");
  const context = { authorized, signal };
  if (isVoiceWindowAction(action)) return callVoiceWindow(services, call, admission, signal);
  /** Asks with readable `fields`; `reviewed` is the exact operation they stand for. */
  const approve = (fields: Record<string, unknown>, reviewed: unknown = fields) =>
    askOwner(
      conversationDesktop,
      projectId && cwd
        ? {
            principal: { kind: "assistant-thread", threadId, projectId, provider: "assistant" },
            cwd,
          }
        : { threadId, environmentId: admission.environmentId },
      { action, requestId: call.requestId, fields, reviewed },
      {
        authorized,
        signal,
        timeoutMs: Math.floor(
          ASSISTANT_SERVICE_LIMIT_MS - EFFECT_RESERVE_MS - elapsedSince(started),
        ),
        expired: () => limit.aborted,
      },
    );
  if (isWebResearchConversationTool(action)) {
    if (action === "web.read") {
      // A refused address has no normal form; the read itself then names the reason.
      const url = typeof input.url === "string" ? normalizeWebReadUrl(input.url) : undefined;
      // An address the assistant composed could carry mail, calendar or home data out in its text.
      // No conversation can prove it read none, so the source of the address decides every time.
      const unknown = url
        ? await unknownAddresses(
            services,
            { action, input: { url }, threadId },
            admission.unattended,
          )
        : [];
      if (unknown.length && !(await approve({ url })))
        throw new VoiceToolError("INTENT_REFUSED", "The owner declined this address.", true);
    }
    const value = await connections.research.call(action, input, context);
    if (action === "web.search") connections.webSources.add(threadId, value as WebSearchResponse);
    return value;
  }
  if (isSmartHomeConversationTool(action)) {
    const permissionMode = async () =>
      !admission.unattended && (await assistant.profile()).permissionLevel === "everything"
        ? ("full" as const)
        : ("ask" as const);
    return connections.devices.call(action, input, {
      ...context,
      principalId: threadId,
      permissionMode,
      approve: async (summary) => ({
        approved: await approve(homeReviewFields(summary), summary),
        operationHash: summary.operationHash,
      }),
    });
  }
  if (Object.hasOwn(personalToolCatalog, action)) {
    let automatic = false;
    const canSkip = async () => {
      if (admission.unattended) return false;
      const profile = await assistant.profile();
      return (
        profile.permissionLevel === "everything" &&
        !(
          action.startsWith("mail.") &&
          assistantCriticalExclusions(profile).includes("sendMessages")
        )
      );
    };
    return connections.personal.call(action, input, {
      signal,
      authorized: async () => (await authorized()) && (!automatic || (await canSkip())),
      approve: async (summary: string, policy?: { exact: boolean }) => {
        if (policy?.exact === false && (await canSkip()) && (await authorized())) {
          automatic = true;
          return true;
        }
        return !!summary && approve(reviewFields(summary), summary);
      },
      readAttachment: async (path, limit, abort) => {
        const split = path.indexOf("/");
        if (split < 1 || !(await authorized()))
          throw new Error("Use folderId/relative-path from files.roots.");
        const rootId = path.slice(0, split);
        const resolve = async () => {
          abort.throwIfAborted();
          const root = await resolveAssistantFolder(await assistant.voiceHealthInputs(), rootId);
          const file = await existingPath(root, path.slice(split + 1));
          await assertAssistantPathAllowed(file);
          return file;
        };
        const file = await resolve();
        const before = await stat(file);
        if (!before.isFile() || before.size > limit || before.nlink !== 1)
          throw new Error("Attachment unavailable.");
        const handle = await open(file, "r");
        try {
          const verify = async () => {
            const now = await handle.stat();
            if (
              now.dev !== before.dev ||
              now.ino !== before.ino ||
              now.size !== before.size ||
              now.mtimeMs !== before.mtimeMs ||
              (await resolve()) !== file ||
              !(await authorized())
            )
              throw new Error("Attachment changed.");
          };
          await verify();
          const bytes = Buffer.alloc(before.size);
          for (let offset = 0; offset < bytes.length;) {
            abort.throwIfAborted();
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
            if (!bytesRead) throw new Error("Incomplete attachment.");
            offset += bytesRead;
          }
          await verify();
          return { filename: basename(file), bytes };
        } finally {
          await handle.close();
        }
      },
    });
  }
  return connections
    .diagnosis(threadId)
    .call(
      action,
      input,
      diagnosisPorts(services, threadId, admission.estimatedWakeTokens),
      context,
    );
}

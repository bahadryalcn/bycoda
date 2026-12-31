import { basename, resolve } from "node:path";
import { stat } from "node:fs/promises";
import type { HostStore } from "../store";
import type { HostLimits } from "../limits";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import { listShellProfiles } from "../execution/shellProfiles";
import {
  attachmentPath,
  readAttachmentChunk,
  MAX_REMOTE_ATTACHMENT_BYTES,
} from "../attachments/attachments";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import { MAX_STEP_IMAGE_CHARS, sniffImageMime } from "../../src/shared/lib/imageMime";
import { VoiceToolInputError } from "../voice/voice-tool-error";

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const attachmentSession = {
  type: "string",
  minLength: 1,
  maxLength: 200,
  description:
    "The conversation that holds the attachments, from sessions.list. Required in the Room; a coding session only reads its own.",
};
export const RUNTIME_READ_CONVERSATION_TOOLS = {
  "host.limits.status": object({}),
  "shell.profiles": object({}),
  "models.pool.list": object({}),
  "attachments.list": object({
    sessionId: attachmentSession,
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  }),
  "attachments.read": object(
    {
      id: { type: "string", minLength: 1, maxLength: 300 },
      sessionId: attachmentSession,
      offset: { type: "integer", minimum: 0 },
      maxBytes: { type: "integer", minimum: 3, maximum: 49152 },
    },
    ["id"],
  ),
} as const;
export type RuntimeReadConversationTool = keyof typeof RUNTIME_READ_CONVERSATION_TOOLS;
export const RUNTIME_READ_ACTIONS = Object.keys(
  RUNTIME_READ_CONVERSATION_TOOLS,
) as RuntimeReadConversationTool[];
export const isRuntimeReadConversationTool = (
  action: string,
): action is RuntimeReadConversationTool => Object.hasOwn(RUNTIME_READ_CONVERSATION_TOOLS, action);
/** Reads about this Host itself; a thread needs no project for them. */
export const isHostWideRuntimeRead = (action: string) =>
  action === "host.limits.status" || action === "shell.profiles";
/** Attachments of one conversation. The Room names a session of the call's project. */
export const isAttachmentRead = (
  action: string,
): action is "attachments.list" | "attachments.read" =>
  action === "attachments.list" || action === "attachments.read";
export function describeRuntimeReadConversationTool(action: string): string | undefined {
  if (action === "host.limits.status")
    return "Read allowlisted host scheduler concurrency and today's aggregate agent-minute limits/usage. Machine-wide aggregate, not provider billing, quota or another project's task/session details. Does not change limits.";
  if (action === "models.pool.list")
    return "List the owner's assistant model pool: rows with id, harness, model, effort setting, account and roles. Pass a row id as execution.poolRowId when creating tasks, epics or automations; models outside the pool are rejected. Voice and Room only; read-only.";
  if (action === "shell.profiles")
    return "Discover the host's installed command-shell profiles and default/chosen IDs. Returns shell metadata, not environment variables or profile contents; does not select a shell or execute a command.";
  if (action === "attachments.list")
    return "List attachments already accepted into this session's transcript (including managed generated images) with pagination. The Room names the session with sessionId. Returns metadata (id, name, mimeType, size, readable) without paths or inline payloads; read-only.";
  if (action === "attachments.read")
    return "Read an accepted transcript attachment by id: its name, mimeType and exact base64 bytes in bounded chunks (default 12 KiB, max 48 KiB) using offset and maxBytes; continue with nextOffset. The Room names the session with sessionId and sees a PNG or JPEG as a picture. Read-only; no arbitrary paths.";
  return undefined;
}

type AttachmentListItem = {
  id: string;
  name: string;
  mimeType: string;
  kind: string;
  size: number;
  generated: boolean;
  readable: boolean;
};
/** Everything the readability probe needs, captured while the transcript is scanned (no I/O). */
type AttachmentProbe = {
  path: string | undefined;
  size: number;
  generated: boolean;
  sourcePath: string | undefined;
};
type PendingAttachment = { entry: AttachmentListItem; probe: AttachmentProbe };
const LIST_PROBE_CONCURRENCY = 8;

async function isReadableAttachment(probe: AttachmentProbe): Promise<boolean> {
  const path = probe.path;
  if (path === undefined) return false;
  try {
    const info = await stat(path);
    return (
      info.isFile() &&
      info.size === probe.size &&
      Number.isSafeInteger(probe.size) &&
      probe.size >= 0 &&
      probe.size <= MAX_REMOTE_ATTACHMENT_BYTES &&
      (!probe.generated || (!!probe.sourcePath && resolve(probe.sourcePath) === resolve(path)))
    );
  } catch {
    return false;
  }
}

async function forEachBounded<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const iterator = items.entries();
  const worker = async () => {
    for (const [, item] of iterator) await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const PROTECTED_IDENTITY_FIELDS = new Set([
  "projectId",
  "sessionId",
  "session",
  "environmentId",
  "hostId",
  "machineId",
  "principal",
  "caller",
  "token",
  "authorization",
  "endpoint",
  "cwd",
  "worktreeCwd",
]);
function formatUnexpectedRuntimeReadFields(unexpected: string[], allowed: string[]): string {
  const safeNames = unexpected.filter((key) => SAFE_FIELD_NAME.test(key));
  const named = safeNames.length
    ? ` Unexpected: ${safeNames.slice(0, 5).join(", ")}${safeNames.length > 5 ? ", ..." : ""}.`
    : "";
  const identityNote = unexpected.some((key) => PROTECTED_IDENTITY_FIELDS.has(key))
    ? " Identity is assigned by the host."
    : "";
  const allowedHint = allowed.length
    ? ` Allowed fields: ${allowed.join(", ")}.`
    : " This action takes no fields.";
  return `Unknown or protected runtime read field.${named}${identityNote}${allowedHint}`;
}

export class ConversationRuntimeReadTools {
  constructor(
    private readonly store: HostStore,
    private readonly limits: Pick<HostLimits, "state">,
    private readonly shells: typeof listShellProfiles = listShellProfiles,
    private readonly read: typeof readAttachmentChunk = readAttachmentChunk,
    private readonly session: HostStore["session"] = async (id) => await store.session(id),
  ) {}

  /** Host-wide reads for callers whose own authority check is the whole scope. */
  async hostRead(
    action: string,
    input: Record<string, unknown>,
    authorized: () => boolean | Promise<boolean>,
  ): Promise<unknown> {
    const check = async () => {
      if (!(await authorized())) throw new Error("Session authority revoked.");
    };
    await check();
    if (!isHostWideRuntimeRead(action)) throw new Error("Unsupported runtime read tool.");
    const unexpected = Object.keys(input);
    if (unexpected.length) throw new Error(formatUnexpectedRuntimeReadFields(unexpected, []));
    const result = action === "shell.profiles" ? this.shellProfiles() : await this.hostLimits();
    await check();
    return result;
  }

  private async hostLimits() {
    const state = await this.limits.state();
    return {
      scope: "host-scheduler",
      maxRunningTasks: state.maxRunningTasks,
      dailyAgentMinutes: state.dailyAgentMinutes,
      usedMinutes: state.usedMinutes,
      limitReached: state.limitReached,
    };
  }

  private shellProfiles() {
    const profiles = this.shells();
    const installed = new Set(profiles.profiles.map((profile) => profile.id));
    return {
      profiles: profiles.profiles.map((profile) => ({
        id: profile.id,
        name: scrubRuntimeLogText(profile.name, 200),
        kind: profile.kind,
      })),
      defaultId: installed.has(profiles.defaultId ?? "") ? profiles.defaultId : null,
      chosenId: installed.has(profiles.chosenId ?? "") ? profiles.chosenId : null,
    };
  }

  async call(
    action: RuntimeReadConversationTool,
    input: Record<string, unknown>,
    principal: RuntimeLogSubjectPrincipal,
    authorized: () => boolean | Promise<boolean>,
    /** Whether the Room's model is shown a picture; its bytes never go there as text. */
    seesImages = false,
  ): Promise<unknown> {
    const check = async () => {
      if (!(await authorized())) throw new Error("Session authority revoked.");
    };
    await check();
    if (!isRuntimeReadConversationTool(action)) throw new Error("Unsupported runtime read tool.");
    const allowed = Object.keys(RUNTIME_READ_CONVERSATION_TOOLS[action].properties);
    const unexpected = Object.keys(input).filter(
      (key) => !Object.hasOwn(RUNTIME_READ_CONVERSATION_TOOLS[action].properties, key),
    );
    if (unexpected.length) throw new Error(formatUnexpectedRuntimeReadFields(unexpected, allowed));
    if (action === "models.pool.list")
      throw new Error("The model pool is read through the voice assistant or Room.");
    await this.store.project(principal.projectId);
    if (action === "host.limits.status") return await this.hostLimits();
    if (action === "shell.profiles") return this.shellProfiles();
    const named = typeof input.sessionId === "string" ? input.sessionId : undefined;
    if (principal.kind === "session" && named !== undefined && named !== principal.sessionId)
      throw new Error(formatUnexpectedRuntimeReadFields(["sessionId"], allowed));
    const sessionId = principal.kind === "session" ? principal.sessionId : named;
    if (!sessionId)
      throw new VoiceToolInputError("Name the conversation: add its sessionId from sessions.list.");
    const session = await this.session(sessionId);
    if (session.projectId !== principal.projectId)
      throw new Error("Session belongs to another project.");
    const { entries, unsupportedCount } = this.attachments(session);
    if (action === "attachments.read") {
      // The existing chunk reader proves transcript membership and resolves only
      // managed IDs; no caller-supplied filesystem path ever reaches it.
      const read = async (offset: number) => {
        const chunk = await this.read(
          this.store,
          { sessionId, id: input.id, offset },
          this.session,
        );
        await check();
        return chunk;
      };
      const entry = entries.get(String(input.id))?.entry;
      if (principal.kind !== "session" && !entry) throw new Error("Session attachment not found");
      const about = { id: input.id, ...(entry && { name: entry.name, mimeType: entry.mimeType }) };
      if (principal.kind !== "session" && entry?.mimeType.startsWith("image/"))
        return { ...about, ...(await this.picture(entry.size, seesImages, read)) };
      const offset = Number(input.offset ?? 0);
      const chunk = await read(offset);
      const cap = 3 * Math.floor(Number(input.maxBytes ?? 12288) / 3);
      const bytes = Buffer.from(chunk.data, "base64").subarray(0, cap);
      const next = offset + bytes.length;
      return {
        ...about,
        encoding: "base64",
        data: bytes.toString("base64"),
        offset,
        size: chunk.size,
        nextOffset: next < chunk.size ? next : null,
      };
    }
    const pending = [...entries.values()],
      offset = Number(input.offset ?? 0),
      limit = Number(input.limit ?? 30),
      page = pending.slice(offset, offset + limit);
    // Only the returned page touches the disk, so a long transcript never blocks the Host loop.
    await forEachBounded(page, LIST_PROBE_CONCURRENCY, async ({ entry, probe }) => {
      entry.readable = await isReadableAttachment(probe);
    });
    await check();
    return {
      items: page.map(({ entry }) => entry),
      total: pending.length,
      unsupportedCount,
      nextOffset: offset + limit < pending.length ? offset + limit : null,
    };
  }

  /** A picture whole or not at all: `splitToolResult` attaches these bytes to the model's step. */
  private async picture(
    size: number,
    seesImages: boolean,
    read: (offset: number) => Promise<{ data: string; offset: number; size: number }>,
  ) {
    const refused = (reason: string) => ({ size, image: "not available", reason });
    if (!seesImages) return refused("The model of this request cannot see pictures.");
    if (Math.ceil(size / 3) * 4 > MAX_STEP_IMAGE_CHARS)
      return refused("The picture is larger than a preview may be.");
    const parts: Buffer[] = [];
    for (let offset = 0; offset < size;) {
      const chunk = await read(offset);
      if (chunk.size !== size || chunk.offset <= offset)
        throw new Error("The attachment changed while reading.");
      parts.push(Buffer.from(chunk.data, "base64"));
      offset = chunk.offset;
    }
    const bytes = Buffer.concat(parts);
    const mimeType = sniffImageMime(bytes);
    return mimeType === "image/png" || mimeType === "image/jpeg"
      ? { size, mimeType, data: bytes.toString("base64") }
      : refused("Only PNG and JPEG pictures can be shown.");
  }

  private attachments(session: Awaited<ReturnType<HostStore["session"]>>) {
    const entries = new Map<string, PendingAttachment>();
    let unsupportedCount = 0;
    for (const block of session.session.blocks) {
      const candidates = [
        ...(block.attachments ?? []).map((file) => ({
          ...file,
          generated: false,
          sourceId: file.id,
        })),
        ...(block.image
          ? [
              {
                ...block.image,
                id: basename(block.image.path),
                kind: "image",
                generated: true,
                sourceId: block.id,
              },
            ]
          : []),
      ];
      for (const file of candidates) {
        if (!/^[A-Za-z0-9_-]{1,300}$/.test(file.sourceId)) {
          unsupportedCount++;
          continue;
        }
        let path: string | undefined;
        try {
          path = attachmentPath(this.store, file.id);
        } catch {
          /* inline/local-only attachments have no managed UUID */
        }
        entries.set(file.sourceId, {
          entry: {
            id: file.sourceId,
            name: scrubRuntimeLogText(file.name.split(/[\\/]/).at(-1) ?? "Attachment", 255),
            mimeType: scrubRuntimeLogText(file.mimeType, 128),
            kind: file.kind,
            size: file.size,
            generated: file.generated,
            readable: false,
          },
          probe: {
            path,
            size: file.size,
            generated: file.generated,
            sourcePath: file.path,
          },
        });
      }
    }
    return { entries, unsupportedCount };
  }
}

import { localHostRequest } from "../public/localHost";
import {
  allComposerAttachmentIds,
  getComposerAttachments,
  UNSENT_ROW_PREFIX,
} from "../../sessions/public/draftCache";
import { attachmentOwnershipSourceNames, type AttachmentOwnership } from "./attachmentOwnership";
import { durableRemoteAttachmentIds } from "./remoteOutbox";
import { liveRemoteQueueAttachmentIds } from "./useRemoteQueue";
import { unsentAttachmentIds } from "./unsentMessageStore";

const MAX_ATTACHMENT_ID_LENGTH = 128;
const MAX_QUEUES = 100;

/**
 * What still references an uploaded file, rebuilt from this computer's Host (saved composer drafts
 * and queues) plus what this window holds that the Host may not have yet (a draft edit waiting for
 * its write, a queue held in memory). Absence is only ever concluded from a complete, well-formed
 * answer: any failed or malformed read rejects, and every claim is then kept.
 */
export async function desktopAttachmentInventory(
  scope: AttachmentOwnership,
  machineId: string,
  environmentId: string,
  shellId: string,
  project: string,
  fallbackQueueId?: string,
  chatId = shellId,
): Promise<Record<string, string[]>> {
  const queues = new Set(
    (await attachmentOwnershipSourceNames(machineId, environmentId, scope.ownerId))
      .filter((source) => source.startsWith("queue:"))
      .map((source) => source.slice(6)),
  );
  if (fallbackQueueId) queues.add(fallbackQueueId);
  if (queues.size > MAX_QUEUES) throw new Error("Too many saved queues to inventory");
  // Finish all storage reads before sampling live IDs. A file can be acquired during an outbox read.
  const [saved, drafts, pending] = await Promise.all([
    queues.size ? savedQueues([...queues]) : Promise.resolve<Record<string, string[]>>({}),
    savedDrafts(shellId),
    durableRemoteAttachmentIds(environmentId, project, shellId),
  ]);
  // Unsent messages are kept under the chat, and under the tab until the chat exists. Each has its
  // own row, which ends with that id.
  const unsent = [...new Set([shellId, chatId])];
  const sources: Record<string, string[]> = {
    draft: [
      ...new Set([
        ...(drafts.get(shellId) ?? []),
        ...getComposerAttachments(shellId).map((file) => file.id),
        ...[...drafts].flatMap(([row, ids]) =>
          row.startsWith(UNSENT_ROW_PREFIX) && unsent.some((id) => row.endsWith(`:${id}`))
            ? ids
            : [],
        ),
        ...unsentAttachmentIds(unsent),
      ]),
    ],
    pending,
  };
  for (const id of queues)
    sources[`queue:${id}`] = [
      ...new Set([...(saved[id] ?? []), ...liveRemoteQueueAttachmentIds(id)]),
    ];
  return sources;
}

/** Every saved draft, queue and in-memory reference on this computer, for orphan recovery. */
export async function globalDesktopAttachmentInventory(
  _sessionId: string,
  environmentId: string,
): Promise<Record<string, string[]>> {
  const [saved, drafts, pending] = await Promise.all([
    savedQueues(),
    savedDrafts(),
    durableRemoteAttachmentIds(environmentId),
  ]);
  return {
    draft: [...new Set([...[...drafts.values()].flat(), ...allComposerAttachmentIds()])],
    queues: [...new Set([...Object.values(saved).flat(), ...liveRemoteQueueAttachmentIds()])],
    pending,
  };
}

function attachmentIds(raw: unknown): string[] {
  if (
    !Array.isArray(raw) ||
    raw.some((id) => typeof id !== "string" || !id || id.length > MAX_ATTACHMENT_ID_LENGTH)
  )
    throw new Error("Invalid saved attachment references");
  return raw as string[];
}

/** The Host's saved queues: the named conversations, or every saved queue. */
async function savedQueues(sessionIds?: string[]): Promise<Record<string, string[]>> {
  const raw = await localHostRequest<{ queues?: unknown }>(
    "queues.attachmentIds",
    sessionIds ? { sessionIds } : {},
  );
  const queues = raw?.queues;
  if (!queues || typeof queues !== "object" || Array.isArray(queues))
    throw new Error("Invalid saved attachment inventory");
  return Object.fromEntries(
    Object.entries(queues as Record<string, unknown>).map(([id, ids]) => [id, attachmentIds(ids)]),
  );
}

/** The attachment ids of one tab and unsent rows, or every draft for orphan recovery. */
async function savedDrafts(sessionId?: string): Promise<Map<string, string[]>> {
  const raw = await localHostRequest<{ drafts?: unknown }>("composerDrafts.list", {
    scope: "attachments",
    sessionId,
  });
  if (!raw || !Array.isArray(raw.drafts)) throw new Error("Invalid saved attachment inventory");
  const drafts = new Map<string, string[]>();
  for (const row of raw.drafts as { sessionId?: unknown; draft?: unknown }[]) {
    const draft = row?.draft as { attachments?: unknown } | undefined;
    if (
      typeof row?.sessionId !== "string" ||
      !draft ||
      typeof draft !== "object" ||
      (draft.attachments !== undefined && !Array.isArray(draft.attachments))
    )
      throw new Error("Invalid saved attachment inventory");
    drafts.set(
      row.sessionId,
      attachmentIds(((draft.attachments ?? []) as { id?: unknown }[]).map((file) => file?.id)),
    );
  }
  return drafts;
}

import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { TimeoutError, withTimeout } from "../../src/shared/lib/withTimeout";
import {
  DesktopRelayAnswerError,
  DesktopRelayPreDeliveryError,
} from "../conversation/conversation-desktop-relay";
import { createLogger } from "../diagnostics/logger";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import { VoiceToolError } from "../voice/voice-tool-error";

const log = createLogger("host.session-folder-placement");

/** Where a new conversation ended up. A failed placement never fails the start itself. */
export type FolderPlacement =
  | { placed: true; folderId: string; folder: string }
  | { placed: false; folder: string; reason: string };

export type FolderPlacementPorts = {
  /** Session folders live on the desktop, so every read and change goes through its relay. */
  desktop: {
    call(
      action: string,
      input: Record<string, unknown>,
      cwd: string,
      principal: RuntimeLogSubjectPrincipal & { targetProjectCwd?: string },
      authorized?: () => boolean | Promise<boolean>,
    ): Promise<unknown>;
  };
};

export type FolderPlacementInput = {
  /** The conversation that was just created. Never an existing one. */
  sessionId: string;
  /** Folder name as the owner reads it. An existing folder with this name is reused. */
  folder: string;
  /** Stable for one start, so a retried start does not place twice. */
  requestId: string;
  /** Working folder of the calling conversation. */
  cwd: string;
  principal: RuntimeLogSubjectPrincipal & { kind: "session" };
  /** Set when the new conversation is in another visible project. */
  target?: { projectId: string; cwd: string };
  authorized: () => Promise<boolean>;
};

/** The caller's start waits this long at most, its turn behind other placements included. */
const PLACEMENT_MS = 15_000;
/** Extra time to ask what became of a change the desktop took but did not confirm. */
const RECONCILE_MS = 3_000;
/** Changes tried when the sidebar keeps changing between a read and the change. */
const MAX_CHANGES = 6;
const BUSY_RETRY_MS = 250;
const RECEIPT_LIMIT = 256;

const FolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  sessionIds: z.array(z.string()),
  parentId: z.string().optional(),
  pinned: z.boolean().optional(),
});
type Folder = z.infer<typeof FolderSchema>;
const SnapshotSchema = z.object({ revision: z.string(), folders: z.array(FolderSchema) });
const StatusSchema = z.object({
  state: z.enum(["unknown", "applied", "failed"]),
  message: z.string().optional(),
  snapshot: SnapshotSchema.optional(),
});

/** The desktop may have saved the change, and nothing could tell. */
class UnconfirmedChange extends Error {}

/** Folders as the sidebar draws them: pinned ones first, each followed by its subfolders. */
function inSidebarOrder(folders: Folder[]): Folder[] {
  const ordered = new Set<Folder>();
  const visit = (folder: Folder) => {
    if (ordered.has(folder)) return;
    ordered.add(folder);
    for (const child of folders) if (child.parentId === folder.id) visit(child);
  };
  const roots = folders.filter((folder) => !folder.parentId);
  for (const folder of roots) if (folder.pinned) visit(folder);
  for (const folder of roots) visit(folder);
  return [...ordered];
}

function namedFolder(folders: Folder[], name: string): Folder | undefined {
  const ordered = inSidebarOrder(folders);
  const folded = name.toLowerCase();
  return (
    ordered.find((folder) => folder.name.trim() === name) ??
    ordered.find((folder) => folder.name.trim().toLowerCase() === folded)
  );
}

const isBusy = (error: unknown) =>
  error instanceof VoiceToolError && error.code === "DESKTOP_RELAY_BUSY";

function plainReason(error: unknown): string {
  if (error instanceof UnconfirmedChange)
    return "The desktop did not confirm the change. Check the sidebar before trying again.";
  if (error instanceof TimeoutError) return "The desktop did not answer in time.";
  if (error instanceof DesktopRelayPreDeliveryError) return "The desktop app is not reachable.";
  if (isBusy(error)) return "The desktop is busy.";
  if (error instanceof DesktopRelayAnswerError)
    return truncateGraphemes(error.message.split("\n", 1)[0], 200);
  log.warn("folder placement failed", { error: String(error) });
  return "The desktop could not file the conversation.";
}

/** The end of the last placement queued per project; a parallel one starts after it. */
const turns = new Map<string, Promise<void>>();

/** Placements that ended in a folder, so a retried start does not undo a later move by the owner. */
const receipts = new Map<string, Promise<FolderPlacement>>();

async function place(
  ports: FolderPlacementPorts,
  input: FolderPlacementInput,
  name: string,
): Promise<FolderPlacement> {
  const { sessionId, principal, target } = input;
  const startedAt = monotonicNow();
  const left = () => PLACEMENT_MS - elapsedSince(startedAt);

  const ask = async (
    action: string,
    fields: Record<string, unknown>,
    remaining: () => number = left,
  ): Promise<unknown> => {
    for (;;) {
      const ms = remaining();
      if (ms <= 0) throw new TimeoutError(action, PLACEMENT_MS);
      // A request nobody waits for any more is refused when the desktop comes to claim it.
      let abandoned = false;
      try {
        return await withTimeout(
          ports.desktop.call(
            action,
            {
              ...fields,
              ...(target ? { targetProjectCwd: target.cwd } : {}),
              sessionId: principal.sessionId,
            },
            input.cwd,
            principal,
            async () => !abandoned && (await input.authorized()),
          ),
          ms,
          action,
        );
      } catch (error) {
        // Refused for capacity before it started, so asking again cannot repeat an effect.
        if (!isBusy(error) || remaining() <= BUSY_RETRY_MS) throw error;
        await pause(BUSY_RETRY_MS);
      } finally {
        abandoned = true;
      }
    }
  };
  const read = async () => {
    const snapshot = await ask("organization.read", {}).catch((error: unknown) => {
      // The desktop refuses a read the sidebar changed under; any other refusal repeats at once.
      if (error instanceof DesktopRelayAnswerError) return ask("organization.read", {});
      throw error;
    });
    return SnapshotSchema.parse(snapshot);
  };
  const change = async (expectedRevision: string, folder: Folder | undefined) => {
    const operationId = randomUUID();
    try {
      return StatusSchema.parse(
        await ask("organization.patch", {
          expectedRevision,
          operationId,
          change: folder
            ? { kind: "sessionMove", sessionId, folderId: folder.id }
            : { kind: "folderCreate", name, sessionIds: [sessionId] },
        }),
      );
    } catch (error) {
      if (error instanceof DesktopRelayPreDeliveryError || isBusy(error)) throw error;
      const askedAt = monotonicNow();
      const status = await ask(
        "organization.status",
        { operationId },
        () => RECONCILE_MS - elapsedSince(askedAt),
      )
        .then((value) => StatusSchema.parse(value))
        .catch(() => undefined);
      if (!status || status.state === "unknown") throw new UnconfirmedChange();
      return status;
    }
  };

  const located = (folders: Folder[]): FolderPlacement | undefined => {
    const folder = folders.find((candidate) => candidate.sessionIds.includes(sessionId));
    if (!folder) return undefined;
    return folder.name.trim().toLowerCase() === name.toLowerCase()
      ? { placed: true, folderId: folder.id, folder: folder.name }
      : {
          placed: false,
          folder: name,
          reason: `The conversation is already in the folder "${folder.name}".`,
        };
  };

  const project = target?.projectId ?? principal.projectId;
  const previous = turns.get(project) ?? Promise.resolve();
  let finish!: () => void;
  const own = new Promise<void>((resolve) => (finish = resolve));
  const turn = previous.then(() => own);
  turns.set(project, turn);
  const forgetTurn = () => {
    if (turns.get(project) === turn) turns.delete(project);
  };
  void turn.then(forgetTurn, forgetTurn);
  try {
    await withTimeout(previous, left(), "folder placement turn");
    let refused: { revision: string; message: string } | undefined;
    for (let changes = 0; ; changes++) {
      const { revision, folders } = await read();
      const found = located(folders);
      if (found) return found;
      // Nothing changed since the refusal, so it was not a conflict and would repeat.
      if (refused?.revision === revision)
        return { placed: false, folder: name, reason: refused.message };
      if (changes === MAX_CHANGES)
        return { placed: false, folder: name, reason: "The sidebar kept changing." };
      const status = await change(revision, namedFolder(folders, name));
      if (status.state === "applied")
        return (
          located(status.snapshot?.folders ?? []) ?? {
            placed: false,
            folder: name,
            reason: "The conversation was moved again while it was being placed.",
          }
        );
      // The next read shows whether this was a conflict, or came after the change was saved.
      refused = { revision, message: status.message ?? "The desktop refused the change." };
    }
  } catch (error) {
    return { placed: false, folder: name, reason: plainReason(error) };
  } finally {
    finish();
  }
}

/**
 * Puts a conversation that `sessions.start` just created into a named sidebar folder.
 * Asks no approval: it only files a conversation its caller created, and the owner can move it.
 */
export async function placeSessionInFolder(
  ports: FolderPlacementPorts,
  input: FolderPlacementInput,
): Promise<FolderPlacement> {
  const key = JSON.stringify([
    input.principal.projectId,
    input.principal.sessionId,
    input.requestId,
    input.sessionId,
  ]);
  const known = receipts.get(key);
  if (known) return known;
  const placement = place(ports, input, input.folder.trim());
  receipts.set(key, placement);
  const result = await placement;
  // A failed placement may be tried again with the same start.
  if (!result.placed) receipts.delete(key);
  if (receipts.size > RECEIPT_LIMIT) {
    const oldest = receipts.keys().next().value;
    if (oldest !== undefined) receipts.delete(oldest);
  }
  return result;
}

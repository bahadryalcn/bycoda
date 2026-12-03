import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import {
  RUNTIME_MODES,
  type RuntimeMode,
  type SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import { resumePromptKind } from "../../src/features/sessions/model/userPromptText";
import { additionalDirsFor } from "../../src/integrations/harness/core/additionalDirs";
import { t } from "../../src/shared/i18n/core";
import { HostDomainRefusalError } from "../domains/context";
import type { HostStore } from "../store";
import { workspacePathKey } from "../workspaces/workspace-paths";

/**
 * The most a message another conversation sent without the owner's approval may run with: the
 * access and the extra folders its conversation had then. The message can wait for a long time,
 * and a limited turn can continue after a usage limit or a restart, so each of these is checked
 * again.
 */

type Store = Pick<HostStore, "db">;
type Limit = { access: RuntimeMode; folders: string[] };

const rank = (mode: unknown) => RUNTIME_MODES.indexOf(mode as RuntimeMode);

const limitKey = (sessionId: string, senderId: string, operationId: string) =>
  `operator-message:${createHash("sha256")
    .update(JSON.stringify([sessionId, senderId, operationId]))
    .digest("hex")}`;

/** Real paths, so a link that changed later counts as another folder. */
async function realFolders(folders: readonly string[]): Promise<string[]> {
  return Promise.all(
    folders.map(async (path) => workspacePathKey(await realpath(path).catch(() => path))),
  );
}

const within = (folders: string[], allowed: string[]) =>
  folders.every((folder) => allowed.includes(folder));

/**
 * Saves the target's limit before its message is queued. Returns false, so the owner is asked, if
 * the target has more access or another folder than the source, or the request already has a limit.
 */
export async function saveOperatorLimit(
  store: Store,
  source: HostSession["session"],
  target: HostSession["session"],
  operationId: string,
): Promise<boolean> {
  const access = target.runtimeMode;
  if (rank(access) < 0 || rank(access) > rank(source.runtimeMode)) return false;
  const folders = await realFolders(additionalDirsFor(target.id));
  const allowed = await realFolders([
    ...additionalDirsFor(source.id),
    source.worktreeCwd ?? source.cwd,
  ]);
  if (!within(folders, allowed)) return false;
  const limit: Limit = { access, folders };
  // shortcut: limits are never pruned (one short row per message), prune them with old receipts if they add up
  const saved = await store.db
    .prepare("INSERT OR IGNORE INTO metadata(key,value) VALUES(?,?)")
    .run(limitKey(target.id, source.id, operationId), JSON.stringify(limit));
  return Number(saved.changes) === 1;
}

/** Damaged data allows nothing. */
function readLimit(value: unknown): Limit {
  try {
    const limit = JSON.parse(String(value)) as Partial<Limit> | null;
    if (
      limit &&
      rank(limit.access) >= 0 &&
      Array.isArray(limit.folders) &&
      limit.folders.every((folder) => typeof folder === "string")
    )
      return limit as Limit;
  } catch {
    // Handled below.
  }
  throw limitRefusal();
}

const limitRefusal = () =>
  new HostDomainRefusalError(
    "COMMAND_INVALID",
    "validation",
    false,
    t(
      "This chat now has more access or folders than when another chat sent it this message. Remove the added access and folders, or remove the message.",
    ),
  );

/**
 * The messages whose limits a new message must keep. A message that only continues earlier work
 * keeps the limits of that work, also when it was continued before.
 */
export function limitedAuthors(
  blocks: HostSession["session"]["blocks"],
  text: string,
  author: SessionMessageAuthor | undefined,
): SessionMessageAuthor[] {
  const authors = author ? [author] : [];
  if (!resumePromptKind(text)) return authors;
  let rest = blocks.filter((block) => !block.draft || block.followUpDelivery);
  while (rest.length) {
    // An unknown start means an unknown turn, so every message counts.
    const start = Math.max(0, executionUserIndex(rest));
    const turn = rest.slice(start).filter((block) => block.role === "user");
    for (const block of turn) if (block.author) authors.push(block.author);
    if (!turn[0] || !resumePromptKind(turn[0].text)) break;
    rest = rest.slice(0, start);
  }
  return authors;
}

/**
 * Refuses a message with a saved limit, or one that continues its work, if it would run with more
 * than that limit. Call it on every path that gives a message to a provider: in the
 * transaction that starts a run, and before a steer is written. `folders` are the ones the send
 * sets. Without them, the conversation's own count.
 */
export async function assertOperatorLimit(
  store: Store,
  session: HostSession["session"],
  text: string,
  author: SessionMessageAuthor | undefined,
  folders?: readonly string[],
): Promise<void> {
  let now: string[] | undefined;
  for (const entry of limitedAuthors(session.blocks, text, author)) {
    if (entry.kind !== "conversation" || !entry.operationId) continue;
    const row = await store.db
      .prepare("SELECT value FROM metadata WHERE key=?")
      .get(limitKey(session.id, entry.id, entry.operationId));
    if (!row) continue;
    const limit = readLimit(row.value);
    now ??= await realFolders(folders ?? additionalDirsFor(session.id));
    if (
      rank(session.runtimeMode) < 0 ||
      rank(session.runtimeMode) > rank(limit.access) ||
      !within(now, limit.folders)
    )
      throw limitRefusal();
  }
}

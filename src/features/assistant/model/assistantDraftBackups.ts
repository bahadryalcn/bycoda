import { localHostRequest } from "../../connections/public/localHost";
import {
  ASSISTANT_DRAFT_BACKUPS_LIST_METHOD,
  ASSISTANT_DRAFT_BACKUPS_READ_METHOD,
  ASSISTANT_DRAFT_BACKUPS_SAVE_METHOD,
  type AssistantDraftBackupsListResult,
  type AssistantDraftBackupsReadResult,
} from "../../../shared/model/host-contracts/assistant-draft-backups";

/** Replaced text waits here until this computer's Host confirms that it keeps it. */
const WAITING = "bycoda.assistant.draft-backups";

type Thread = { environmentId: string; threadId: string };
type Backup = Thread & { text: string; savedAt: number };

function waiting(): Backup[] {
  const raw = localStorage.getItem(WAITING);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const good = Array.isArray(parsed) ? parsed.filter(isBackup) : [];
  if (Array.isArray(parsed) && good.length === parsed.length) return good;
  // Never blocks a save or the window's close, and is never deleted. Throws while it cannot be kept.
  localStorage.setItem(`${WAITING}.unreadable-${crypto.randomUUID()}`, raw);
  if (good.length) localStorage.setItem(WAITING, JSON.stringify(good));
  else localStorage.removeItem(WAITING);
  return good;
}

function isBackup(value: unknown): value is Backup {
  const backup = value as Partial<Backup> | null;
  return (
    typeof backup?.environmentId === "string" &&
    typeof backup.threadId === "string" &&
    typeof backup.text === "string" &&
    Number.isFinite(backup.savedAt)
  );
}

/** Keeps the text before anything replaces it. Throws when it could not be kept. */
export function keepDraftBackup(thread: Thread, text: string): void {
  if (!text.trim()) return;
  const { environmentId, threadId } = thread;
  localStorage.setItem(
    WAITING,
    JSON.stringify([...waiting(), { environmentId, threadId, text, savedAt: Date.now() }]),
  );
}

let sending: Promise<void> | undefined;

/** Moves waiting backups to the Host. One that fails stays; saving the same text twice is safe. */
export function sendDraftBackups(): Promise<void> {
  return (sending ??= (async () => {
    for (let next = waiting()[0]; next; next = waiting()[0]) {
      await localHostRequest(ASSISTANT_DRAFT_BACKUPS_SAVE_METHOD, next);
      const saved = JSON.stringify(next);
      const rest = waiting().filter((backup) => JSON.stringify(backup) !== saved);
      if (rest.length) localStorage.setItem(WAITING, JSON.stringify(rest));
      else localStorage.removeItem(WAITING);
    }
  })().finally(() => {
    sending = undefined;
  }));
}

export async function listDraftBackups(
  { environmentId, threadId }: Thread,
  before?: number,
): Promise<AssistantDraftBackupsListResult> {
  await sendDraftBackups();
  return localHostRequest<AssistantDraftBackupsListResult>(ASSISTANT_DRAFT_BACKUPS_LIST_METHOD, {
    environmentId,
    threadId,
    ...(before === undefined ? {} : { before }),
  });
}

export function readDraftBackup(
  { environmentId, threadId }: Thread,
  hash: string,
): Promise<AssistantDraftBackupsReadResult> {
  return localHostRequest<AssistantDraftBackupsReadResult>(ASSISTANT_DRAFT_BACKUPS_READ_METHOD, {
    environmentId,
    threadId,
    hash,
  });
}

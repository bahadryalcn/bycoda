import { invoke } from "@tauri-apps/api/core";
import { truncateCodeUnits } from "../../../shared/lib/text/truncate";
import { getGroupLockView } from "../../group-lock/public/projectLock";
import { parseMailRef } from "../model/mailRefs";
import {
  accountGeneration,
  messagingPurgeGeneration,
  needsMessagingSignIn,
  runMessagingRead,
} from "../model/messagingCache";
import { isMessagingProviderEnabled } from "../model/messagingProviders";
import type { MessagingAccount, MessageThread, ThreadMessagePage } from "../model/messagingTypes";

const unavailable = "Mail unavailable. Unlock the desktop and check the connected account.";
const pending = new Map<string, Promise<MessageThread[]>>();

function guard(signal: AbortSignal) {
  const generation = messagingPurgeGeneration();
  const check = () => {
    signal.throwIfAborted();
    const view = getGroupLockView();
    if (
      !view.storageAvailable ||
      view.lock.lockedGroupIds.size ||
      !isMessagingProviderEnabled("email") ||
      messagingPurgeGeneration() !== generation
    )
      throw new Error(unavailable);
  };
  check();
  return check;
}

async function accounts() {
  return (await invoke<MessagingAccount[]>("messaging_list_accounts")).filter(
    (a) => a.connected && a.provider === "email" && !needsMessagingSignIn(a.id),
  );
}

// Reuse the protected, revision-bound list while the owner types a search.
function snapshot(account: MessagingAccount) {
  return invoke<{ threads: MessageThread[]; savedAt: number } | null>("messaging_cached_threads", {
    accountId: account.id,
    accountRevision: account.updatedAt,
  }).catch(() => null);
}

// Share only in-flight header requests. A lock or credential change starts a new generation.
function headers(account: MessagingAccount) {
  const key = [
    account.id,
    account.updatedAt,
    accountGeneration(account.id),
    messagingPurgeGeneration(),
  ].join(":");
  const existing = pending.get(key);
  if (existing) return existing;
  const generation = accountGeneration(account.id);
  const purge = messagingPurgeGeneration();
  const request = snapshot(account)
    .then((cached) => {
      if (generation !== accountGeneration(account.id) || purge !== messagingPurgeGeneration())
        throw new Error(unavailable);
      const age = cached && Date.now() - cached.savedAt;
      if (cached && age !== null && age >= 0 && age < 15_000) return cached.threads.slice(0, 100);
      return invoke<MessageThread[]>("messaging_list_threads", {
        accountId: account.id,
        accountRevision: account.updatedAt,
        limit: 100,
      });
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

export async function mailMentionOptions(query: string, signal: AbortSignal) {
  const check = guard(signal);
  const list = await accounts();
  check();
  const words = query.trim().toLowerCase().split(/\s+/);
  const results = await Promise.allSettled(
    list.map(async (account) => {
      const generation = accountGeneration(account.id);
      const rows = await headers(account);
      check();
      return { account, generation, rows };
    }),
  );
  check();
  if (results.length && results.every((result) => result.status === "rejected"))
    throw new Error(unavailable);
  return results
    .flatMap((result) => {
      if (result.status !== "fulfilled") return [];
      const { account, generation, rows } = result.value;
      if (generation !== accountGeneration(account.id) || needsMessagingSignIn(account.id))
        return [];
      return rows.flatMap((row) => {
        if (row.provider !== "email" || row.accountId !== account.id || !row.id.startsWith("e:"))
          return [];
        const token = "@mail:" + account.id + "_" + account.updatedAt + "_" + row.id.slice(2);
        const subtitle = [...row.participants, account.identity].join(" · ");
        const haystack = [row.title, subtitle, row.preview].join(" ").toLowerCase();
        if (!parseMailRef(token) || !words.every((word) => haystack.includes(word))) return [];
        return [
          {
            token,
            title: truncateCodeUnits(row.title || account.identity, 240),
            subtitle: truncateCodeUnits(subtitle, 360),
            at: row.updatedAt,
          },
        ];
      });
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 12)
    .map(({ token, title, subtitle }) => ({ token, title, subtitle }));
}

export async function readMailMention(ref: string, signal: AbortSignal) {
  const check = guard(signal);
  const target = parseMailRef(ref);
  if (!target) throw new Error("Invalid mail reference.");
  const account = (await accounts()).find(
    (a) => a.id === target.accountId && a.updatedAt === target.accountRevision,
  );
  check();
  if (!account) throw new Error(unavailable);
  const generation = accountGeneration(account.id);
  const [cached, page] = await Promise.all([
    snapshot(account),
    runMessagingRead(account.id, generation, () => {
      check();
      return invoke<ThreadMessagePage>("messaging_thread_messages", { ...target, before: null });
    }),
  ]);
  check();
  if (!page || generation !== accountGeneration(account.id) || needsMessagingSignIn(account.id))
    throw new Error(unavailable);
  const messages = page.messages.filter((m) => m.threadId === target.threadId).slice(-6);
  if (!messages.length) throw new Error(unavailable);
  const body = messages
    .reverse()
    .map((m) =>
      truncateCodeUnits([m.author, m.authorAddress, m.at, m.body].filter(Boolean).join("\n"), 8000),
    )
    .join("\n\n");
  const subject = cached?.threads.find(
    (row) => row.id === target.threadId && row.accountId === account.id && row.provider === "email",
  )?.title;
  return {
    title: truncateCodeUnits(account.identity + " · " + (subject || messages[0].author), 320),
    body: truncateCodeUnits(body, 12000),
  };
}

import { beforeEach, expect, it, vi } from "vitest";
import {
  accountGeneration,
  dropMessagingAccount,
  syncMessagingAccounts,
  threadListCache,
} from "./messagingCache";
import {
  hydrateAccountThreads,
  readCachedThreadPage,
  resetMessagingSnapshotsForTests,
} from "./messagingSnapshots";
import type { MessageThread, MessagingAccount } from "./messagingTypes";

const invoke = vi.hoisted(() => vi.fn());
const privacy = vi.hoisted(() => ({
  view: { lock: { lockedGroupIds: new Set<string>() }, storageAvailable: true },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => privacy.view,
  isProjectLocked: () => false,
  subscribeGroupLock: () => () => undefined,
}));

function account(id: string, provider: MessagingAccount["provider"] = "email"): MessagingAccount {
  return {
    id,
    provider,
    label: id,
    identity: `${id}@example.test`,
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 7,
  };
}

function thread(accountId: string, id = "t1"): MessageThread {
  return {
    id,
    accountId,
    provider: "email",
    title: "Subject",
    participants: ["Ada"],
    preview: "Hello",
    updatedAt: 5,
    unread: false,
  };
}

beforeEach(() => {
  invoke.mockReset();
  privacy.view = { lock: { lockedGroupIds: new Set() }, storageAvailable: true };
  resetMessagingSnapshotsForTests();
  for (const id of ["a", "b", "c", "d", "e"]) dropMessagingAccount(id);
});

it("hydrates a cold email list once without a success time", async () => {
  const mail = account("a");
  syncMessagingAccounts([mail]);
  invoke.mockResolvedValue({ threads: [thread("a")], savedAt: 1 });
  const hydrated = await hydrateAccountThreads(mail, accountGeneration("a"));
  expect(hydrated).toEqual({ threads: [thread("a")], error: null, loaded: true });
  expect(hydrated?.successAt).toBeUndefined();
  expect(invoke).toHaveBeenCalledWith("messaging_cached_threads", {
    accountId: "a",
    accountRevision: 7,
  });
  expect(await hydrateAccountThreads(mail, accountGeneration("a"))).toBeUndefined();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("never replaces a network result and keeps an earlier failure beside the snapshot", async () => {
  const mail = account("b");
  syncMessagingAccounts([mail]);
  threadListCache.set("b", { threads: [], error: null, loaded: true, successAt: 1 });
  invoke.mockResolvedValue({ threads: [thread("b")], savedAt: 1 });
  expect(await hydrateAccountThreads(mail, accountGeneration("b"))).toBeUndefined();

  resetMessagingSnapshotsForTests();
  threadListCache.set("b", { threads: [], error: "Offline", loaded: false, retryAt: 99 });
  const hydrated = await hydrateAccountThreads(mail, accountGeneration("b"));
  expect(hydrated).toMatchObject({ threads: [thread("b")], error: "Offline", retryAt: 99 });
});

it("drops a snapshot that lands after the account was dropped", async () => {
  const mail = account("c");
  syncMessagingAccounts([mail]);
  const generation = accountGeneration("c");
  let resolve: (value: unknown) => void = () => undefined;
  invoke.mockReturnValue(new Promise((done) => (resolve = done)));
  const pending = hydrateAccountThreads(mail, generation);
  dropMessagingAccount("c");
  resolve({ threads: [thread("c")], savedAt: 1 });
  expect(await pending).toBeUndefined();
  expect(threadListCache.has("c")).toBe(false);
});

it("hydrates Slack only for matching workspace and provider", async () => {
  const slack = account("d", "slack");
  syncMessagingAccounts([slack]);
  invoke.mockResolvedValueOnce({ threads: [thread("d")], savedAt: 1 });
  expect(await hydrateAccountThreads(slack, accountGeneration("d"))).toBeUndefined();
  resetMessagingSnapshotsForTests();
  const channel = { ...thread("d"), provider: "slack", title: "#design" };
  invoke.mockResolvedValueOnce({ threads: [channel], savedAt: 2 });
  expect((await hydrateAccountThreads(slack, accountGeneration("d")))?.threads).toEqual([channel]);
});

it("skips other providers, unreadable privacy settings, foreign rows and failures", async () => {
  syncMessagingAccounts([account("d", "teams")]);
  expect(
    await hydrateAccountThreads(account("d", "teams"), accountGeneration("d")),
  ).toBeUndefined();
  const mail = account("e");
  syncMessagingAccounts([mail]);
  privacy.view = { lock: { lockedGroupIds: new Set(["private"]) }, storageAvailable: true };
  expect(await hydrateAccountThreads(mail, accountGeneration("e"))).toBeUndefined();
  privacy.view = { lock: { lockedGroupIds: new Set() }, storageAvailable: false };
  expect(await hydrateAccountThreads(mail, accountGeneration("e"))).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();

  privacy.view = { lock: { lockedGroupIds: new Set() }, storageAvailable: true };
  resetMessagingSnapshotsForTests();
  invoke.mockResolvedValue({ threads: [thread("other")], savedAt: 1 });
  expect(await hydrateAccountThreads(mail, accountGeneration("e"))).toBeUndefined();

  resetMessagingSnapshotsForTests();
  invoke.mockRejectedValue(new Error("keyring"));
  expect(await hydrateAccountThreads(mail, accountGeneration("e"))).toBeUndefined();
});

it("reads a conversation snapshot only for the current generation", async () => {
  const mail = account("a");
  syncMessagingAccounts([mail]);
  const message = {
    id: "m1",
    threadId: "t1",
    author: "Ada",
    body: "Hi",
    at: 2,
    outbound: false,
    attachments: [],
  };
  invoke.mockResolvedValue({ page: { messages: [message], earlier: "4" }, savedAt: 1 });
  expect(await readCachedThreadPage("a", accountGeneration("a"), 7, "t1")).toEqual({
    messages: [message],
    earlier: "4",
  });
  expect(invoke).toHaveBeenCalledWith("messaging_cached_thread", {
    accountId: "a",
    accountRevision: 7,
    threadId: "t1",
  });
  const stale = accountGeneration("a");
  dropMessagingAccount("a");
  expect(await readCachedThreadPage("a", stale, 7, "t1")).toBeUndefined();
});

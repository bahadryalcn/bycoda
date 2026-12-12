import { beforeEach, expect, it, vi } from "vitest";
import {
  dropMessagingAccount,
  syncMessagingAccounts,
  threadListCache,
  threadPageCache,
  rememberThreadPage,
} from "./messagingCache";
import type { MessagingAccount } from "./messagingTypes";

const invoke = vi.hoisted(() => vi.fn());
const privacy = vi.hoisted(() => ({
  view: { lock: { lockedGroupIds: new Set<string>() }, storageAvailable: true },
  listeners: new Set<() => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => privacy.view,
  isProjectLocked: () => false,
  subscribeGroupLock: (listener: () => void) => {
    privacy.listeners.add(listener);
    return () => privacy.listeners.delete(listener);
  },
}));

function setPrivacy(lockedGroupIds: string[], storageAvailable = true) {
  privacy.view = { lock: { lockedGroupIds: new Set(lockedGroupIds) }, storageAvailable };
  for (const listener of privacy.listeners) listener();
}

function account(id: string, updatedAt = 1, connected = true): MessagingAccount {
  return {
    id,
    provider: "email",
    label: id,
    identity: id,
    config: {},
    connected,
    createdAt: 1,
    updatedAt,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve));

/** The accounts whose native previews were cleared; `undefined` clears all of them. */
async function cleared(): Promise<unknown[]> {
  await flush();
  return invoke.mock.calls
    .filter(([command]) => command === "messaging_forget_previews")
    .map(([, args]) => (args as { accountId?: string }).accountId);
}

invoke.mockResolvedValue(null);
// As at startup: no Messages hook or panel is loaded.
await import("../public/rendererBootstrap");
const clearedAtStartup = await cleared();

beforeEach(async () => {
  setPrivacy([]);
  syncMessagingAccounts([]);
  await flush();
  invoke.mockReset();
  invoke.mockResolvedValue(null);
});

it("preserves encrypted previews at unlocked startup", () => {
  expect(clearedAtStartup).toEqual([]);
});

it("clears all message text when a group is locked or hidden", async () => {
  syncMessagingAccounts([account("a")]);
  threadListCache.set("a", { threads: [], error: null, loaded: true });
  rememberThreadPage(JSON.stringify(["a", "t1"]), { messages: [], earlier: null });
  setPrivacy(["group-1"]);
  expect(threadListCache.size).toBe(0);
  expect(threadPageCache.size).toBe(0);
  expect(await cleared()).toEqual(["a", undefined]);
});

it("clears previews of accounts this window has not loaded, but not on unlock", async () => {
  setPrivacy(["group-1"]);
  expect(await cleared()).toEqual([undefined]);
  setPrivacy(["group-1"]);
  setPrivacy([]);
  expect(await cleared()).toEqual([undefined]);
});

it("clears previews when privacy settings become unreadable, even without groups", async () => {
  setPrivacy([], false);
  expect(await cleared()).toEqual([undefined]);
});

it("clears an account that was signed in again, disconnected or removed", async () => {
  syncMessagingAccounts([account("a", 1), account("b"), account("c")]);
  syncMessagingAccounts([account("a", 2), account("b", 1, false), account("c")]);
  expect((await cleared()).sort()).toEqual(["a", "b"]);
  dropMessagingAccount("c");
  expect((await cleared()).sort()).toEqual(["a", "b", "c"]);
});

it("survives a failed clear", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    invoke.mockRejectedValue(new Error("Native unavailable"));
    setPrivacy(["group-1"]);
    await flush();
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }
});

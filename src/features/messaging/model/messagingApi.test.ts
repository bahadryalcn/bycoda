import { beforeEach, expect, it, vi } from "vitest";
import { listMessageThreads, listThreadMessages } from "./messagingApi";
import {
  dropAllMessagingCaches,
  syncMessagingAccounts,
  threadListCache,
  threadPageCache,
  isAccountLive,
} from "./messagingCache";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const flush = () => new Promise((resolve) => setTimeout(resolve));

let finish: { resolve: (threads: unknown[]) => void; reject: (error: Error) => void };

beforeEach(() => {
  syncMessagingAccounts([
    {
      id: "a",
      provider: "email",
      label: "Shop",
      identity: "shop",
      config: {},
      connected: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  invoke.mockReset();
  invoke.mockImplementation((command: string) =>
    command === "messaging_list_threads"
      ? new Promise((resolve, reject) => {
          finish = { resolve, reject };
        })
      : Promise.resolve(null),
  );
});

const commands = () => invoke.mock.calls.map(([command]) => command as string);

it("clears previews again after a list load that a lock interrupted", async () => {
  const load = listMessageThreads("a");
  dropAllMessagingCaches();
  await flush();
  // Not before the load has ended: it could still save its previews.
  expect(commands()).toEqual(["messaging_list_threads"]);
  finish.resolve([]);
  await load;
  await flush();
  expect(commands()).toEqual(["messaging_list_threads", "messaging_forget_previews"]);
  expect(invoke).toHaveBeenLastCalledWith("messaging_forget_previews", { accountId: "a" });
});

it("also clears after an interrupted load that failed", async () => {
  const load = listMessageThreads("a");
  dropAllMessagingCaches();
  finish.reject(new Error("Offline"));
  await expect(load).rejects.toThrow("Offline");
  await flush();
  expect(commands()).toContain("messaging_forget_previews");
});

it("keeps previews after an ordinary load", async () => {
  const load = listMessageThreads("a");
  finish.resolve([]);
  await load;
  await flush();
  expect(commands()).toEqual(["messaging_list_threads"]);
});

it("purges content after revoked consent without removing the account", async () => {
  threadListCache.set("a", { threads: [], loaded: true, error: null });
  const key = JSON.stringify(["a", "thread"]);
  threadPageCache.set(key, { messages: [], earlier: null });
  const load = listMessageThreads("a");
  finish.reject(new Error("Google sign-in expired. Reconnect this account."));
  await expect(load).rejects.toThrow("Reconnect");
  await flush();
  expect(threadListCache.get("a")?.error).toContain("Reconnect");
  expect(threadPageCache.has(key)).toBe(false);
  expect(isAccountLive("a")).toBe(true);
  expect(commands()).toContain("messaging_forget_previews");
});

it("purges a newest-page snapshot when the read outlives a lock", async () => {
  const load = listThreadMessages("a", "e:abcd");
  dropAllMessagingCaches();
  await load;
  await flush();
  expect(commands()).toEqual(["messaging_thread_messages", "messaging_forget_previews"]);
});

it("binds a linked read to the requested account revision, including older pages", async () => {
  await listThreadMessages("a", "e:abcd", "older", 42);
  expect(invoke).toHaveBeenCalledWith("messaging_thread_messages", {
    accountId: "a",
    threadId: "e:abcd",
    before: "older",
    accountRevision: 42,
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  dropAllMessagingCaches,
  syncMessagingAccounts,
  threadPageCache,
} from "../model/messagingCache";
import type { MessageThread, ThreadMessage } from "../model/messagingTypes";
import { THREAD_REFRESH_INTERVAL_MS, useThreadMessages } from "./useThreadMessages";

const list = vi.hoisted(() => vi.fn());
const snapshot = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../model/messagingSnapshots", () => ({ readCachedThreadPage: snapshot }));
vi.mock("../model/messagingApi", () => ({ listThreadMessages: list }));

beforeEach(() => {
  syncMessagingAccounts([
    {
      id: "acct",
      provider: "slack",
      label: "",
      identity: "",
      config: {},
      connected: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
});

afterEach(() => {
  dropAllMessagingCaches();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function message(id: string, at: number): ThreadMessage {
  return { id, threadId: "t", author: "Ada", body: id, at, outbound: false, attachments: [] };
}

function thread(updatedAt: number, accountId = "acct"): MessageThread {
  return {
    id: "t",
    accountId,
    provider: "slack",
    title: "t",
    participants: [],
    preview: "",
    updatedAt,
    unread: false,
  };
}

it("reuses an empty conversation on ten switches, revalidates once on focus, and allows reload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  list.mockReset().mockResolvedValue({ messages: [] });
  const target = thread(1, "fresh-thread");
  let result!: ReturnType<typeof useThreadMessages>;
  function Probe() {
    result = useThreadMessages(target);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const concurrent = createRoot(document.createElement("div"));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  try {
    await act(async () => root.render(createElement(Probe)));
    for (let i = 0; i < 10; i += 1) {
      await act(async () => root.render(null));
      await act(async () => root.render(createElement(Probe)));
      expect(result.messages).toEqual([]);
    }
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => result.reload());
    expect(list).toHaveBeenCalledTimes(2);

    await act(async () => concurrent.render(createElement(Probe)));
    await act(async () => vi.advanceTimersByTimeAsync(THREAD_REFRESH_INTERVAL_MS));
    list.mockRejectedValue(new Error("offline"));
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(list).toHaveBeenCalledTimes(3);
    expect(result.messages).toEqual([]);
    expect(result.error).toBe("offline");
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(list).toHaveBeenCalledTimes(3);
    list.mockResolvedValue({ messages: [message("recovered", 7)] });
    await act(async () => result.reload());
    expect(list).toHaveBeenCalledTimes(4);
    expect(result.messages?.[0]?.id).toBe("recovered");
  } finally {
    visibility.mockRestore();
    await act(async () => {
      root.unmount();
      concurrent.unmount();
    });
  }
});

it("replaces a cold snapshot without dropping a reply sent during the read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const target = { ...thread(1), provider: "email" as const };
  syncMessagingAccounts([
    {
      id: "acct",
      provider: "email",
      label: "",
      identity: "test",
      config: {},
      connected: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  snapshot.mockResolvedValueOnce({ messages: [message("deleted", 1)], earlier: null });
  let finish!: (page: { messages: ThreadMessage[]; earlier: string }) => void;
  list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let result!: ReturnType<typeof useThreadMessages>;
  function Probe() {
    result = useThreadMessages(target);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const ids = () => result.messages?.map((item) => item.id);
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(ids()).toEqual(["deleted"]);
    await act(async () => result.append({ ...message("sent", 3), outbound: true }));
    await act(async () => finish({ messages: [message("current", 2)], earlier: "cursor" }));
    expect(ids()).toEqual(["current", "sent"]);
    expect(result.hasEarlier).toBe(true);
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(Probe)));
    expect(ids()).toEqual(["current", "sent"]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("fences a late conversation body and sent reply when its authorized revision is dropped", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const target = thread(1, "protected-thread");
  const account = {
    id: target.accountId,
    provider: target.provider,
    label: "",
    identity: "",
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 7,
  };
  syncMessagingAccounts([account]);
  let release!: (value: { messages: ThreadMessage[] }) => void;
  list.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let result!: ReturnType<typeof useThreadMessages>;
  function Probe({ revision }: { revision: number }) {
    result = useThreadMessages(target, revision);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { revision: 6 })));
    expect(list).not.toHaveBeenCalled();
    await act(async () => root.render(createElement(Probe, { revision: 7 })));
    expect(list).toHaveBeenCalledWith(target.accountId, target.id, undefined, 7);
    const append = result.append;
    await act(async () => {
      dropAllMessagingCaches();
      release({ messages: [message("private", 1)] });
      append(message("sent", 2));
    });
    expect(result.messages).toBeNull();
    expect(threadPageCache.size).toBe(0);
  } finally {
    await act(async () => root.unmount());
  }
});

it("pages earlier messages in and keeps them across a refresh and a sent reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let newest = [message("c", 3), message("d", 4)];
  list.mockImplementation(async (_account: string, _thread: string, before?: string) =>
    before === "before-c"
      ? { messages: [message("a", 1), message("b", 2)] }
      : { messages: newest, earlier: "before-c" },
  );
  let result!: ReturnType<typeof useThreadMessages>;
  function Probe({ updatedAt }: { updatedAt: number }) {
    result = useThreadMessages(thread(updatedAt));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const ids = () => result.messages?.map((entry) => entry.id);
  try {
    await act(async () => root.render(createElement(Probe, { updatedAt: 1 })));
    expect(ids()).toEqual(["c", "d"]);
    expect(result.hasEarlier).toBe(true);

    await act(async () => result.loadEarlier());
    expect(list).toHaveBeenLastCalledWith("acct", "t", "before-c", 1);
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    // The oldest page has no cursor: the history is complete.
    expect(result.hasEarlier).toBe(false);

    // Newer activity refreshes only the newest page and must not drop the earlier ones.
    newest = [message("c", 3), message("d", 4), message("e", 5)];
    await act(async () => root.render(createElement(Probe, { updatedAt: 2 })));
    expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
    expect(result.hasEarlier).toBe(false);

    await act(async () => result.append({ ...message("sent", 6), outbound: true }));
    expect(ids()).toEqual(["a", "b", "c", "d", "e", "sent"]);

    // An explicit reload starts over from the newest page.
    await act(async () => result.reload());
    expect(ids()).toEqual(["c", "d", "e"]);
    expect(result.hasEarlier).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the loaded messages and offers a retry when an earlier page fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let fail = true;
  list.mockImplementation(async (_account: string, _thread: string, before?: string) => {
    if (!before) return { messages: [message("c", 3)], earlier: "before-c" };
    if (fail) throw new Error("offline");
    return { messages: [message("b", 2)] };
  });
  let result!: ReturnType<typeof useThreadMessages>;
  function Probe() {
    result = useThreadMessages({ ...thread(7), id: "retry" });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => result.loadEarlier());
    expect(result.earlierError).toContain("offline");
    expect(result.messages?.map((entry) => entry.id)).toEqual(["c"]);
    expect(result.hasEarlier).toBe(true);

    fail = false;
    await act(async () => result.loadEarlier());
    expect(result.earlierError).toBeNull();
    expect(result.messages?.map((entry) => entry.id)).toEqual(["b", "c"]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("ignores a second request for the same cursor while one is pending", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let release!: () => void;
  const calls: (string | undefined)[] = [];
  list.mockImplementation(async (_account: string, _thread: string, before?: string) => {
    calls.push(before);
    if (!before) return { messages: [message("c", 3)], earlier: "before-c" };
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { messages: [message("b", 2)] };
  });
  let result!: ReturnType<typeof useThreadMessages>;
  function Probe() {
    result = useThreadMessages({ ...thread(8), id: "pending" });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      result.loadEarlier();
      result.loadEarlier();
    });
    expect(calls.filter((before) => before === "before-c")).toHaveLength(1);
    expect(result.loadingEarlier).toBe(true);
    await act(async () => release());
    expect(result.loadingEarlier).toBe(false);
    expect(result.messages?.map((entry) => entry.id)).toEqual(["b", "c"]);
  } finally {
    await act(async () => root.unmount());
  }
});

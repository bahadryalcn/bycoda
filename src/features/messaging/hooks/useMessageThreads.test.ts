// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { MessageThread, MessagingAccount } from "../model/messagingTypes";
import { MESSAGES_REFRESH_INTERVAL_MS, useMessageThreads } from "./useMessageThreads";

const list = vi.hoisted(() => vi.fn());
vi.mock("../model/messagingApi", () => ({
  listMessageThreads: list,
  forgetMessagePreviews: vi.fn(),
}));

it("shares unchanged threads across polls, including unchanged timestamps with changed content", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const accounts: MessagingAccount[] = [
    {
      id: "poll-test",
      provider: "slack",
      label: "",
      identity: "",
      config: {},
      connected: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  let rows: MessageThread[] = ["a", "b"].map((id) => ({
    id,
    accountId: accounts[0].id,
    provider: "slack",
    title: id,
    participants: ["Ada"],
    preview: "hello",
    updatedAt: 2,
    unread: false,
  }));
  list.mockImplementation(async () =>
    rows.map((thread) => ({ ...thread, participants: [...thread.participants] })),
  );
  let result!: ReturnType<typeof useMessageThreads>;
  function Probe() {
    result = useMessageThreads(accounts, "slack", true);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    const first = result.threads;
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.threads).toBe(first);
    rows = [{ ...rows[1], unread: true, participants: ["Grace"] }, rows[0]];
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(result.threads[0]).toBe(first[0]);
    expect(result.threads[1]).not.toBe(first[1]);
    expect(result.threads[1].participants).toEqual(["Grace"]);
    rows = [rows[0]];
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(result.threads.map((thread) => thread.id)).toEqual(["b"]);
    const retained = result.threads;
    list.mockRejectedValue(new Error("offline"));
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(result.failures[0].error).toBe("offline");
    expect(result.threads[0].unread).toBe(true);
    expect(result.threads).toBe(retained);
    list.mockResolvedValue(rows);
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(result.failures).toEqual([]);
    expect(result.threads).toBe(retained);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("retries only the failed accounts and keeps the healthy account's threads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts: MessagingAccount[] = ["healthy", "broken"].map((id) => ({
    id,
    provider: "slack",
    label: id,
    identity: "",
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 1,
  }));
  const thread = (accountId: string): MessageThread => ({
    id: `${accountId}-thread`,
    accountId,
    provider: "slack",
    title: accountId,
    participants: [],
    preview: "",
    updatedAt: 2,
    unread: false,
  });
  list.mockReset();
  list.mockImplementation(async (accountId: string) => {
    if (accountId === "broken") throw new Error("offline");
    return [thread(accountId)];
  });
  let result!: ReturnType<typeof useMessageThreads>;
  function Probe() {
    result = useMessageThreads(accounts, "slack", false);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(result.failures.map(({ account }) => account.id)).toEqual(["broken"]);
    expect(result.threads.map((item) => item.id)).toEqual(["healthy-thread"]);
    list.mockClear();
    list.mockResolvedValue([thread("broken")]);
    await act(async () => result.refreshAccounts(["broken"]));
    expect(list.mock.calls.map(([accountId]) => accountId)).toEqual(["broken"]);
    expect(result.failures).toEqual([]);
    expect(result.threads.map((item) => item.id).sort()).toEqual([
      "broken-thread",
      "healthy-thread",
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps healthy rows on a partial warning, avoids marking the snapshot fresh, and clears on full success", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts: MessagingAccount[] = ["discord-partial", "discord-clean"].map((id) => ({
    id,
    provider: "discord",
    label: id,
    identity: "",
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 1,
  }));
  const row = (accountId: string, id: string): MessageThread => ({
    id,
    accountId,
    provider: "discord",
    title: `#${id}`,
    participants: [],
    preview: "hi",
    updatedAt: 10,
    unread: false,
  });
  list.mockReset();
  list.mockImplementation(async (accountId: string) =>
    accountId === "discord-partial"
      ? {
          threads: [row(accountId, "ops")],
          warning: "1 channel could not be loaded. Channel 1122 was not found.",
        }
      : { threads: [row(accountId, "general")] },
  );
  let result!: ReturnType<typeof useMessageThreads>;
  function Probe() {
    result = useMessageThreads(accounts, "discord", false);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(result.threads.map((item) => item.id).sort()).toEqual(["general", "ops"]);
    expect(result.failures).toEqual([
      {
        account: accounts[0],
        error: "1 channel could not be loaded. Channel 1122 was not found.",
        partial: true,
      },
    ]);

    // Targeted retry refreshes only the partially failed account and clears the warning on full success.
    list.mockClear();
    list.mockResolvedValueOnce({
      threads: [row("discord-partial", "ops"), row("discord-partial", "alerts")],
    });
    await act(async () => result.refreshAccounts(["discord-partial"]));
    expect(list.mock.calls.map(([accountId]) => accountId)).toEqual(["discord-partial"]);
    expect(result.failures).toEqual([]);
    expect(result.threads.map((item) => item.id).sort()).toEqual(["alerts", "general", "ops"]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps refreshing the other accounts while one is slow", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const accounts = (["email", "slack"] as const).map((provider): MessagingAccount => ({
    id: `${provider}-slow`,
    provider,
    label: "",
    identity: "",
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 1,
  }));
  let finish!: (threads: MessageThread[]) => void;
  list.mockReset();
  list.mockImplementation((accountId: string) =>
    accountId === "slack-slow"
      ? new Promise<MessageThread[]>((resolve) => {
          finish = resolve;
        })
      : Promise.resolve([]),
  );
  const reads = (accountId: string) =>
    list.mock.calls.filter(([called]) => called === accountId).length;
  let result!: ReturnType<typeof useMessageThreads>;
  function Probe({ provider }: { provider: "email" | "slack" }) {
    result = useMessageThreads(accounts, provider, true);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { provider: "email" })));
    const before = reads("email-slow");
    expect(result.loading).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(reads("email-slow")).toBe(before + 1);
    expect(reads("slack-slow")).toBe(1);
    await act(async () => root.render(createElement(Probe, { provider: "slack" })));
    expect(result.loading).toBe(true);
    await act(async () => finish([]));
    expect(result.loading).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(MESSAGES_REFRESH_INTERVAL_MS));
    expect(reads("slack-slow")).toBe(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows one service and keeps the other one loaded for the switch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts = (["email", "slack"] as const).map((provider): MessagingAccount => ({
    id: `${provider}-switch`,
    provider,
    label: "",
    identity: "",
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 1,
  }));
  list.mockReset();
  list.mockImplementation(async (accountId: string) => {
    if (accountId === "email-switch") throw new Error("offline");
    return [
      {
        id: "shop",
        accountId,
        provider: "slack",
        title: "#shop",
        participants: [],
        preview: "",
        updatedAt: 2,
        unread: false,
      } satisfies MessageThread,
    ];
  });
  let result!: ReturnType<typeof useMessageThreads>;
  function Probe({ provider }: { provider: "email" | "slack" }) {
    result = useMessageThreads(accounts, provider, false);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { provider: "email" })));
    expect(result.threads).toEqual([]);
    expect(result.failures.map(({ account }) => account.id)).toEqual(["email-switch"]);
    list.mockClear();
    await act(async () => root.render(createElement(Probe, { provider: "slack" })));
    expect(result.threads.map((thread) => thread.title)).toEqual(["#shop"]);
    expect(result.failures).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("limits manual refresh and failures to the selected mailbox", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts: MessagingAccount[] = ["mail-personal", "mail-work"].map((id) => ({
    id,
    provider: "email",
    label: id,
    identity: id,
    config: {},
    connected: true,
    createdAt: 1,
    updatedAt: 1,
  }));
  list.mockReset();
  list.mockImplementation(async (id: string) => {
    if (id === "mail-work") throw new Error("offline");
    return [];
  });
  let result!: ReturnType<typeof useMessageThreads>;
  function Probe({ scope }: { scope: string | null }) {
    result = useMessageThreads(accounts, "email", false, scope);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (scope: string | null) =>
    act(async () => root.render(createElement(Probe, { scope })));
  try {
    await show("mail-personal");
    expect(result.failures).toEqual([]);
    expect(list.mock.calls.map(([id]) => id)).toEqual(["mail-personal", "mail-work"]);
    list.mockClear();
    await act(async () => result.refresh());
    expect(list).toHaveBeenCalledExactlyOnceWith("mail-personal");
    await show(null);
    expect(result.failures.map(({ account }) => account.id)).toEqual(["mail-work"]);
    expect(list).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

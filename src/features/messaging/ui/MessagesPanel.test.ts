// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MessagesPanel } from "./MessagesPanel";
import type { MessageThread, MessagingAccount, ThreadMessage } from "../model/messagingTypes";
import { threadUnread } from "../model/messageThreads";
import { OPEN_MESSAGING_SETTINGS_EVENT } from "../model/messagingSettings";

const capture = vi.hoisted(() => ({
  select: (_thread: MessageThread) => {},
  selectedKey: null as string | null,
  threads: null as MessageThread[] | null,
  failures: [] as { account: MessagingAccount; error: string; partial?: boolean }[],
  refreshAccounts: vi.fn(async (_ids: string[]) => {}),
  messages: [] as ThreadMessage[],
}));
const threads: MessageThread[] = [
  {
    id: "a",
    accountId: "a",
    provider: "slack",
    title: "A",
    participants: [],
    preview: "",
    updatedAt: 1,
    unread: true,
  },
];
vi.mock("../hooks/useMessageThreads", () => ({
  useMessageThreads: () => ({
    threads: capture.threads ?? threads,
    failures: capture.failures,
    loading: false,
    loaded: true,
    refresh: () => {},
    refreshAccounts: capture.refreshAccounts,
    patchThread: () => {},
  }),
}));
vi.mock("../hooks/useWindowActive", () => ({ useWindowActive: () => true }));
vi.mock("../../../shared/hooks/useDragResize", () => ({
  useDragResize: () => ({ setPaneRef: () => {}, sashProps: {} }),
}));
vi.mock("./MessageThreadList", () => ({
  MessageThreadList: (props: { onSelect: typeof capture.select; selectedKey: string | null }) => {
    capture.select = props.onSelect;
    capture.selectedKey = props.selectedKey;
    return null;
  },
}));
vi.mock("./MessageThreadView", () => ({ MessageThreadView: () => null }));
vi.mock("../hooks/useThreadMessages", () => ({
  useThreadMessages: () => ({ messages: capture.messages, loading: false }),
}));
vi.mock("../../../shared/ui/MessageTimeline", () => ({ MessageTimeline: () => null }));

it("keeps selection callback identity across panel refresh renders and still marks the chosen thread", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const accounts: MessagingAccount[] = [
    {
      id: "a",
      provider: "slack",
      identity: "a",
      label: "",
      config: {},
      connected: true,
      updatedAt: 1,
      createdAt: 1,
    },
  ];
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        createElement(MessagesPanel, { accounts, provider: "slack", sourceRow: "First" }),
      ),
    );
    const previous = capture.select;
    const summary = vi.fn();
    let showUnread = () => {};
    let showAll = () => {};
    let jumpRecords = 0;
    await act(async () =>
      root.render(
        createElement(MessagesPanel, {
          accounts,
          provider: "slack",
          sourceRow: "Next",
          renderOverview: (scope) => {
            summary(scope.unread);
            showUnread = scope.showUnread;
            showAll = scope.showAll;
            jumpRecords = scope.records.length;
            return null;
          },
        }),
      ),
    );
    expect(capture.select).toBe(previous);
    expect(summary).toHaveBeenLastCalledWith(1);
    await act(async () => showUnread());
    expect(jumpRecords).toBe(1);
    await act(async () => capture.select(threads[0]));
    expect(jumpRecords).toBe(0);
    await act(async () => showAll());
    expect(jumpRecords).toBe(1);
    expect(summary).toHaveBeenLastCalledWith(0);
    expect(capture.selectedKey).toBe(JSON.stringify(["a", "a"]));
    expect(threadUnread(threads[0])).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("groups failed accounts under one retry and sends only those account IDs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts: MessagingAccount[] = ["healthy", "first", "second"].map((id) => ({
    id,
    provider: "slack",
    label: id,
    identity: id,
    config: {},
    connected: true,
    updatedAt: 1,
    createdAt: 1,
  }));
  capture.failures = accounts.slice(1).map((account) => ({ account, error: "Offline" }));
  capture.refreshAccounts.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(MessagesPanel, { accounts, provider: "slack", sourceRow: null })),
    );
    expect(container.textContent).toContain("Could not refresh 2 accounts.");
    const retries = [...container.querySelectorAll("button")].filter(
      (control) => control.textContent?.trim() === "Try again",
    );
    expect(retries).toHaveLength(1);
    await act(async () => retries[0].click());
    expect(capture.refreshAccounts).toHaveBeenCalledExactlyOnceWith(["first", "second"]);
  } finally {
    await act(async () => root.unmount());
    capture.failures = [];
    vi.unstubAllGlobals();
  }
});

it("shows a Discord partial-refresh warning alongside healthy rows, retries only that account, and clears on full success", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts: MessagingAccount[] = [
    {
      id: "discord-1",
      provider: "discord",
      label: "Guild bot",
      identity: "bot",
      config: {},
      connected: true,
      updatedAt: 1,
      createdAt: 1,
    },
    {
      id: "discord-2",
      provider: "discord",
      label: "Ops bot",
      identity: "ops",
      config: {},
      connected: true,
      updatedAt: 1,
      createdAt: 1,
    },
  ];
  capture.failures = [
    {
      account: accounts[0],
      error: "1 channel could not be loaded. Discord is rate limiting requests.",
      partial: true,
    },
  ];
  capture.refreshAccounts.mockClear();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(MessagesPanel, { accounts, provider: "discord", sourceRow: null })),
    );
    expect(container.textContent).toContain("Could not refresh Guild bot.");
    const details = container.querySelector<HTMLButtonElement>('button[aria-label^="Details"]')!;
    await act(async () => details.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "1 channel could not be loaded. Discord is rate limiting requests.",
    );
    const retry = [...container.querySelectorAll("button")].find(
      (control) => control.textContent?.trim() === "Try again",
    )!;
    await act(async () => retry.click());
    expect(capture.refreshAccounts).toHaveBeenCalledExactlyOnceWith(["discord-1"]);

    capture.failures = [];
    await act(async () =>
      root.render(createElement(MessagesPanel, { accounts, provider: "discord", sourceRow: null })),
    );
    expect(container.textContent).not.toContain("Could not refresh Guild bot.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    capture.failures = [];
    vi.unstubAllGlobals();
  }
});

it.each([
  {
    provider: "email" as const,
    title: "Could not load mail.",
    error: "Incoming mail (IMAP): The mail server rejected the sign-in (535).",
  },
  {
    provider: "discord" as const,
    title: "Could not load Discord conversations.",
    error: "Discord rejected the bot token. Reset the token under Bot in the Developer Portal.",
  },
  {
    provider: "teams" as const,
    title: "Could not load Microsoft Teams conversations.",
    error: "Microsoft sign-in expired. Reconnect this account.",
  },
])(
  "surfaces details, targeted retry and provider-specific Settings on full failure for $provider",
  async ({ provider, title, error }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const account: MessagingAccount = {
      id: `${provider}-auth`,
      provider,
      label: `${provider} account`,
      identity: `${provider}@example.com`,
      config: {},
      connected: true,
      updatedAt: 1,
      createdAt: 1,
    };
    capture.threads = [];
    capture.failures = [{ account, error }];
    capture.refreshAccounts.mockClear();
    const opened: unknown[] = [];
    const onOpen = (event: Event) => opened.push((event as CustomEvent<unknown>).detail);
    window.addEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          createElement(MessagesPanel, { accounts: [account], provider, sourceRow: null }),
        ),
      );
      expect(container.textContent).toContain(title);
      const details = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (control) => control.textContent?.trim() === "Show details",
      );
      if (details) await act(async () => details.click());
      expect(container.textContent).toContain(error);
      const settings = [...container.querySelectorAll("button")].find(
        (control) => control.textContent?.trim() === "Open settings",
      )!;
      await act(async () => settings.click());
      expect(opened).toEqual([provider]);
      const retry = [...container.querySelectorAll("button")].find(
        (control) => control.textContent?.trim() === "Try again",
      )!;
      await act(async () => retry.click());
      expect(capture.refreshAccounts).toHaveBeenCalledExactlyOnceWith([account.id]);
    } finally {
      window.removeEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
      await act(async () => root.unmount());
      container.remove();
      capture.threads = null;
      capture.failures = [];
      vi.unstubAllGlobals();
    }
  },
);

it("offers provider Settings on partial non-Slack auth failures alongside healthy accounts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts: MessagingAccount[] = [
    {
      id: "mail-ok",
      provider: "email",
      label: "Personal",
      identity: "personal@example.com",
      config: {},
      connected: true,
      updatedAt: 1,
      createdAt: 1,
    },
    {
      id: "mail-bad",
      provider: "email",
      label: "Work",
      identity: "work@example.com",
      config: {},
      connected: true,
      updatedAt: 1,
      createdAt: 1,
    },
  ];
  capture.threads = [
    {
      id: "e:1",
      accountId: "mail-ok",
      provider: "email",
      title: "Hello",
      participants: ["Ada"],
      preview: "Hi",
      updatedAt: 10,
      unread: false,
    },
  ];
  capture.failures = [
    {
      account: accounts[1],
      error: "Google sign-in expired. Reconnect this account.",
    },
  ];
  capture.refreshAccounts.mockClear();
  const opened: unknown[] = [];
  const onOpen = (event: Event) => opened.push((event as CustomEvent<unknown>).detail);
  window.addEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(MessagesPanel, { accounts, provider: "email", sourceRow: null })),
    );
    expect(container.textContent).toContain("Could not refresh Work.");
    const settings = [...container.querySelectorAll("button")].find(
      (control) => control.textContent?.trim() === "Open settings",
    )!;
    await act(async () => settings.click());
    expect(opened).toEqual(["email"]);
    const retry = [...container.querySelectorAll("button")].find(
      (control) => control.textContent?.trim() === "Try again",
    )!;
    await act(async () => retry.click());
    expect(capture.refreshAccounts).toHaveBeenCalledExactlyOnceWith(["mail-bad"]);
  } finally {
    window.removeEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    await act(async () => root.unmount());
    container.remove();
    capture.threads = null;
    capture.failures = [];
    vi.unstubAllGlobals();
  }
});

it("keeps the search per service, names the one that is not connected and opens its settings", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts = (["email", "slack"] as const).map((provider): MessagingAccount => ({
    id: provider,
    provider,
    label: provider,
    identity: provider,
    config: {},
    connected: provider === "slack",
    updatedAt: 1,
    createdAt: 1,
  }));
  const opened: unknown[] = [];
  const onOpen = (event: Event) => opened.push((event as CustomEvent<unknown>).detail);
  window.addEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (provider: "email" | "slack") =>
    act(async () =>
      root.render(createElement(MessagesPanel, { accounts, provider, sourceRow: null })),
    );
  const search = () => container.querySelector<HTMLInputElement>("input")!;
  try {
    await show("slack");
    expect(container.textContent).not.toContain("account connected");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search(),
        "shop",
      );
      search().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await show("email");
    expect(search().value).toBe("");
    expect(container.textContent).toContain("No mail account connected");
    const settings = [...container.querySelectorAll("button")].find(
      (control) => control.textContent?.trim() === "Open settings",
    )!;
    await act(async () => settings.click());
    expect(opened).toEqual(["email"]);
    await show("slack");
    expect(search().value).toBe("shop");
  } finally {
    window.removeEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("never filters a service by the other one's search, not even for one render", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const accounts = (["email", "slack"] as const).map((provider): MessagingAccount => ({
    id: provider,
    provider,
    label: provider,
    identity: provider,
    config: {},
    connected: true,
    updatedAt: 1,
    createdAt: 1,
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  let commits: string[] = [];
  // A new ref callback runs in every commit of the panel, after its DOM changed.
  const show = (provider: "email" | "slack") =>
    act(async () =>
      root.render(
        createElement(MessagesPanel, {
          accounts,
          provider,
          sourceRow: createElement("span", {
            ref: (node: HTMLSpanElement | null) => {
              if (node) commits.push(container.textContent ?? "");
            },
          }),
        }),
      ),
    );
  try {
    await show("slack");
    const search = container.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "nothing matches",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("No conversations match these filters.");
    commits = [];
    await show("email");
    expect(commits.length).toBeGreaterThan(0);
    for (const text of commits) expect(text).not.toContain("No conversations");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the reader's scroll position on arrival and jumps only when asked", async () => {
  const { MessageThreadView } =
    await vi.importActual<typeof import("./MessageThreadView")>("./MessageThreadView");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const message = (id: string): ThreadMessage => ({
    id,
    threadId: "a",
    author: "Agent",
    body: id,
    at: 1,
    outbound: false,
    attachments: [],
  });
  const render = () =>
    act(async () =>
      root.render(
        createElement(MessageThreadView, {
          thread: threads[0],
          account: undefined,
          onSent: vi.fn(),
        }),
      ),
    );
  capture.messages = [message("first")];
  try {
    await render();
    const scroller = container.querySelector<HTMLDivElement>('div[tabindex="-1"]')!;
    Object.defineProperties(scroller, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 1000 },
    });
    await act(async () => {
      scroller.scrollTop = 150;
      scroller.dispatchEvent(new Event("scroll"));
    });
    capture.messages = [...capture.messages, message("latest")];
    await render();
    expect(scroller.scrollTop).toBe(150);
    const jump = [...container.querySelectorAll("button")].find(
      (control) => control.textContent?.trim() === "Jump to latest",
    )!;
    await act(async () => jump.click());
    expect(scroller.scrollTop).toBe(scroller.scrollHeight);
    expect(document.activeElement).toBe(scroller);
    expect(container.textContent).not.toContain("Jump to latest");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    capture.messages = [];
    vi.unstubAllGlobals();
  }
});

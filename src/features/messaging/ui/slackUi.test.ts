// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_MESSAGING_SETTINGS_EVENT } from "../model/messagingSettings";
import type { MessageThread, MessagingAccount, ThreadMessage } from "../model/messagingTypes";
import { resetReplyDraftsForTests, replyDraftKey, writeReplyDraftBody } from "../model/replyDrafts";
import { MailComposer } from "./MailComposer";
import { MessageReplyComposer } from "./MessageReplyComposer";
import { MessageThreadList } from "./MessageThreadList";
import { MessageThreadView } from "./MessageThreadView";
import { MessagesPanel } from "./MessagesPanel";
import {
  classifySlackConversation,
  filterSlackThreads,
  groupSlackThreads,
  isSlackSetupError,
  orderSlackThreads,
  slackActiveParticipants,
  slackDisplayParticipants,
  slackPreviewText,
} from "./slackPresentation";
import { createThreadMessageProjection } from "./threadMessageItems";

const hookState = vi.hoisted(() => ({
  threads: [] as MessageThread[],
  failures: [] as { account: MessagingAccount; error: string }[],
  loading: false,
  loaded: true,
  refresh: vi.fn(),
  refreshAccounts: vi.fn(),
  lastAccountId: null as string | null,
  messages: null as ThreadMessage[] | null,
  threadError: null as string | null,
  threadLoading: false,
  reloadThread: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../hooks/useMessageThreads", () => ({
  useMessageThreads: (
    _accounts: MessagingAccount[],
    _provider: string,
    _active: boolean,
    accountId: string | null = null,
  ) => {
    hookState.lastAccountId = accountId;
    return {
      threads: accountId
        ? hookState.threads.filter((thread) => thread.accountId === accountId)
        : hookState.threads,
      failures: accountId
        ? hookState.failures.filter(({ account }) => account.id === accountId)
        : hookState.failures,
      loading: hookState.loading,
      loaded: hookState.loaded,
      refresh: hookState.refresh,
      refreshAccounts: hookState.refreshAccounts,
      patchThread: () => {},
    };
  },
}));
vi.mock("../hooks/useThreadMessages", () => ({
  useThreadMessages: () => ({
    messages: hookState.messages,
    error: hookState.threadError,
    loading: hookState.threadLoading,
    reload: hookState.reloadThread,
    append: () => {},
    hasEarlier: false,
    loadingEarlier: false,
    earlierError: null,
    loadEarlier: () => {},
  }),
}));
vi.mock("../hooks/useWindowActive", () => ({ useWindowActive: () => true }));
vi.mock("../../../shared/hooks/useDragResize", () => ({
  useDragResize: () => ({ setPaneRef: () => {}, sashProps: {} }),
}));

const slackAccount = (overrides: Partial<MessagingAccount> = {}): MessagingAccount => ({
  id: "slack-acme",
  provider: "slack",
  label: "Acme",
  identity: "Acme Corp (ada)",
  config: {},
  connected: true,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const slackThread = (overrides: Partial<MessageThread> = {}): MessageThread => ({
  id: "C01DESIGN1",
  accountId: "slack-acme",
  provider: "slack",
  title: "#design-reviews",
  participants: [],
  preview: "Pushed the updated layout",
  updatedAt: 1_700_000_000_000,
  unread: false,
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  sessionStorage.clear();
  resetReplyDraftsForTests();
  vi.mocked(invoke).mockReset();
  hookState.threads = [];
  hookState.failures = [];
  hookState.loading = false;
  hookState.loaded = true;
  hookState.lastAccountId = null;
  hookState.messages = [];
  hookState.threadError = null;
  hookState.threadLoading = false;
  hookState.refresh.mockReset();
  hookState.refreshAccounts.mockReset();
  hookState.reloadThread.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("slackPresentation", () => {
  it("classifies channels, 1:1 DMs and group DMs even when native participants are empty", () => {
    expect(classifySlackConversation(slackThread({ title: "#general", id: "C01GENERAL" }))).toBe(
      "channel",
    );
    expect(
      classifySlackConversation(slackThread({ title: "Conversation", id: "C01FALLBACK" })),
    ).toBe("channel");
    expect(
      classifySlackConversation(
        slackThread({ title: "Kenji Watanabe", id: "D01KENJI11", participants: [] }),
      ),
    ).toBe("dm");
    expect(
      classifySlackConversation(
        slackThread({ title: "ana, bora, cem", id: "G01MPDM111", participants: [] }),
      ),
    ).toBe("group_dm");
    expect(
      classifySlackConversation(
        slackThread({ title: "Group message", id: "G01MPDM222", participants: [] }),
      ),
    ).toBe("group_dm");
  });

  it("drops duplicate DM names and derives active senders from loaded messages", () => {
    expect(
      slackDisplayParticipants({ title: "Kenji Watanabe", participants: ["Kenji Watanabe"] }),
    ).toEqual([]);
    expect(slackDisplayParticipants({ title: "ana, bora", participants: ["ana", "bora"] })).toEqual(
      [],
    );
    expect(
      slackDisplayParticipants({
        title: "#design-reviews",
        participants: ["Lena", "Marco", "Lena"],
      }),
    ).toEqual(["Lena", "Marco"]);

    const derived = slackActiveParticipants({ title: "#design-reviews", participants: [] }, [
      {
        id: "1",
        threadId: "c1",
        author: "Lena",
        body: "a",
        at: 1,
        outbound: false,
        attachments: [],
      },
      { id: "2", threadId: "c1", author: "Me", body: "b", at: 2, outbound: true, attachments: [] },
      {
        id: "3",
        threadId: "c1",
        author: "Marco",
        body: "c",
        at: 3,
        outbound: false,
        attachments: [],
      },
      {
        id: "4",
        threadId: "c1",
        author: "Lena",
        body: "d",
        at: 4,
        outbound: false,
        attachments: [],
      },
    ]);
    expect(derived).toEqual(["Lena", "Marco"]);
  });

  it("cleans Slack link tokens in previews and filters by workspace, scope and bare channel name", () => {
    const channel = slackThread({
      id: "C01DESIGN1",
      accountId: "slack-acme",
      title: "#design-reviews",
      preview: "Check <https://example.com/spec>",
    });
    const dm = slackThread({
      id: "D01KENJI11",
      accountId: "slack-ops",
      title: "Kenji Watanabe",
      preview: "Ready for standup",
    });
    expect(slackPreviewText(channel)).toBe("Check https://example.com/spec");

    const accounts = [
      slackAccount({ id: "slack-acme", label: "Acme", identity: "Acme Corp" }),
      slackAccount({ id: "slack-ops", label: "Ops", identity: "Ops Team" }),
    ];
    expect(
      filterSlackThreads([channel, dm], { hiddenAccountIds: [] }, "ops standup", "all", accounts),
    ).toEqual([dm]);
    expect(
      filterSlackThreads([channel, dm], { hiddenAccountIds: [] }, "design", "channels", accounts),
    ).toEqual([channel]);
    expect(
      filterSlackThreads([channel, dm], { hiddenAccountIds: [] }, "", "dms", accounts),
    ).toEqual([dm]);
    expect(groupSlackThreads([dm, channel], "all").map((e) => e.kind)).toEqual([
      "section",
      "thread",
      "section",
      "thread",
    ]);
    expect(orderSlackThreads([dm, channel], "all")).toEqual([channel, dm]);
    expect(isSlackSetupError("Slack sign-in expired. Reconnect this account.")).toBe(true);
    expect(isSlackSetupError("Network timeout")).toBe(false);
  });
});

describe("Slack UI components", () => {
  it("groups Channels and Direct messages in MessageThreadList and shows clean fallbacks", async () => {
    const channel = slackThread({
      id: "C01DESIGN1",
      title: "#design-reviews",
      preview: "",
      updatedAt: 0,
      participants: [],
    });
    const dm = slackThread({
      id: "D01KENJI11",
      title: "Kenji Watanabe",
      participants: ["Kenji Watanabe"],
      preview: "See you at 10",
    });
    await act(async () =>
      root.render(
        createElement(MessageThreadList, {
          threads: [channel, dm],
          selectedKey: null,
          stateKey: "slack-list-test",
          accountLabels: new Map([["slack-acme", "Acme"]]),
          slackScope: "all",
          onSelect: () => {},
        }),
      ),
    );
    expect(container.textContent).toContain("Channels");
    expect(container.textContent).toContain("Direct messages");
    expect(container.textContent).toContain("No messages yet");
    const dmButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.getAttribute("aria-label")?.includes("Kenji Watanabe"),
    )!;
    expect(dmButton.getAttribute("aria-label")).toContain("Direct message");
    // DM title should not be duplicated as a participant line.
    expect(dmButton.textContent?.match(/Kenji Watanabe/g)).toHaveLength(1);
    expect(dmButton.textContent).toContain("Acme");
  });

  it("supports workspace selector, Channels/DMs filter and recovery states in MessagesPanel without loading popovers", async () => {
    const acme = slackAccount({ id: "slack-acme", label: "Acme", identity: "Acme Corp" });
    const ops = slackAccount({ id: "slack-ops", label: "Ops", identity: "Ops Team" });
    hookState.threads = [
      slackThread({ id: "C01DESIGN1", accountId: acme.id, title: "#design-reviews" }),
      slackThread({ id: "D01KENJI11", accountId: ops.id, title: "Kenji Watanabe" }),
    ];
    hookState.messages = [
      {
        id: "m1",
        threadId: "C01DESIGN1",
        author: "Lena Fischer",
        body: "Looks good",
        at: 1_700_000_000_000,
        outbound: false,
        attachments: [],
      },
    ];

    await act(async () =>
      root.render(
        createElement(MessagesPanel, {
          accounts: [acme, ops],
          provider: "slack",
          sourceRow: null,
        }),
      ),
    );

    // Multi-workspace selector is present and scopes useMessageThreads.
    const workspaceTrigger = [...container.querySelectorAll("button")].find((btn) =>
      btn.getAttribute("aria-label")?.startsWith("Workspace:"),
    )!;
    expect(workspaceTrigger).toBeDefined();
    expect(workspaceTrigger.getAttribute("aria-label")).toBe("Workspace: All workspaces");
    await act(async () => workspaceTrigger.click());
    const opsOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((opt) =>
      opt.textContent?.includes("Ops"),
    )!;
    await act(async () => opsOption.click());
    expect(hookState.lastAccountId).toBe("slack-ops");

    // Switch to Channels in a workspace that only has a DM -> shows tailored filtered empty state.
    const channelsRadio = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Channels",
    )!;
    await act(async () => channelsRadio.click());
    expect(container.textContent).toContain("No channels in this workspace view.");
    const clearBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Clear filters",
    )!;
    await act(async () => clearBtn.click());
    expect(container.textContent).toContain("Kenji Watanabe");

    // Loading state renders inline skeleton with no loading dialog/popover.
    hookState.threads = [];
    hookState.loaded = false;
    hookState.loading = true;
    await act(async () =>
      root.render(
        createElement(MessagesPanel, {
          accounts: [acme],
          provider: "slack",
          sourceRow: null,
        }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // All-failed Slack state shows error title, retry and Open settings.
    hookState.loaded = true;
    hookState.loading = false;
    hookState.failures = [
      { account: acme, error: "Slack sign-in expired. Reconnect this account." },
    ];
    await act(async () =>
      root.render(
        createElement(MessagesPanel, {
          accounts: [acme],
          provider: "slack",
          sourceRow: null,
        }),
      ),
    );
    expect(container.textContent).toContain("Could not load Slack conversations.");
    expect(container.textContent).toContain("Open settings");
    expect(container.textContent).toContain("Try again");
  });

  it("shows Slack sender context, disconnected recovery and accessible composer hints", async () => {
    const opened: unknown[] = [];
    const onOpen = (event: Event) => opened.push((event as CustomEvent<unknown>).detail);
    window.addEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    try {
      const channel = slackThread({ id: "C01DESIGN1", title: "#design-reviews", participants: [] });
      const disconnected = slackAccount({ connected: false });
      hookState.messages = [
        {
          id: "m1",
          threadId: channel.id,
          author: "Lena Fischer",
          body: "",
          at: 1_700_000_000_000,
          outbound: false,
          attachments: [{ name: "mockup.png", size: 2048 }],
        },
      ];

      // Attachment-only Slack message gets a caption instead of an empty bubble.
      const [item] = createThreadMessageProjection()(
        hookState.messages,
        () => {},
        "en",
        "timeline",
      );
      expect(item.body).not.toBeNull();

      await act(async () =>
        root.render(
          createElement(MessageThreadView, {
            thread: channel,
            account: disconnected,
            onSent: () => {},
          }),
        ),
      );
      expect(container.textContent).toContain("Channel");
      expect(container.textContent).toContain("Lena Fischer");
      expect(container.textContent).toContain("This Slack workspace is not connected.");
      const textarea = container.querySelector("textarea")!;
      expect(textarea.getAttribute("aria-label")).toBe("Message #design-reviews");
      expect(textarea.disabled).toBe(true);

      const settingsBtn = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Open settings",
      )!;
      await act(async () => settingsBtn.click());
      expect(opened).toEqual(["slack"]);

      // Connected Slack composer exposes accessible label, shortcut hint and setup recovery on error.
      const onOpenSettings = vi.fn();
      writeReplyDraftBody(replyDraftKey(channel.accountId, channel.id), "Ship it");
      vi.mocked(invoke).mockRejectedValueOnce(
        new Error("Slack sign-in expired. Reconnect this account."),
      );
      await act(async () =>
        root.render(
          createElement(MessageReplyComposer, {
            thread: channel,
            replyAddress: null,
            accountConnected: true,
            onOpenSettings,
            onSent: () => {},
          }),
        ),
      );
      const activeField = container.querySelector("textarea")!;
      expect(activeField.getAttribute("aria-label")).toBe("Message #design-reviews");
      expect(activeField.getAttribute("aria-describedby")).toBeTruthy();
      expect(
        [...container.querySelectorAll('[role="listitem"]')].map((node) => node.textContent),
      ).toEqual(expect.arrayContaining(["Enter to send", "Shift+Enter for new line"]));

      await act(async () => {
        activeField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(container.textContent).toContain("The reply was not sent.");
      const composerSettings = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Open settings",
      )!;
      await act(async () => composerSettings.click());
      expect(onOpenSettings).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    }
  });

  it("provides provider-specific Settings recovery and retained drafts for Discord, Teams and Mail auth errors", async () => {
    const opened: unknown[] = [];
    const onOpen = (event: Event) => opened.push((event as CustomEvent<unknown>).detail);
    window.addEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    try {
      const teamsAccount: MessagingAccount = {
        id: "teams-1",
        provider: "teams",
        label: "Contoso",
        identity: "ada@contoso.com",
        config: {},
        connected: true,
        createdAt: 1,
        updatedAt: 1,
      };
      const teamsThread: MessageThread = {
        id: "19:abc@thread.v2",
        accountId: "teams-1",
        provider: "teams",
        title: "Design sync",
        participants: ["Bob"],
        preview: "",
        updatedAt: 1,
        unread: false,
      };

      // Thread load setup error opens Teams settings.
      hookState.messages = null;
      hookState.threadError = "Microsoft sign-in expired. Reconnect this account.";
      await act(async () =>
        root.render(
          createElement(MessageThreadView, {
            thread: teamsThread,
            account: teamsAccount,
            onSent: () => {},
          }),
        ),
      );
      const threadSettings = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Open settings",
      )!;
      await act(async () => threadSettings.click());
      expect(opened).toEqual(["teams"]);

      // Non-Slack disconnected composer uses neutral account wording instead of workspace.
      await act(async () =>
        root.render(
          createElement(MessageReplyComposer, {
            thread: teamsThread,
            replyAddress: null,
            accountConnected: false,
            onSent: () => {},
          }),
        ),
      );
      expect(container.querySelector("textarea")?.placeholder).toBe(
        "Reconnect this account in Settings to send messages.",
      );

      // Discord reply setup error keeps draft and opens Discord settings.
      const discordThread: MessageThread = {
        id: "112233445566778899",
        accountId: "discord-1",
        provider: "discord",
        title: "#ops",
        participants: [],
        preview: "",
        updatedAt: 1,
        unread: false,
      };
      writeReplyDraftBody(replyDraftKey(discordThread.accountId, discordThread.id), "Deploy done");
      vi.mocked(invoke).mockRejectedValueOnce(
        new Error(
          "The bot cannot post in channel 112233445566778899. Give it the Send Messages permission.",
        ),
      );
      const openDiscord = vi.fn();
      await act(async () =>
        root.render(
          createElement(MessageReplyComposer, {
            key: discordThread.id,
            thread: discordThread,
            replyAddress: null,
            accountConnected: true,
            onOpenSettings: openDiscord,
            onSent: () => {},
          }),
        ),
      );
      const field = container.querySelector("textarea")!;
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(field.value).toBe("Deploy done");
      const discordSettings = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Open settings",
      )!;
      await act(async () => discordSettings.click());
      expect(openDiscord).toHaveBeenCalledOnce();

      // Mail composer send auth error opens Email settings and keeps the draft.
      const mailAccount: MessagingAccount = {
        id: "mail-1",
        provider: "email",
        label: "Work",
        identity: "ada@example.com",
        config: {},
        connected: true,
        createdAt: 1,
        updatedAt: 1,
      };
      const mailThread: MessageThread = {
        id: "e:1",
        accountId: "mail-1",
        provider: "email",
        title: "Invoice",
        participants: ["billing@example.com"],
        preview: "",
        updatedAt: 1,
        unread: false,
      };
      writeReplyDraftBody(replyDraftKey(mailThread.accountId, mailThread.id), "Attached");
      vi.mocked(invoke).mockRejectedValueOnce(
        new Error("smtp.gmail.com does not support OAuth sign-in (XOAUTH2)."),
      );
      await act(async () =>
        root.render(
          createElement(MailComposer, {
            draftKey: replyDraftKey(mailThread.accountId, mailThread.id),
            route: { type: "reply", thread: mailThread, account: mailAccount },
            onSent: () => {},
          }),
        ),
      );
      const sendMailBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) => btn.textContent?.trim() === "Send",
      )!;
      await act(async () => {
        sendMailBtn.click();
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(container.textContent).toContain("The email was not sent.");
      const mailSettings = [...container.querySelectorAll("button")].find(
        (btn) => btn.textContent?.trim() === "Open settings",
      )!;
      await act(async () => mailSettings.click());
      expect(opened).toEqual(["teams", "email"]);
    } finally {
      hookState.threadError = null;
      window.removeEventListener(OPEN_MESSAGING_SETTINGS_EVENT, onOpen);
    }
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { MANAGED_MESSAGE_MAX_PAYLOAD_BYTES, runManagedMessage } from "./managedMessages";
import {
  inboxOperationWrites,
  isManagedMessageOperation,
  isMessageOperation,
  parseManagedMessageOperation,
  parseMessageOperation,
} from "../../inbox/model/remoteInbox";
import type { MessagingProvider } from "./messagingTypes";

const privacy = vi.hoisted(() => ({
  storageAvailable: true,
  lock: { lockedGroupIds: new Set<string>() },
  hiddenGroupIds: new Set<string>(),
}));
const enabled = vi.hoisted(() => new Set<string>(["email", "slack", "discord", "teams"]));
const purge = vi.hoisted(() => ({ generation: 0 }));

vi.mock("../../group-lock/public/projectLock", () => ({
  getGroupLockView: () => privacy,
}));
vi.mock("./messagingProviders", () => ({
  ALL_MESSAGING_PROVIDERS: ["email", "slack", "discord", "teams"],
  isMessagingProviderEnabled: (provider: string) => enabled.has(provider),
}));
vi.mock("./messagingCache", () => ({
  messagingPurgeGeneration: () => purge.generation,
}));

const providers: readonly MessagingProvider[] = ["email", "slack", "discord", "teams"];

describe("managed read-only message desktop executor", () => {
  beforeEach(() => {
    privacy.storageAvailable = true;
    privacy.lock.lockedGroupIds.clear();
    privacy.hiddenGroupIds.clear();
    enabled.clear();
    for (const provider of providers) enabled.add(provider);
    purge.generation = 0;
  });

  it.each(providers)(
    "supports read-only accounts, threads and messages for %s with strict provider scope",
    async (provider) => {
      const invoke = vi.fn(async (command: string) => {
        if (command === "messaging_list_accounts") {
          return [
            {
              id: `acct-${provider}`,
              provider,
              label: `Work ${provider}`,
              identity: `user@${provider}.test`,
              config: { imapHost: "secret-config" },
              connected: true,
              createdAt: 1,
              updatedAt: 42,
            },
            {
              id: `disconnected-${provider}`,
              provider,
              label: "Disconnected",
              identity: "off@example.test",
              config: {},
              connected: false,
              createdAt: 1,
              updatedAt: 42,
            },
            {
              id: "acct-other",
              provider: provider === "email" ? "slack" : "email",
              label: "Other service",
              identity: "other@example.test",
              config: {},
              connected: true,
              createdAt: 1,
              updatedAt: 42,
            },
          ];
        }
        if (command === "messaging_list_threads") {
          return [
            {
              id: "thread-1",
              accountId: `acct-${provider}`,
              provider,
              title: "Release notes",
              participants: ["Ada", "Grace"],
              preview: "Ready to ship",
              updatedAt: 100,
              unread: true,
              url: "https://private.invalid/thread-1",
            },
            {
              id: "thread-foreign-account",
              accountId: "acct-other",
              provider,
              title: "Leaked",
              participants: [],
              preview: "secret",
              updatedAt: 99,
              unread: false,
            },
          ];
        }
        if (command === "messaging_thread_messages") {
          return {
            messages: [
              {
                id: "m-1",
                threadId: "thread-1",
                author: "Ada",
                authorAddress: "ada@example.test",
                body: "Hello team",
                emailContent: {
                  html: "<p>secret-html</p>",
                  inlineImages: [{ contentId: "cid1", dataUrl: "data:image/png;base64,secret" }],
                },
                at: 1000,
                outbound: false,
                attachments: [{ name: "report.pdf", size: 512, data: "raw-bytes" }],
              },
              {
                id: "m-foreign",
                threadId: "thread-other",
                author: "Eve",
                body: "cross-thread-secret",
                at: 1001,
                outbound: false,
                attachments: [],
              },
            ],
            earlier: "cursor-next",
          };
        }
        throw new Error(`unexpected command ${command}`);
      });

      const accounts = await runManagedMessage(
        { action: "message-managed-accounts", provider },
        invoke,
      );
      expect(accounts).toEqual({
        items: [
          {
            id: `acct-${provider}`,
            provider,
            label: `Work ${provider}`,
            identity: `user@${provider}.test`,
            accountRevision: 42,
          },
        ],
        truncated: false,
      });
      expect(JSON.stringify(accounts)).not.toContain("secret-config");

      const threads = await runManagedMessage(
        {
          action: "message-managed-threads",
          provider,
          accountId: `acct-${provider}`,
          accountRevision: 42,
          limit: 10,
        },
        invoke,
      );
      expect(threads).toEqual({
        items: [
          {
            id: "thread-1",
            accountId: `acct-${provider}`,
            provider,
            title: "Release notes",
            participants: ["Ada", "Grace"],
            preview: "Ready to ship",
            updatedAt: 100,
            unread: true,
          },
        ],
        truncated: false,
      });
      expect(JSON.stringify(threads)).not.toContain("private.invalid");
      expect(invoke).toHaveBeenCalledWith("messaging_list_threads", {
        accountId: `acct-${provider}`,
        accountRevision: 42,
        limit: 10,
      });

      const page = await runManagedMessage(
        {
          action: "message-managed-messages",
          provider,
          accountId: `acct-${provider}`,
          accountRevision: 42,
          threadId: "thread-1",
          before: "cursor-0",
          limit: 10,
        },
        invoke,
      );
      expect(page).toEqual({
        items: [
          {
            id: "m-1",
            threadId: "thread-1",
            author: "Ada",
            authorAddress: "ada@example.test",
            at: 1000,
            body: "Hello team",
            outbound: false,
            attachments: [{ name: "report.pdf", size: 512 }],
          },
        ],
        earlier: "cursor-next",
        truncated: false,
      });
      expect(JSON.stringify(page)).not.toMatch(/secret-html|raw-bytes|cross-thread-secret/);
      expect(invoke).toHaveBeenCalledWith("messaging_thread_messages", {
        accountId: `acct-${provider}`,
        accountRevision: 42,
        threadId: "thread-1",
        before: "cursor-0",
      });
    },
  );

  it("enforces group locks, hidden groups, unreadable privacy storage, purge fences and expiry", async () => {
    const account = {
      id: "acct-1",
      provider: "email",
      label: "Mail",
      identity: "a@b.test",
      connected: true,
      createdAt: 1,
      updatedAt: 5,
      config: {},
    };
    const op = {
      action: "message-managed-messages",
      provider: "email",
      accountId: "acct-1",
      accountRevision: 5,
      threadId: "t-1",
    } as const;

    const invoke = vi.fn(async () => [account]);

    privacy.lock.lockedGroupIds.add("private-group");
    await expect(runManagedMessage(op, invoke)).rejects.toThrow(/Unlock/);
    expect(invoke).not.toHaveBeenCalled();

    privacy.lock.lockedGroupIds.clear();
    privacy.hiddenGroupIds.add("hidden-group");
    await expect(runManagedMessage(op, invoke)).rejects.toThrow(/Unlock/);

    privacy.hiddenGroupIds.clear();
    privacy.storageAvailable = false;
    await expect(runManagedMessage(op, invoke)).rejects.toThrow(/Unlock/);

    privacy.storageAvailable = true;
    await expect(runManagedMessage(op, invoke, Date.now() - 1)).rejects.toThrow(/expired/);

    // Lock engaged mid-read discards the fetched messages.
    const midReadInvoke = vi.fn(async (command: string) => {
      if (command === "messaging_list_accounts") return [account];
      privacy.lock.lockedGroupIds.add("locked-mid-read");
      return {
        messages: [
          {
            id: "m1",
            threadId: "t-1",
            author: "A",
            body: "secret",
            at: 1,
            outbound: false,
            attachments: [],
          },
        ],
      };
    });
    await expect(runManagedMessage(op, midReadInvoke)).rejects.toThrow(/Unlock/);

    // Purge generation advancing mid-read also discards the fetched messages.
    privacy.lock.lockedGroupIds.clear();
    const purgeInvoke = vi.fn(async (command: string) => {
      if (command === "messaging_list_accounts") return [account];
      purge.generation += 1;
      return {
        messages: [
          {
            id: "m1",
            threadId: "t-1",
            author: "A",
            body: "secret",
            at: 1,
            outbound: false,
            attachments: [],
          },
        ],
      };
    });
    await expect(runManagedMessage(op, purgeInvoke)).rejects.toThrow(/Unlock/);
  });

  it("rejects disabled providers, cross-provider accounts and stale account revisions", async () => {
    const invoke = vi.fn(async () => [
      {
        id: "acct-slack",
        provider: "slack",
        label: "Slack",
        identity: "Team",
        connected: true,
        createdAt: 1,
        updatedAt: 9,
        config: {},
      },
    ]);

    enabled.delete("discord");
    await expect(
      runManagedMessage({ action: "message-managed-accounts", provider: "discord" }, invoke),
    ).rejects.toThrow(/disabled/);
    expect(invoke).not.toHaveBeenCalled();

    // Slack account cannot be read through email scope.
    await expect(
      runManagedMessage(
        {
          action: "message-managed-threads",
          provider: "email",
          accountId: "acct-slack",
          accountRevision: 9,
        },
        invoke,
      ),
    ).rejects.toThrow(/Account unavailable/);

    // Stale account revision is rejected before touching threads.
    await expect(
      runManagedMessage(
        {
          action: "message-managed-threads",
          provider: "slack",
          accountId: "acct-slack",
          accountRevision: 8,
        },
        invoke,
      ),
    ).rejects.toThrow(/Account unavailable/);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("bounds large message pages to newest entries and stays within the 64 KB budget", async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === "messaging_list_accounts") {
        return [
          {
            id: "acct-1",
            provider: "teams",
            label: "Teams",
            identity: "org",
            connected: true,
            createdAt: 1,
            updatedAt: 3,
            config: {},
          },
        ];
      }
      return {
        messages: Array.from({ length: 40 }, (_, index) => ({
          id: `m-${index}`,
          threadId: "chat-1",
          author: "A".repeat(250),
          body: `msg-${index}-` + "x".repeat(5_000),
          at: index,
          outbound: false,
          attachments: Array.from({ length: 25 }, (__, a) => ({
            name: `file-${a}-` + "n".repeat(300),
            size: a,
          })),
        })),
        earlier: "older-page",
      };
    });

    const page = (await runManagedMessage(
      {
        action: "message-managed-messages",
        provider: "teams",
        accountId: "acct-1",
        accountRevision: 3,
        threadId: "chat-1",
        limit: 50,
      },
      invoke,
    )) as {
      items: { id: string; body: string; attachments: unknown[] }[];
      truncated: boolean;
      earlier?: string;
    };

    expect(page.truncated).toBe(true);
    expect(page.earlier).toBe("older-page");
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.at(-1)?.id).toBe("m-39");
    expect(page.items[0]!.attachments.length).toBeLessThanOrEqual(20);
    expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThanOrEqual(
      MANAGED_MESSAGE_MAX_PAYLOAD_BYTES,
    );
  });

  it("keeps managed message operations isolated from mobile RPC and strictly read-only", () => {
    const op = parseManagedMessageOperation({
      action: "message-managed-messages",
      provider: "discord",
      accountId: "a1",
      accountRevision: 3,
      threadId: "c1",
      limit: 15,
    });
    expect(isMessageOperation(op)).toBe(true);
    expect(isManagedMessageOperation(op)).toBe(true);
    expect(inboxOperationWrites(op)).toBe(false);

    // Mobile parser rejects managed actions.
    expect(() =>
      parseMessageOperation({ action: "message-managed-accounts", provider: "email" }),
    ).toThrow();
    // Managed parser rejects send/reply actions and invalid inputs.
    for (const invalid of [
      {
        action: "message-reply",
        provider: "email",
        accountId: "a",
        accountRevision: 1,
        threadId: "t",
        body: "hi",
      },
      { action: "message-managed-accounts", provider: "github" },
      {
        action: "message-managed-threads",
        provider: "email",
        accountId: "a\nb",
        accountRevision: 1,
      },
      { action: "message-managed-threads", provider: "email", accountId: "a", accountRevision: 0 },
      {
        action: "message-managed-threads",
        provider: "email",
        accountId: "a",
        accountRevision: 1,
        limit: 51,
      },
      {
        action: "message-managed-messages",
        provider: "email",
        accountId: "a",
        accountRevision: 1,
        threadId: "t\0",
      },
    ]) {
      expect(() => parseManagedMessageOperation(invalid)).toThrow();
    }
  });
});

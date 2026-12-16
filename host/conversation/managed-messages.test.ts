import { afterEach, describe, expect, it, vi } from "vitest";
import { StoreDatabase } from "../store-db";
import { ProviderInboxBridge } from "../providers/provider-inbox";
import {
  managedDescription,
  managedRead,
  managedServers,
  type ManagedRequest,
} from "./managed-integrations";
import {
  formatManagedMessageApproval,
  managedMessageDescription,
  managedMessageDescriptions,
  managedMessageRead,
  type ManagedMessageApprover,
  type ManagedMessageTransport,
} from "./managed-messages";
import type {
  ManagedMessageOperation,
  ManagedMessageProvider,
} from "../../src/features/inbox/model/remoteInbox";

const databases: StoreDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

const messagingProviders: readonly ManagedMessageProvider[] = [
  "email",
  "slack",
  "discord",
  "teams",
];

function mockTransport(result: unknown): {
  transport: ManagedMessageTransport;
  request: ReturnType<typeof vi.fn>;
  poll: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn(async () => ({ id: "job-1", state: "completed" as const, result }));
  const poll = vi.fn(async () => ({ id: "job-1", state: "completed" as const, result }));
  return {
    transport: {
      request: request as ManagedMessageTransport["request"],
      result: poll as ManagedMessageTransport["result"],
    },
    request,
    poll,
  };
}

describe("managed read-only message MCP integration", () => {
  it("preserves unprompted status access and managedDescription/managedRead compatibility", async () => {
    const request: ManagedRequest = vi.fn(async (action) => ({
      state: "completed",
      result:
        action === "inbox.providers.connections"
          ? [
              { provider: "github", connected: true },
              { provider: "email", connected: true },
              { provider: "teams", connected: true },
            ]
          : { items: [] },
    }));

    // Default managedDescription keeps status for messaging and list for work integrations.
    expect(managedDescription("email").name).toBe("status");
    expect(managedDescription("github").name).toBe("list");
    expect(() => managedDescription("email", "list")).toThrow(/Unknown/);
    expect(() => managedDescription("email", "accounts")).toThrow(/Unknown/);

    // Existing status read works without approval.
    const status = await managedRead(request, "teams", "status", {}, "req-1", false, false);
    expect(status.structuredContent).toEqual({ items: [{ provider: "teams", connected: true }] });

    // managedServers preserves default 1-tool summary and expands when includeMessages is enabled.
    const defaultServers = await managedServers(request, undefined);
    expect(defaultServers.find((s) => s.name === "bycoda:email")?.toolCount).toBe(1);
    const expanded = await managedServers(request, undefined, undefined, { includeMessages: true });
    expect(expanded.find((s) => s.name === "bycoda:email")).toMatchObject({
      toolCount: 4,
      summary: expect.stringContaining("owner approval"),
    });
    expect(expanded.find((s) => s.name === "bycoda:github")?.toolCount).toBe(1);
  });

  it("describes only read-only accounts, threads and messages for email/slack/discord/teams and never send", () => {
    for (const provider of messagingProviders) {
      const tools = managedMessageDescriptions(provider);
      expect(tools.map((t) => t.name)).toEqual(["accounts", "threads", "messages"]);
      for (const tool of tools) {
        expect(tool.server).toBe(`bycoda:${provider}`);
        expect(tool.access).toBe("read");
        expect(tool.description).toMatch(/never sends/i);
        expect(tool.description).toMatch(/approval/i);
      }
      expect(managedMessageDescriptions(provider, "thread").map((t) => t.name)).toEqual([
        "threads",
        "messages",
      ]);
      for (const forbidden of ["status", "list", "comment", "reply", "send", "send_mail"]) {
        expect(managedMessageDescription(provider, forbidden)).toBeUndefined();
      }
    }
    expect(managedMessageDescriptions("github")).toEqual([]);
    expect(managedMessageDescription("jira", "accounts")).toBeUndefined();
  });

  it("requires explicit desktop approval BEFORE every private read with no automatic grants", async () => {
    const order: string[] = [];
    const { transport, request } = mockTransport({
      items: [
        {
          id: "a1",
          provider: "email",
          label: "Work",
          identity: "me@example.test",
          accountRevision: 7,
        },
      ],
      truncated: false,
    });
    request.mockImplementation(async () => {
      order.push("transport");
      return {
        id: "job-1",
        state: "completed",
        result: {
          items: [
            {
              id: "a1",
              provider: "email",
              label: "Work",
              identity: "me@example.test",
              accountRevision: 7,
            },
          ],
          truncated: false,
        },
      };
    });
    const approve = vi.fn<ManagedMessageApprover>(async () => {
      order.push("approve");
      return true;
    });

    await managedMessageRead(transport, approve, "email", "accounts", {});
    await managedMessageRead(transport, approve, "email", "accounts", {});

    // Approval happened before transport on EVERY single call (never memoized).
    expect(order).toEqual(["approve", "transport", "approve", "transport"]);
    expect(approve).toHaveBeenCalledTimes(2);
    // Each approved call minted a distinct job ID.
    expect(request.mock.calls[0]![1]).not.toBe(request.mock.calls[1]![1]);
  });

  it("fails closed without touching transport on denial, malformed approval, error or missing approver", async () => {
    const { transport, request } = mockTransport({ items: [], truncated: false });

    await expect(managedMessageRead(transport, undefined, "slack", "accounts", {})).rejects.toThrow(
      /approval is required/i,
    );

    for (const answer of [false, "true", null, undefined, new Error("Desktop offline")]) {
      const approve = vi.fn(async () => {
        if (answer instanceof Error) throw answer;
        return answer as boolean;
      });
      await expect(
        managedMessageRead(transport, approve, "slack", "accounts", {}),
      ).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects send/unknown tools and invalid inputs before bothering the owner", async () => {
    const { transport, request } = mockTransport({ items: [], truncated: false });
    const approve = vi.fn<ManagedMessageApprover>(async () => true);

    await expect(
      managedMessageRead(transport, approve, "email", "reply", { body: "hi" }),
    ).rejects.toThrow(/Unknown/);
    await expect(
      managedMessageRead(transport, approve, "email", "send", { body: "hi" }),
    ).rejects.toThrow(/Unknown/);
    await expect(
      managedMessageRead(transport, approve, "email", "threads", {
        accountId: "a1",
        accountRevision: 0,
      }),
    ).rejects.toThrow();
    await expect(
      managedMessageRead(transport, approve, "email", "threads", {
        accountId: "a1\nforged",
        accountRevision: 1,
      }),
    ).rejects.toThrow();
    await expect(
      managedMessageRead(transport, approve, "email", "accounts", { unexpected: true }),
    ).rejects.toThrow();
    expect(approve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("formats single-line scrubbed control-free approval previews within 2000 Unicode chars", () => {
    const operation: ManagedMessageOperation = {
      action: "message-managed-messages",
      provider: "slack",
      accountId: "acct-1",
      accountRevision: 3,
      threadId: "Bearer sk-live-secret0123456789 " + "👨‍👩‍👧‍👦".repeat(600),
      before: "cursor-" + "a".repeat(1500),
      limit: 10,
    };
    const preview = formatManagedMessageApproval("slack", "messages", operation);
    expect(preview.server).toBe("bycoda:slack");
    expect(preview.tool).toBe("messages");
    expect(preview.arguments).toContain('"access":"read-only"');
    expect(preview.arguments).not.toContain("sk-live-secret0123456789");
    expect(/\p{Cc}/u.test(preview.arguments)).toBe(false);
    expect([...preview.arguments].length).toBeLessThanOrEqual(2000);
  });

  it("enforces scope, strips unsafe fields and bounds payloads on the Host side", async () => {
    const { transport } = mockTransport({
      items: [
        {
          id: "m-1",
          threadId: "thread-1",
          author: "Ada",
          body: "hello " + "z".repeat(6000),
          at: 10,
          outbound: false,
          attachments: [{ name: "a.txt", size: 4, bytes: "never" }],
          emailContent: { html: "<b>never</b>" },
        },
        {
          id: "m-wrong-thread",
          threadId: "thread-2",
          author: "Eve",
          body: "leaked",
          at: 11,
          outbound: false,
          attachments: [],
        },
      ],
      truncated: false,
    });
    const approve = vi.fn<ManagedMessageApprover>(async () => true);

    const res = await managedMessageRead(transport, approve, "discord", "messages", {
      accountId: "a1",
      accountRevision: 2,
      threadId: "thread-1",
      limit: 10,
    });
    const structured = res.structuredContent as {
      items: { id: string; body: string }[];
      truncated: boolean;
    };
    expect(structured.items).toHaveLength(1);
    expect(structured.items[0]!.id).toBe("m-1");
    expect(structured.truncated).toBe(true);
    expect(JSON.stringify(structured)).not.toMatch(/leaked|never|<b>/);
  });

  it("enforces cancellation before, during and after approval and during polling, plus session revocation", async () => {
    const { transport, request, poll } = mockTransport({ items: [], truncated: false });

    // Pre-aborted signal never asks owner or calls transport.
    const preAborted = new AbortController();
    preAborted.abort(new Error("cancelled early"));
    const approve = vi.fn<ManagedMessageApprover>(async () => true);
    await expect(
      managedMessageRead(
        transport,
        approve,
        "teams",
        "accounts",
        {},
        { signal: preAborted.signal },
      ),
    ).rejects.toThrow(/cancelled early/);
    expect(approve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();

    // Abort while desktop approval prompt is open cancels immediately without calling transport.
    const duringApproval = new AbortController();
    const slowApprove = vi.fn<ManagedMessageApprover>(
      (_approval, signal) =>
        new Promise<boolean>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("prompt aborted")), {
            once: true,
          });
        }),
    );
    const pending = managedMessageRead(
      transport,
      slowApprove,
      "teams",
      "accounts",
      {},
      { signal: duringApproval.signal },
    );
    await vi.waitFor(() => expect(slowApprove).toHaveBeenCalledOnce());
    duringApproval.abort(new Error("user stopped"));
    await expect(pending).rejects.toThrow(/user stopped|prompt aborted/);
    expect(request).not.toHaveBeenCalled();

    // Revoked session authority right after approval blocks dispatch.
    let live = true;
    const revokingApprove = vi.fn<ManagedMessageApprover>(async () => {
      live = false;
      return true;
    });
    await expect(
      managedMessageRead(
        transport,
        revokingApprove,
        "teams",
        "accounts",
        {},
        {
          authorized: () => live,
        },
      ),
    ).rejects.toThrow(/Session authority revoked/);
    expect(request).not.toHaveBeenCalled();

    // Abort during polling stops promptly.
    live = true;
    const duringPoll = new AbortController();
    request.mockResolvedValueOnce({ id: "job-poll", state: "queued" });
    poll.mockImplementation(async () => {
      duringPoll.abort(new Error("poll cancelled"));
      return { id: "job-poll", state: "running" };
    });
    await expect(
      managedMessageRead(
        transport,
        approve,
        "teams",
        "accounts",
        {},
        {
          signal: duringPoll.signal,
          authorized: () => live,
        },
      ),
    ).rejects.toThrow(/poll cancelled/);
  });

  it("integrates with ProviderInboxBridge keeping private message text out of SQLite and local-desktop only", async () => {
    const db = new StoreDatabase(":memory:");
    databases.push(db);
    const bridge = new ProviderInboxBridge(db);
    const ownerHash = "session-owner";
    const beat = { version: 1, messaging: true };

    // Remote desktop beat (thisComputer = false) cannot handle managed messages.
    await bridge.beat("remote", "desktop", beat, false);
    const transport: ManagedMessageTransport = {
      request: (operation, requestId) => bridge.request(ownerHash, requestId, operation),
      result: (requestId) => bridge.result(ownerHash, requestId),
    };
    const approve = vi.fn<ManagedMessageApprover>(async () => true);

    await expect(managedMessageRead(transport, approve, "email", "accounts", {})).rejects.toThrow(
      /desktop/,
    );

    // Local desktop beat (thisComputer = true, messaging = true) receives and answers the job.
    await bridge.beat("local", "desktop", beat, true);
    const pending = managedMessageRead(transport, approve, "email", "messages", {
      accountId: "acct-1",
      accountRevision: 11,
      threadId: "thread-secret",
    });

    let jobId = "";
    let deliveredOp: unknown;
    await vi.waitFor(async () => {
      const { jobs } = await bridge.beat("local", "desktop", beat, true);
      expect(jobs).toHaveLength(1);
      jobId = jobs[0]!.id;
      deliveredOp = jobs[0]!.operation;
    });
    expect(deliveredOp).toEqual({
      action: "message-managed-messages",
      provider: "email",
      accountId: "acct-1",
      accountRevision: 11,
      threadId: "thread-secret",
    });

    const desktopPayload = {
      items: [
        {
          id: "msg-1",
          threadId: "thread-secret",
          author: "Alice",
          at: 1234,
          body: "private-body-never-in-sqlite",
          outbound: false,
          attachments: [],
        },
      ],
      truncated: false,
    };
    await bridge.beat(
      "local",
      "desktop",
      { ...beat, replies: [{ id: jobId, result: desktopPayload }] },
      true,
    );

    const output = await pending;
    expect(output.structuredContent).toEqual(desktopPayload);

    // Neither the thread ID nor private message text ever enters SQLite.
    const rows = await db.scope(
      async () => await db.prepare("SELECT * FROM remote_inbox_jobs").all(),
    );
    expect(JSON.stringify(rows)).not.toMatch(/thread-secret|private-body-never-in-sqlite/);

    // A second identical call generates a fresh job ID and executes live (never replaying an old receipt).
    const secondPending = managedMessageRead(transport, approve, "email", "messages", {
      accountId: "acct-1",
      accountRevision: 11,
      threadId: "thread-secret",
    });
    let secondJobId = "";
    await vi.waitFor(async () => {
      const { jobs } = await bridge.beat("local", "desktop", beat, true);
      expect(jobs).toHaveLength(1);
      secondJobId = jobs[0]!.id;
    });
    expect(secondJobId).not.toBe(jobId);
    // Simulate desktop group lock engaging before second call completes.
    await bridge.beat(
      "local",
      "desktop",
      {
        ...beat,
        replies: [
          { id: secondJobId, error: "Unlock the desktop before reading private messages." },
        ],
      },
      true,
    );
    await expect(secondPending).rejects.toThrow();
    expect(approve).toHaveBeenCalledTimes(3);
  });
});

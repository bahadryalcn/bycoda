import { describe, expect, it } from "vitest";
import { parseBrowserAnnotation } from "../../lib/browserAnnotation";
import { createApprovalOccurrenceId } from "../approvalOccurrence";
import { CrewApprovalSchema, CrewsRespondParamsSchema } from "./crews";
import { createHash } from "node:crypto";
import {
  CommandDispatchParamsSchema,
  CommandReceiptSchema,
  QueueAttachmentSchema,
  QueuedMessageSchema,
  SessionsListResultSchema,
  SessionsPageResultSchema,
  SessionSyncResponseSchema,
  parseHostRpcParams,
  exportHostContractManifest,
  getHostRpcMethod,
  hostRpcCost,
  hostRpcSupported,
  hostAuthorityDecisionDigestInput,
  HostAuthorityDecisionSchema,
  BulkDescriptorSchema,
  BulkResultSchema,
  WS_LIMITS,
} from "./index";

const base = { commandId: "command-a", sessionId: "session-a" };
it("retains source identity in Crew reads and requires the original occurrence on delegated replies", () => {
  const occurrenceId = createApprovalOccurrenceId();
  expect(CrewApprovalSchema.parse({ requestId: 7, occurrenceId })).toEqual({
    requestId: 7,
    occurrenceId,
  });
  expect(CrewApprovalSchema.parse({ requestId: 7 })).toEqual({ requestId: 7 });
  const reply = {
    projectId: "crew-project",
    runId: "crew-run",
    sessionId: "member",
    targetRunId: "member-run",
    requestId: "original-command",
    approvalId: 7,
    approvalOccurrenceId: occurrenceId,
    decision: "deny",
  };
  expect(CrewsRespondParamsSchema.parse(reply)).toEqual(reply);
  const { approvalOccurrenceId: _source, ...legacy } = reply;
  expect(CrewsRespondParamsSchema.safeParse(legacy).success).toBe(false);
  expect(
    CrewsRespondParamsSchema.safeParse({ ...reply, approvalOccurrenceId: occurrenceId + "\n" })
      .success,
  ).toBe(false);
});
it("lets only nested create first turns inherit an omitted session identity", () => {
  const create = {
    type: "create",
    commandId: "create-inherited",
    projectId: "project-a",
    harness: "codex",
    model: "model-a",
    runtimeMode: "supervised",
  };
  for (const type of ["send", "draft"]) {
    const firstTurn = { type, commandId: `first-${type}`, text: "hello" };
    expect(CommandDispatchParamsSchema.parse({ ...create, firstTurn })).toEqual({
      ...create,
      firstTurn,
    });
    expect(
      CommandDispatchParamsSchema.parse({
        ...create,
        sessionId: "allocated-a",
        firstTurn: { ...firstTurn, sessionId: "allocated-a" },
      }),
    ).toBeTruthy();
    expect(
      CommandDispatchParamsSchema.parse({ ...create, firstTurn: { ...firstTurn, sessionId: "" } }),
    ).toBeTruthy();
    expect(CommandDispatchParamsSchema.safeParse(firstTurn).success).toBe(false);
    expect(
      CommandDispatchParamsSchema.safeParse({
        ...create,
        firstTurn: { ...firstTurn, sessionId: null },
      }).success,
    ).toBe(false);
    expect(
      CommandDispatchParamsSchema.safeParse({
        ...create,
        firstTurn: { ...firstTurn, sessionId: "a".repeat(201) },
      }).success,
    ).toBe(false);
    expect(
      CommandDispatchParamsSchema.safeParse({
        ...create,
        firstTurn: { ...firstTurn, unexpected: true },
      }).success,
    ).toBe(false);
  }
});
describe("session wire contracts", () => {
  it("matches the native authority decision digest golden tuple", () => {
    const decision = HostAuthorityDecisionSchema.parse({
      protocol: 2,
      environmentId: "env-golden",
      sessionId: "session-golden",
      migrationId: "migration-golden",
      sourceProfileId: "profile-golden",
      sourceStoreId: "store-golden",
      receiptId: "receipt-golden",
      sourceGeneration: 7,
      authorityGeneration: 8,
      sourceRevision: 42,
      sourceDigest: "a".repeat(64),
      evidenceDigest: "b".repeat(64),
      minWriterProtocol: 2,
      committedAt: 1_700_000_000_000,
      phase: "aborted",
      decisionDigest: "a6598ffe23f231050ad53809356cef7d36ffd915da0cf540f05e28a5c3f3fc2a",
    });
    expect(
      createHash("sha256").update(hostAuthorityDecisionDigestInput(decision), "utf8").digest("hex"),
    ).toBe(decision.decisionDigest);
  });
  it("validates the actual command type union and closed nested input", () => {
    const commands = [
      { type: "send", text: "Türkçe 😀", intent: "plan" },
      { type: "draft", text: "draft" },
      { type: "steer", text: "steer", runId: "run-a" },
      { type: "configure", model: "model-a", modelSettings: {}, runtimeMode: "supervised" },
      {
        type: "configure",
        model: "model-a",
        modelSettings: {},
        runtimeMode: "supervised",
        providerAccountId: "host-account",
      },
      {
        type: "configure",
        model: "model-a",
        modelSettings: {},
        runtimeMode: "supervised",
        providerAccountId: null,
      },
      { type: "compact", resumeAtReset: true },
      { type: "removeDraft", draftBlockId: "block-a" },
      { type: "rewind", blockId: "block-a", expectedRevision: 4 },
      { type: "branch", blockId: "block-a", expectedRevision: 4 },
      { type: "shell", line: "git status" },
      { type: "usageLimit", action: "disarm" },
      { type: "cancel", runId: "run-a" },
      { type: "stopItem", runId: "run-a", blockId: "block-a", callId: "call-a" },
      { type: "approve", runId: "run-a", requestId: 0, decision: "allow" },
      {
        type: "answer",
        runId: "run-a",
        requestId: 0,
        reply: { kind: "answered", answers: { question: ["yes"] } },
      },
      {
        type: "contextual",
        sourceBlockId: "block-a",
        expectedRevision: 2,
        mode: "handoff",
        harness: "codex",
        model: "model-a",
        modelSettings: {},
        previewDigest: "digest",
      },
    ];
    for (const command of commands)
      expect(CommandDispatchParamsSchema.parse({ ...base, ...command })).toEqual({
        ...base,
        ...command,
      });
    const create = {
      type: "create",
      commandId: "create-a",
      projectId: "project-a",
      harness: "codex",
      model: "model-a",
      runtimeMode: "supervised",
      firstTurn: { ...base, type: "send", text: "hello" },
    };
    expect(CommandDispatchParamsSchema.parse(create)).toEqual(create);
    for (const invalid of [
      { ...base, type: "stop", runId: "run-a" },
      { ...base, type: "steer", text: "missing run" },
      { ...base, type: "send", text: "x", arbitrary: { execute: true } },
      { ...base, type: "send", text: "x", modelSettings: {} },
      { ...base, type: "answer", runId: "run-a", requestId: 0.1, reply: { kind: "skipped" } },
      { ...create, firstTurn: { ...base, type: "cancel", runId: "run-a" } },
      {
        ...base,
        type: "send",
        text: "x",
        attachments: [
          {
            id: "attachment-a",
            name: "a",
            mimeType: "text/plain",
            kind: "file",
            size: 1,
            path: "outside",
          },
        ],
      },
    ])
      expect(CommandDispatchParamsSchema.safeParse(invalid).success).toBe(false);
  });

  it("takes an orchestrate send, but no unknown intent", () => {
    const send = { type: "send", ...base, text: "Plan the shop", attachments: [] };
    const orchestrate = { ...send, intent: "orchestrate" };
    expect(CommandDispatchParamsSchema.parse(orchestrate)).toMatchObject({ intent: "orchestrate" });
    expect(
      CommandDispatchParamsSchema.safeParse({ ...send, intent: "something-else" }).success,
    ).toBe(false);
  });

  it("preserves receipt identity, page/sync shapes and safe revisions", () => {
    const taskReceipt = { ...base, revision: 9, turn: "none" as const };
    expect(CommandReceiptSchema.parse(taskReceipt)).toEqual(taskReceipt);
    expect(CommandReceiptSchema.parse({ ...base, revision: 9 })).not.toHaveProperty("turn");
    expect(CommandReceiptSchema.safeParse({ ...taskReceipt, turn: "done" }).success).toBe(false);
    expect(CommandReceiptSchema.parse({ ...base, revision: 9, runId: "run-a" })).toEqual({
      ...base,
      revision: 9,
      runId: "run-a",
    });
    expect(
      CommandReceiptSchema.safeParse({ ...base, revision: Number.MAX_SAFE_INTEGER + 1 }).success,
    ).toBe(false);
    for (const result of [[], { unchanged: true, etag: "etag" }, { sessions: [], etag: "etag" }])
      expect(SessionsListResultSchema.parse(result)).toEqual(result);
    const interrupted = {
      id: "s",
      projectId: "p",
      revision: 1,
      status: "interrupted",
      updatedAt: 100,
      lastActivityAt: 25,
      title: "Cut",
      harness: "codex",
    };
    expect(SessionsListResultSchema.parse([interrupted])).toEqual([interrupted]);
    expect(
      SessionsListResultSchema.safeParse([{ ...interrupted, lastActivityAt: -1 }]).success,
    ).toBe(false);
    expect(SessionSyncResponseSchema.parse({ kind: "unchanged", revision: 7 })).toEqual({
      kind: "unchanged",
      revision: 7,
    });
    const page = {
      totalBlocks: 0,
      revision: 7,
      sync: { kind: "chunked", transfer: "transfer-a", length: 100 },
    };
    expect(SessionsPageResultSchema.parse(page)).toEqual(page);
    expect(SessionsPageResultSchema.safeParse({ ...page, value: {} }).success).toBe(false);
    expect(() =>
      parseHostRpcParams("sessions.sync", { sessionId: "session-a", revision: "7" }),
    ).toThrow();
  });

  it("accepts only a complete subagent author on a queued row", () => {
    const author = {
      kind: "subagent",
      name: "Explorer",
      blockId: "block",
      address: { harness: "claude", providerSessionId: "provider-session", id: "agent" },
      reason: "message",
    };
    const row = { id: "row", text: "Hello", attachments: [], author };
    expect(QueuedMessageSchema.parse(row)).toEqual(row);
    const { address, ...unaddressed } = author;
    for (const change of [
      unaddressed,
      { ...author, reason: "completion" },
      { ...author, address: { ...address, id: undefined } },
      { ...author, kind: "owner" },
      { ...author, extra: true },
    ])
      expect(QueuedMessageSchema.safeParse({ ...row, author: change }).success).toBe(false);
  });
  it("keeps queue reconciliation distinct from replayable reads", () => {
    const params = {
      sessionId: "session-a",
      clientId: "desktop:window-a",
      leaseAware: true,
      epoch: 4,
    };
    expect(parseHostRpcParams("sessions.queue.get", params)).toEqual(params);
    expect(
      parseHostRpcParams("sessions.queue.change", {
        ...params,
        before: { revision: 2, messages: [] },
        after: { revision: 2, messages: [], status: "active" },
      }),
    ).toMatchObject({ after: { messages: [], status: "active" } });
    expect(() =>
      parseHostRpcParams("sessions.queue.finish", { ...params, token: "claim-a", accepted: "yes" }),
    ).toThrow();
    expect(getHostRpcMethod("sessions.queue.get")).toMatchObject({
      kind: "control",
      retry: "never",
      cancellation: "wait-only",
      responseTimeoutMs: 30_000,
    });
    expect(hostRpcCost("sessions.queue.get", params)).toBe("read");
    expect(hostRpcCost("sessions.queue.change", params)).toBe("read");
    expect(hostRpcCost("commands.dispatch", { type: "send" })).toBe("read");
    expect(hostRpcCost("commands.dispatch", { type: "cancel" })).toBe("control");
    expect(hostRpcCost("commands.status", { commandId: "command-a" })).toBe("control");
    expect(getHostRpcMethod("commands.dispatch")).toMatchObject({ retry: "receipt-lookup" });
    const queued = {
      id: "message-a",
      clientId: "desktop:window-a",
      revision: 2,
      leaseAware: true,
      epoch: 4,
    };
    expect(
      parseHostRpcParams("commands.dispatch", { ...base, type: "send", text: "hello", queued }),
    ).toMatchObject({ queued });
    const manifest = exportHostContractManifest();
    expect(JSON.stringify(manifest)).toBe(JSON.stringify(exportHostContractManifest()));
  });

  it("delivers a queue whose head is the Host's stamped subagent notice", () => {
    const author = { kind: "delegation", runId: "run-a", title: "Child", reason: "completion" };
    const queue = {
      revision: 3,
      messages: [{ id: "agent_message_a", text: "Done", attachments: [], author }],
    };
    const method = getHostRpcMethod("sessions.queue.get")!;
    expect(method.resultSchema.parse(queue)).toMatchObject({ messages: [{ author }] });
    // An assistant's author needs its own fields; another kind's do not make one.
    expect(() =>
      method.resultSchema.parse({
        ...queue,
        messages: [{ ...queue.messages[0], author: { ...author, kind: "assistant" } }],
      }),
    ).toThrow();
  });

  it("validates credential-free bounded bulk indirection before HTTP resolution", () => {
    const descriptor = {
      kind: "bulk",
      transferId: "transfer-a",
      environmentId: "environment-a",
      totalBytes: 1_000_000,
      chunkBytes: WS_LIMITS.streamChunkBytes,
      sha256: "a".repeat(64),
      expiresAt: 1_800_000_000_000,
    };
    expect(BulkDescriptorSchema.parse(descriptor)).toEqual(descriptor);
    expect(BulkResultSchema.parse({ $bulk: descriptor })).toEqual({ $bulk: descriptor });
    for (const change of [
      { token: "secret" },
      { url: "http://other" },
      { chunkBytes: 0 },
      { chunkBytes: WS_LIMITS.streamChunkBytes + 1 },
      { sha256: "A".repeat(64) },
      { sha256: "a".repeat(64) + "\n" },
      { totalBytes: Number.MAX_SAFE_INTEGER + 1 },
    ])
      expect(BulkDescriptorSchema.safeParse({ ...descriptor, ...change }).success).toBe(false);
    expect(BulkResultSchema.safeParse({ $bulk: descriptor, result: {} }).success).toBe(false);
    expect(JSON.stringify(exportHostContractManifest())).toContain('"bulkDescriptor"');
  });
  it("requires the advertised method family even when its local schema is known", () => {
    const capabilities = ["transport.ws.read.v2", "transport.ws.sessions.v2"];
    expect(hostRpcSupported("projects.list", capabilities)).toBe(true);
    expect(hostRpcSupported("commands.dispatch", capabilities)).toBe(true);
    expect(hostRpcSupported("sessions.queue.get", capabilities)).toBe(false);
    expect(hostRpcSupported("sessions.queue.get", [...capabilities, "transport.ws.queue.v2"])).toBe(
      true,
    );
    expect(hostRpcSupported("subscriptions.open", capabilities)).toBe(false);
    expect(hostRpcSupported("subscriptions.open", ["transport.ws.streams.v2"])).toBe(true);
    expect(hostRpcSupported("connection.hello", [])).toBe(true);
    expect(hostRpcSupported("unknown.method", capabilities)).toBe(false);
  });
});
it("preserves the original approval occurrence on the strict wire and rejects malformed provenance", () => {
  const approvalOccurrenceId = createApprovalOccurrenceId();
  const command = {
    type: "approve",
    commandId: "original-command",
    sessionId: "session",
    runId: "run",
    requestId: 7,
    decision: "allow",
    approvalOccurrenceId,
  };
  expect(CommandDispatchParamsSchema.parse(command)).toEqual(command);
  for (const value of ["", "request-7", approvalOccurrenceId.toUpperCase(), null, 7]) {
    expect(
      CommandDispatchParamsSchema.safeParse({ ...command, approvalOccurrenceId: value }).success,
    ).toBe(false);
  }
  // Transport compatibility does not grant semantic approval admission.
  const { approvalOccurrenceId: _original, ...legacy } = command;
  expect(CommandDispatchParamsSchema.safeParse(legacy).success).toBe(true);
  expect(
    CommandDispatchParamsSchema.safeParse({
      ...command,
      unexpectedApprovalIdentity: approvalOccurrenceId,
    }).success,
  ).toBe(false);
});

it("accepts browser element inspection fields retained by parseBrowserAnnotation on commands and queues while enforcing bounds", () => {
  const rect = { x: 10, y: 20, width: 120, height: 40 };
  const parsed = parseBrowserAnnotation({
    id: "capture-1",
    projectId: "project-a",
    sessionId: "session-a",
    navigationId: "nav-1",
    capturedAt: "2026-12-05T00:00:00Z",
    pageUrl: "https://example.test/checkout",
    viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 48 },
    devicePixelRatio: 2,
    trust: "untrusted-page-data",
    limitations: [
      "Form values and sensitive content are omitted; iframes and shadow DOM are masked.",
    ],
    comment: "Align this button",
    element: {
      tag: "button",
      inspectionVersion: 1,
      role: "button",
      interaction: { disabled: false, focusable: true },
      layout: { display: "flex", childBounds: [rect] },
      parentSelector: "body:nth-of-type(1) > main:nth-of-type(1)",
      boxModel: { content: rect, padding: rect, border: rect, margin: rect },
      nodeId: "ephemeral-node",
      parentNodeId: "ephemeral-parent",
      text: "Continue",
      selector: "body:nth-of-type(1) > main:nth-of-type(1) > button:nth-of-type(1)",
      path: "body:nth-of-type(1) > main:nth-of-type(1) > button:nth-of-type(1)",
      bounds: rect,
      center: { x: 70, y: 40 },
      ancestry: [
        { tag: "body", selectorPart: "body:nth-of-type(1)" },
        { tag: "main", selectorPart: "main:nth-of-type(1)" },
      ],
      computedStyle: { display: "flex", color: "rgb(0, 0, 0)" },
    },
  });
  const limited = parseBrowserAnnotation({
    ...parsed,
    element: {
      ...parsed.element,
      boxModel: undefined,
      boxModelLimitation: "Box geometry unavailable for transformed or non-rectangular layout.",
      layout: {
        display: "grid",
        limitation: "Layout guides unavailable for transformed, fragmented or large layouts.",
      },
    },
  });
  const attachment = (browserAnnotation: ReturnType<typeof parseBrowserAnnotation>) => ({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: "browser-element.jpg",
    mimeType: "image/jpeg",
    kind: "image" as const,
    size: 4096,
    browserAnnotation,
  });

  for (const annotation of [parsed, limited]) {
    const file = attachment(annotation);
    expect(
      CommandDispatchParamsSchema.parse({
        ...base,
        type: "send",
        text: "Fix it",
        attachments: [file],
      }),
    ).toMatchObject({ attachments: [file] });
    expect(
      CommandDispatchParamsSchema.parse({
        ...base,
        type: "draft",
        text: "Fix it",
        attachments: [file],
      }),
    ).toMatchObject({ attachments: [file] });
    expect(
      CommandDispatchParamsSchema.parse({
        type: "create",
        commandId: "create-browser",
        projectId: "project-a",
        harness: "codex",
        model: "model-a",
        runtimeMode: "supervised",
        firstTurn: { type: "send", commandId: "first-send", text: "Fix it", attachments: [file] },
      }),
    ).toBeTruthy();
    expect(QueueAttachmentSchema.parse(file)).toEqual(file);
    expect(QueuedMessageSchema.parse({ id: "row-1", text: "Fix it", attachments: [file] })).toEqual(
      {
        id: "row-1",
        text: "Fix it",
        attachments: [file],
      },
    );
  }

  // Legacy selections without inspectionVersion remain valid.
  const {
    inspectionVersion: _v,
    role: _r,
    interaction: _i,
    layout: _l,
    boxModel: _b,
    ...legacyElement
  } = parsed.element;
  expect(
    QueueAttachmentSchema.safeParse(attachment({ ...parsed, element: legacyElement })).success,
  ).toBe(true);

  const sendWithElement = (patch: Record<string, unknown>) => ({
    ...base,
    type: "send",
    text: "Fix it",
    attachments: [
      {
        ...attachment(parsed),
        browserAnnotation: { ...parsed, element: { ...parsed.element, ...patch } },
      },
    ],
  });
  for (const invalidElement of [
    { inspectionVersion: 2 },
    { role: "r".repeat(101) },
    { boxModelLimitation: "l".repeat(501) },
    { interaction: { disabled: false, focusable: true, extra: true } },
    { layout: { display: "d".repeat(101) } },
    { layout: { display: "flex", limitation: "l".repeat(501) } },
    { layout: { display: "flex", childBounds: Array.from({ length: 33 }, () => rect) } },
    { layout: { display: "flex", childBounds: [{ ...rect, width: -1 }] } },
    { layout: { display: "flex", extra: true } },
    {
      boxModel: { content: { ...rect, x: 10_000_001 }, padding: rect, border: rect, margin: rect },
    },
    { boxModel: { content: { ...rect, height: -1 }, padding: rect, border: rect, margin: rect } },
    { boxModel: { content: rect, padding: rect, border: rect, margin: rect, extra: rect } },
    { parentSelector: "body" },
    { nodeId: "ephemeral-node" },
    { parentNodeId: "ephemeral-parent" },
    { unexpected: true },
  ]) {
    expect(
      CommandDispatchParamsSchema.safeParse(sendWithElement(invalidElement)).success,
      JSON.stringify(invalidElement),
    ).toBe(false);
    expect(
      QueueAttachmentSchema.safeParse(sendWithElement(invalidElement).attachments[0]).success,
      JSON.stringify(invalidElement),
    ).toBe(false);
  }
});

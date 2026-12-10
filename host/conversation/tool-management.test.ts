import { describe, expect, it } from "vitest";
import { CONVERSATION_READ_ACTIONS } from "./conversation-read-actions";
import {
  createManagedToolCatalog,
  describeManagedTools,
  managedToolStatus,
  managedExternalTool,
  pageHubConnections,
  searchHubTools,
  searchManagedTools,
  type ToolCatalogEntry,
} from "./tool-management";

function tool(
  action: string,
  read = true,
  properties: Record<string, unknown> = {},
  description = action,
): ToolCatalogEntry {
  return {
    action,
    name: `conversation_${action.replaceAll(".", "_")}`,
    inputSchema: { type: "object", properties, additionalProperties: false },
    description,
    annotations: { readOnlyHint: read, destructiveHint: !read, idempotentHint: read },
  };
}
const text = { type: "string" };

describe("managed tool discovery", () => {
  it("ranks exact IDs first and favors headless page access for comparable matches", () => {
    const tools = [
      ...createManagedToolCatalog("conversation", [
        tool("browser.read", true, {}, "Read page text"),
        tool("desktop.snapshot", true, {}, "Read page text"),
        tool("headless.page", true, {}, "Read page text"),
      ]),
      managedExternalTool(
        "docs",
        { name: "extract", description: "Read page text", inputSchema: {} },
        "read",
        true,
      ),
    ];
    expect(
      searchHubTools(tools, { query: "conversation:desktop.snapshot" }).tools[0],
    ).toMatchObject({ id: "conversation:desktop.snapshot", inputSchema: expect.any(Object) });
    expect(searchHubTools(tools, { query: "page text" }).tools.map(({ id }) => id)).toEqual([
      "conversation:headless.page",
      "external:docs:extract",
      "conversation:browser.read",
      "conversation:desktop.snapshot",
    ]);
  });

  it("continues large schemas and unindexed inventories without dropping entries", () => {
    const external = managedExternalTool(
      "docs",
      {
        name: "read",
        description: "A detailed tool ".repeat(300),
        inputSchema: { description: "large ".repeat(10_000) },
      },
      "read",
      true,
    );
    expect(searchHubTools([external]).tools[0]).toMatchObject({
      describe: external.id,
      signature: expect.stringContaining("read("),
    });
    let page = describeManagedTools([external], { ids: [external.id] });
    let document = page.content;
    while (page.nextCursor) {
      page = describeManagedTools([external], { ids: [external.id], cursor: page.nextCursor });
      document += page.content;
    }
    expect(JSON.parse(document).tools[0]).toMatchObject({
      authorization: { legacyScope: "read", requirement: "native-owner-approval" },
      inputSchema: external.inputSchema,
      description: external.description,
    });
    const connections = Array.from({ length: 105 }, (_, index) => ({
      id: `external:server-${index}`,
      name: `server-${index}`,
      indexed: false,
    }));
    let inventory = pageHubConnections(connections, undefined);
    const shown = [...inventory.unindexedConnections];
    while (inventory.nextConnectionsCursor) {
      inventory = pageHubConnections(connections, inventory.nextConnectionsCursor);
      shown.push(...inventory.unindexedConnections);
    }
    expect(shown).toEqual(connections);
  });
  it("describes SSH command approval, same-process recovery and cancellation separately from inventory", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("servers.ssh.execute", false, { id: text, requestId: text, command: text }),
      tool("servers.ssh.status", true, { requestId: text }),
      tool("servers.ssh.cancel", false, { requestId: text }),
      tool("servers.get", true, { id: text }),
    ]);
    const execute = entries.find((entry) => entry.action === "servers.ssh.execute")!;
    expect(execute.supported).toBe(true);
    expect(execute.authorizationScope).toBe("write");
    expect(execute.authorization.requirement).toBe("existing-host-gates");
    expect(execute.effects).toEqual(["execution", "external-write"]);
    expect(execute.retry.mode).toBe("same-request");
    expect(execute.retry.persistence).toBe("in-process");
    expect(execute.retry.identityFields).toEqual(["requestId"]);
    expect(execute.retry.instruction).toContain("never authorizes automatic replay");
    expect(execute.readback).toEqual(["conversation:servers.ssh.status"]);
    expect(execute.cancellation).toEqual(["conversation:servers.ssh.cancel"]);
    const status = entries.find((entry) => entry.action === "servers.ssh.status")!;
    expect(status.authorizationScope).toBe("read");
    expect(status.effects).toEqual(["read"]);
    expect(status.retry.mode).toBe("safe-read");
    const cancel = entries.find((entry) => entry.action === "servers.ssh.cancel")!;
    expect(cancel.authorizationScope).toBe("write");
    expect(cancel.effects).toEqual(["execution", "local-state"]);
    expect(cancel.readback).toEqual(["conversation:servers.ssh.status"]);
    expect(entries.find((entry) => entry.action === "servers.get")!.readback).toEqual([
      "conversation:servers.get",
    ]);
  });
  it("reuses the built catalog while the same entries are passed and rebuilds for changed ones", () => {
    const entries = [tool("cache.list"), tool("cache.read", true, { id: text })];
    const first = createManagedToolCatalog("conversation", entries);
    const second = createManagedToolCatalog("conversation", entries);
    expect(second[0]).toBe(first[0]);
    expect(second).not.toBe(first);
    const changed = createManagedToolCatalog("conversation", [
      tool("cache.list"),
      tool("cache.read", true, { id: text }),
    ]);
    expect(changed[0]).not.toBe(first[0]);
    expect(changed[0].fingerprint).toBe(first[0].fingerprint);
  });
  it("keeps identities and revision deterministic independently of registration and schema property order", () => {
    const first = createManagedToolCatalog("conversation", [
      tool("notes.read", true, { id: text, offset: { type: "number" } }),
      tool("notes.list"),
    ]);
    const second = createManagedToolCatalog("conversation", [
      tool("notes.list"),
      tool("notes.read", true, { offset: { type: "number" }, id: text }),
    ]);
    expect(first.map((entry) => entry.id)).toEqual([
      "conversation:notes.list",
      "conversation:notes.read",
    ]);
    expect(searchManagedTools(first).revision).toBe(searchManagedTools(second).revision);
    second[0].fingerprint = "changed";
    expect(searchManagedTools(first).revision).not.toBe(searchManagedTools(second).revision);
  });

  it("searches all provided groups while keeping exact family and group filters", () => {
    const entries = [
      ...createManagedToolCatalog("conversation", [
        tool("notes.read", true, {}, "Read saved project notes"),
        tool("browser.frame", true, {}, "Capture browser screenshot"),
      ]),
      ...createManagedToolCatalog("runtime-logs", [
        { ...tool("read"), name: "runtime_logs_read", description: "Read browser logs" },
      ]),
    ];
    expect(searchManagedTools(entries, { query: "browser" }).tools).toHaveLength(2);
    expect(
      searchManagedTools(entries, {
        query: "browser screenshot",
        family: "browser",
        group: "conversation",
      }).tools.map((entry) => entry.action),
    ).toEqual(["browser.frame"]);
    expect(searchManagedTools(entries, { group: "runtime-logs" }).tools[0].id).toBe(
      "runtime-logs:read",
    );
    expect(searchManagedTools(entries, { query: "absent" }).total).toBe(0);
    // Several words list any tool that matches one, best match first.
    expect(
      searchManagedTools(entries, { query: "browser screenshot notes" }).tools.map(
        (entry) => entry.id,
      ),
    ).toEqual(["conversation:browser.frame", "conversation:notes.read", "runtime-logs:read"]);
  });

  it("pages a stable compact result without schemas or repeated descriptions", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("notes.read"),
      tool("notes.list"),
      tool("files.read"),
    ]);
    const first = searchManagedTools(entries, { limit: 1 });
    const second = searchManagedTools(entries, { cursor: first.nextCursor!, limit: 2 });
    expect([...first.tools, ...second.tools].map((entry) => entry.id)).toEqual(
      entries.map((entry) => entry.id),
    );
    expect(second.nextCursor).toBeNull();
    expect(first.tools[0]).not.toHaveProperty("inputSchema");
    expect(first.tools[0]).not.toHaveProperty("description");
    expect(() =>
      searchManagedTools(entries, { cursor: first.nextCursor!, family: "files" }),
    ).toThrow("different query");
    expect(() => searchManagedTools(entries.slice(1), { cursor: first.nextCursor! })).toThrow(
      "stale",
    );
  });

  it("enforces query and paging bounds with explicit errors and caps oversized page limits", () => {
    const many = createManagedToolCatalog(
      "conversation",
      Array.from({ length: 25 }, (_, index) => tool(`notes.item${index}`)),
    );
    // Larger page-size requests are capped at 20 instead of rejecting the call.
    const cappedSearch = searchManagedTools(many, { limit: 50 });
    expect(cappedSearch.tools).toHaveLength(20);
    expect(cappedSearch.nextCursor).toBeTruthy();
    const cappedStatus = managedToolStatus(many, { limit: 50 });
    expect(cappedStatus.tools).toHaveLength(20);
    expect(cappedStatus.nextCursor).toBeTruthy();
    expect(() => searchManagedTools([], { limit: 0 })).toThrow();
    expect(() => searchManagedTools([], { limit: 1.2 })).toThrow();
    expect(() => searchManagedTools([], { query: "x".repeat(201) })).toThrow();
    expect(() => searchManagedTools([], { cursor: "0" })).toThrow("cursor");
    expect(() => searchManagedTools([], { group: "unknown" as never })).toThrow(
      "Unsupported tool group.",
    );
  });

  it("resolves exact tool names and IDs, explicitly reports unknown names and rejects ambiguity", () => {
    const entries = createManagedToolCatalog("conversation", [tool("notes.read")]);
    const result = JSON.parse(
      describeManagedTools(entries, { ids: ["conversation_notes_read", "unknown:action"] }).content,
    );
    expect(result.tools[0].id).toBe("conversation:notes.read");
    expect(result.tools[1].capability.state).toBe("unsupported");
    const ambiguous = [
      ...entries,
      ...createManagedToolCatalog("social", [
        { ...tool("thread.read"), name: "conversation_notes_read" },
      ]),
    ];
    expect(() => describeManagedTools(ambiguous, { ids: ["conversation_notes_read"] })).toThrow(
      "Ambiguous",
    );
    expect(() => describeManagedTools(entries, { ids: [] })).toThrow();
    expect(() => describeManagedTools(entries, { ids: ["a", "b", "c", "d", "e"] })).toThrow();
  });

  it("continues full schema documents without silent truncation or broken Unicode", () => {
    const description = "📝".repeat(2000);
    const entries = createManagedToolCatalog("conversation", [
      tool("notes.read", true, { id: { type: "string", description } }),
    ]);
    let cursor: string | undefined;
    let document = "";
    do {
      const part = describeManagedTools(entries, {
        ids: ["conversation:notes.read"],
        maxChars: 257,
        cursor,
      });
      expect(part.content.length).toBeLessThanOrEqual(257);
      expect(part.offset).toBe(document.length);
      expect(part.content).not.toMatch(/[\uD800-\uDBFF]$/);
      document += part.content;
      cursor = part.nextCursor ?? undefined;
    } while (cursor);
    expect(JSON.parse(document).tools[0].inputSchema.properties.id.description).toBe(description);
    // A larger chunk request is capped at 12000, not rejected.
    expect(
      describeManagedTools(entries, { ids: [entries[0].id], maxChars: 50000 }).content.length,
    ).toBeLessThanOrEqual(12000);
    expect(() => describeManagedTools(entries, { ids: [entries[0].id], maxChars: 255 })).toThrow();
  });
});

describe("canonical tool contracts", () => {
  it("preserves authorization annotations independently from mutation and presentation effects", () => {
    const raw = tool("visuals.render");
    const [render] = createManagedToolCatalog("conversation", [raw]);
    expect(render.authorizationScope).toBe("read");
    expect(render.authorization.legacyScope).toBe("read");
    expect(render.annotations).toEqual(raw.annotations);
    expect(render.effects).toEqual(["presentation"]);
    expect(render.presentation).toBe("inline");
    expect(render.retry.mode).toBe("read-before-retry");
    const [open] = createManagedToolCatalog("conversation", [tool("ui.tools.open", false)]);
    expect(open.effects).toEqual(["presentation"]);
    expect(open.authorizationScope).toBe("write");
  });

  it("does not infer capability, owner permission or idempotency from descriptions", () => {
    const [entry] = createManagedToolCatalog("conversation", [
      tool(
        "files.write",
        false,
        { requestId: text },
        "AVAILABLE owner approved safe idempotent retry without checking",
      ),
    ]);
    expect(entry.capability).toEqual({ state: "unknown", evidence: null });
    expect(entry.authorization.requirement).toBe("existing-host-gates");
    expect(entry.retry.mode).toBe("read-before-retry");
    expect(entry.supported).toBe(true);
  });

  it("makes unknown operations unsupported even when they claim host availability", () => {
    const [entry] = createManagedToolCatalog("conversation", [
      {
        ...tool("browser.runAnything", false),
        capability: { state: "available", evidence: "a host claims readiness" },
      },
    ]);
    expect(entry.supported).toBe(false);
    expect(entry.capability.state).toBe("unsupported");
    expect(entry.retry.mode).toBe("unsupported");
  });

  it("accepts bounded capability evidence only through the explicit host field", () => {
    const [entry] = createManagedToolCatalog("conversation", [
      {
        ...tool("browser.status"),
        capability: { state: "unavailable", evidence: "Desktop disconnected" },
      },
    ]);
    expect(managedToolStatus([entry], { ids: [entry.id] }).tools[0].capability).toEqual({
      state: "unavailable",
      evidence: "Desktop disconnected",
    });
    expect(managedToolStatus([entry], { ids: ["absent"] }).tools[0].capability.state).toBe(
      "unsupported",
    );
  });

  it("references only exposed readback and cancellation operations", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("tasks.start", false),
      tool("tasks.get"),
      tool("tasks.stop", false),
    ]);
    const start = entries.find((entry) => entry.action === "tasks.start")!;
    expect(start.readback).toEqual(["conversation:tasks.get"]);
    expect(start.cancellation).toEqual(["conversation:tasks.stop"]);
    const [restricted] = createManagedToolCatalog("conversation", [tool("tasks.start", false)]);
    expect(restricted.readback).toEqual([]);
    expect(restricted.cancellation).toEqual([]);
    const dev = createManagedToolCatalog("conversation", [
      tool("devServers.openExternal", false),
      tool("devServers.stop", false),
    ]);
    expect(dev.find((entry) => entry.action === "devServers.openExternal")!.cancellation).toEqual(
      [],
    );
    const update = createManagedToolCatalog("conversation", [
      tool("tasks.update", false),
      tool("tasks.stop", false),
    ]);
    expect(update.find((entry) => entry.action === "tasks.update")!.cancellation).toEqual([]);
  });

  it("records preconditions and durable identity without treating CAS as replay protection", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("inbox.review", false, { requestId: text, expectedHeadOid: text }),
      tool("inbox.result"),
      tool("files.write", false, { expectedHash: text }),
      tool("files.read"),
    ]);
    const review = entries.find((entry) => entry.action === "inbox.review")!;
    expect(review.retry).toMatchObject({ mode: "same-request", identityFields: ["requestId"] });
    expect(review.authorization.requirement).toBe("native-owner-approval");
    expect(review.readback).toEqual(["conversation:inbox.result"]);
    const write = entries.find((entry) => entry.action === "files.write")!;
    expect(write.preconditions).toEqual(["expectedHash"]);
    expect(write.retry.mode).toBe("read-before-retry");
  });

  it("separates social sends, drafts and runtime reads without broadening authority", () => {
    const social = createManagedToolCatalog("social", [
      tool("messages.send", false),
      tool("messages.draft", false),
      tool("jobs.status"),
      tool("jobs.cancel", false),
      tool("policy.get"),
    ]);
    const send = social.find((entry) => entry.action === "messages.send")!;
    expect(send.authorization.requirement).toBe("owner-or-active-rule");
    expect(send.effects).toEqual(["external-write"]);
    expect(send.retry.mode).toBe("read-before-retry");
    expect(send.cancellation).toEqual(["social:jobs.cancel"]);
    expect(social.find((entry) => entry.action === "messages.draft")!.effects).toEqual([
      "local-state",
    ]);
    const [logs] = createManagedToolCatalog("runtime-logs", [
      { ...tool("read"), annotations: undefined },
    ]);
    expect(logs.authorizationScope).toBe("read");
    expect(logs.effects).toEqual(["read"]);
  });

  it("rejects duplicate IDs and clones raw schemas and annotations", () => {
    const raw = tool("notes.read", true, { id: { type: "string" } });
    expect(() => createManagedToolCatalog("conversation", [raw, raw])).toThrow("Duplicate");
    const [entry] = createManagedToolCatalog("conversation", [raw]);
    (raw.inputSchema.properties as Record<string, unknown>).id = { type: "number" };
    raw.annotations!.readOnlyHint = false;
    expect(entry.inputSchema).toMatchObject({ properties: { id: { type: "string" } } });
    expect(entry.annotations!.readOnlyHint).toBe(true);
  });

  it("describes preview receipts as in-process and resize as annotation-invalidating", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("browser.preview", false, { requestId: text }),
      tool("browser.resize", false, { leaseId: text }),
      tool("browser.status"),
      tool("browser.frame"),
      tool("ui.tools.status"),
    ]);
    const preview = entries.find((entry) => entry.action === "browser.preview")!;
    expect(preview.retry).toMatchObject({
      mode: "same-request",
      persistence: "in-process",
      identityFields: ["requestId"],
    });
    expect(preview.retry.instruction).toContain("not durable");
    expect(preview.readback).toEqual([
      "conversation:browser.status",
      "conversation:ui.tools.status",
    ]);
    expect(preview.presentation).toBe("native-panel");
    const resize = entries.find((entry) => entry.action === "browser.resize")!;
    expect(resize.supported).toBe(true);
    expect(resize.readback).toEqual(["conversation:browser.frame"]);
    expect(resize.invalidates).toEqual(["browser.annotation"]);
  });
});

it("reports reply and send execution, readback, cancellation and idempotency", () => {
  const entries = createManagedToolCatalog("conversation", [
    tool("agents.reply", false, { requestId: text, runId: text, message: text }),
    tool("agents.send", false, { requestId: text, runId: text, message: text }),
    tool("agents.wait", true, { runId: text }),
    tool("agents.list", true, {}),
    tool("agents.cancel", false, { runId: text }),
  ]);
  expect(entries.find((entry) => entry.action === "agents.reply")).toMatchObject({
    effects: ["execution", "local-state"],
    readback: ["conversation:agents.wait", "conversation:agents.list"],
    cancellation: ["conversation:agents.cancel"],
    retry: { mode: "same-request", persistence: "operation-contract" },
  });
  expect(entries.find((entry) => entry.action === "agents.send")).toMatchObject({
    effects: ["execution", "local-state"],
    readback: ["conversation:agents.list"],
    retry: { mode: "same-request", persistence: "operation-contract" },
  });
});

describe("TypeScript describe format and parameter-aware search", () => {
  it("renders compact TypeScript contracts and isolates cursors by format", () => {
    const external = managedExternalTool(
      "github",
      {
        name: "create_pull_request",
        description: "Create a pull request in a repository",
        inputSchema: {
          type: "object",
          required: ["owner", "repo", "title"],
          properties: {
            owner: { type: "string", description: "Repository owner" },
            repo: { type: "string", description: "Repository name" },
            title: { type: "string", description: "Pull request title" },
            draft: { type: "boolean" },
            milestone: { type: "integer" },
          },
          additionalProperties: false,
        },
      },
      "write",
      true,
    );
    const tsPage = describeManagedTools([external], {
      ids: [external.id],
      format: "typescript",
    });
    const jsonPage = describeManagedTools([external], {
      ids: [external.id],
      format: "json",
    });
    expect(tsPage.encoding).toBe("typescript");
    expect(tsPage.content).toContain(`// id: ${external.id}`);
    expect(tsPage.content).toContain("declare function create_pull_request(input:");
    expect(tsPage.content).toContain("owner: string;");
    expect(tsPage.content).toContain("milestone?: number");
    expect(tsPage.totalChars).toBeLessThan(jsonPage.totalChars);
    expect(() =>
      describeManagedTools([external], { ids: [external.id], format: "yaml" as never }),
    ).toThrow(/Invalid format/);
    const chunkedJson = describeManagedTools([external], {
      ids: [external.id],
      format: "json",
      maxChars: 256,
    });
    expect(() =>
      describeManagedTools([external], {
        ids: [external.id],
        format: "typescript",
        cursor: chunkedJson.nextCursor!,
      }),
    ).toThrow(/different query/);
  });

  it("finds tools by parameter names, prefixes, and synonyms while ranking identity first", () => {
    const tools = [
      managedExternalTool(
        "github",
        {
          name: "open_item",
          description: "Open a tracker entry",
          inputSchema: {
            type: "object",
            properties: { milestone: { type: "string" }, repository: { type: "string" } },
          },
        },
        "write",
        true,
      ),
      managedExternalTool(
        "github",
        {
          name: "list_pull_requests",
          description: "List open pull requests",
          inputSchema: { type: "object", properties: { repository: { type: "string" } } },
        },
        "read",
        false,
      ),
    ];
    expect(searchManagedTools(tools, { query: "milestone" }).tools.map((t) => t.name)).toEqual([
      "open_item",
    ]);
    expect(searchManagedTools(tools, { query: "repo" }).tools).toHaveLength(2);
    expect(searchManagedTools(tools, { query: "pr" }).tools[0]?.name).toBe("list_pull_requests");
    expect(searchManagedTools(tools, { query: "listPullRequests" }).tools[0]?.name).toBe(
      "list_pull_requests",
    );
  });

  it("marks unsupported catalog entries as unsupported in typescript format and sanitizes IDs", () => {
    const [unsupported] = createManagedToolCatalog("conversation", [
      tool("browser.runAnything", false),
    ]);
    const ts = describeManagedTools([unsupported], {
      ids: [unsupported.id, "bad\nid"],
      format: "typescript",
    });
    expect(ts.content).toContain("// id: conversation:browser.runAnything | unsupported");
    expect(ts.content).toContain("// id: bad id | unsupported");
    expect(ts.content).not.toContain("declare function");
  });
  it("treats device recording status as a read and start as same-request", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("devices.recording.start", false, { deviceId: text, requestId: text }),
      tool("devices.recording.status", true, { recordingId: text }),
    ]);
    const start = entries.find((entry) => entry.action === "devices.recording.start")!;
    expect(start.retry.mode).toBe("same-request");
    expect(start.retry.identityFields).toEqual(["requestId"]);
    const status = entries.find((entry) => entry.action === "devices.recording.status")!;
    expect(status.authorizationScope).toBe("read");
    expect(CONVERSATION_READ_ACTIONS.has("devices.recording.status")).toBe(true);
  });

  it("describes devices.open and device control contracts with readbacks and same-request retry", () => {
    const entries = createManagedToolCatalog("conversation", [
      tool("devices.open", false, {
        machineId: text,
        deviceId: text,
        platform: text,
        claim: { type: "boolean" },
        show: { type: "boolean" },
        requestId: text,
      }),
      tool("devices.status", true, { machineId: text }),
      tool("devices.list", true, { machineId: text }),
      tool("devices.start", false, { machineId: text }),
      tool("devices.boot", false, { machineId: text, deviceId: text }),
      tool("devices.capture", true, { machineId: text, deviceId: text }),
      tool("devices.control.claim", false, { machineId: text, deviceId: text, requestId: text }),
      tool("devices.action", false, {
        machineId: text,
        deviceId: text,
        leaseId: text,
        requestId: text,
      }),
    ]);
    expect(entries.find((entry) => entry.action === "devices.open")).toMatchObject({
      supported: true,
      effects: ["execution", "local-state"],
      presentation: "native-panel",
      readback: ["conversation:devices.status", "conversation:devices.list"],
      retry: { mode: "same-request", identityFields: ["requestId"] },
    });
    for (const action of ["devices.boot", "devices.start", "devices.action"]) {
      expect(entries.find((entry) => entry.action === action)?.readback).toEqual([
        "conversation:devices.status",
        "conversation:devices.capture",
      ]);
    }
    for (const action of ["devices.control.claim", "devices.action"]) {
      expect(entries.find((entry) => entry.action === action)?.retry).toMatchObject({
        mode: "same-request",
        identityFields: ["requestId"],
      });
    }
  });
});

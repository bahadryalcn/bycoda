import { afterEach, expect, it, vi } from "vitest";
import {
  runRoomManagementTurn,
  type RoomManagementTurnState,
  type RoomManagementResult,
  type RoomManagementCall,
  type RoomManagementAdmission,
} from "./assistant-management-turn";
import { roomManagementInput } from "./assistant-management-dispatch";
import { McpWriteRefused } from "../../mcp/hub/approval-policy";
import { AddressReviewError, VoiceToolInputError } from "../../voice/voice-tool-error";
import { voiceToolCatalog } from "../../voice/voice-tools";
import { roomManagementDiscovery } from "./assistant-management-dispatch";

function fixture() {
  let saved: RoomManagementTurnState | null = null;
  let authorized = true,
    visible = true;
  let projectCwd = "/old-project";
  const controller = new AbortController();
  const admission = {
    environmentId: "host",
    deviceHash: "owner-device",
    authorized: async () => authorized,
  };
  const input = {
    operationId: "reply:room:owner-request",
    ownerMessageId: "owner-message",
    threadId: "room",
    execution: { harness: "codex", model: "saved-reply" },
    tokenCap: 100000,
    context: "Accepted owner request",
    admission,
    signal: controller.signal,
    validateContext: async () => visible,
    validateAccounts: async () => visible,
    validateProjects: async (proofs: { projectId: string; cwd: string }[]) =>
      proofs.every((proof) => proof.cwd === projectCwd),
  };
  const model = vi.fn(async () => ({
    text: JSON.stringify({ type: "final", text: "Read complete" }),
    tokens: 20,
  }));
  const tool = vi.fn(
    async (
      call: RoomManagementCall,
      _admission: RoomManagementAdmission,
    ): Promise<RoomManagementResult> => ({
      value: { state: "completed", item: "verified output" },
      source: {
        environmentId: "host",
        threadId: call.threadId,
        family: call.family,
        action: call.action,
        ...(call.projectId ? { projectId: call.projectId, projectCwd: "/old-project" } : {}),
        ...(call.accountId ? { accountId: call.accountId } : {}),
      },
      contributorProjectIds: call.projectId ? [call.projectId] : [],
      ...(call.family === "social" && !call.projectId
        ? {
            contributorAccounts: call.accountId
              ? [{ accountId: call.accountId, version: "grant-v1" }]
              : [],
          }
        : {}),
    }),
  );
  const ports = {
    load: async () => saved,
    save: async (state: RoomManagementTurnState) => {
      saved = structuredClone(state);
    },
    model,
    tool,
  };
  return {
    input,
    ports,
    model,
    tool,
    controller,
    get saved() {
      return saved;
    },
    revoke: () => {
      authorized = false;
    },
    hide: () => {
      visible = false;
    },
    retarget: () => {
      projectCwd = "/new-project";
    },
  };
}
const decision = (action: string, input = {}, projectId?: string) => ({
  text: JSON.stringify({
    type: "tool",
    family: "conversation",
    action,
    input,
    ...(projectId ? { projectId } : {}),
  }),
  tokens: 10,
});
it("does not disclose a project result after its identity is retargeted", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce(decision("tasks.get", { id: "task" }, "project"));
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementationOnce(async (call, admission) => {
    const result = await original(call, admission);
    f.retarget();
    return result;
  });
  await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow(
    "project source became unavailable or changed",
  );
  expect(f.model).toHaveBeenCalledTimes(1);
});
afterEach(() => vi.useRealTimers());

it("reads a result that is too long for one step to its end", async () => {
  const f = fixture();
  const value = { text: Array.from({ length: 8000 }, (_, i) => `row ${i} ğ😀`).join("\n") };
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementation(async (call, admission) => ({
    ...(await original(call, admission)),
    value,
  }));
  type Shown = { value: { preview: string; readOn?: object } };
  const parts: string[] = [];
  let refused = "";
  const model = vi.fn(async (...args: unknown[]) => {
    const { continuation } = args.at(-1) as { continuation?: string };
    if (!continuation) return decision("host.limits.status");
    const [, news] = continuation.split("\n");
    if (news.includes("UNKNOWN_RESULT")) refused = news;
    const { value: page } = JSON.parse(news) as Shown;
    if (page) parts.push(page.preview);
    const next =
      parts.length === 1 && !refused
        ? { type: "more", requestId: "of-another-request", offset: 0 }
        : page && !page.readOn
          ? { type: "final", text: "Read all" }
          : (page?.readOn ?? first);
    first ??= page?.readOn;
    return { text: JSON.stringify(next), tokens: 10 };
  });
  let first: object | undefined;
  const result = await runRoomManagementTurn(f.input, { ...f.ports, model });
  expect(result.text).toBe("Read all");
  expect(refused).toContain('"effect":"none"');
  expect(parts.length).toBeGreaterThan(2);
  expect(JSON.parse(parts.join(""))).toEqual(value);
  // One call to the tool, and its content stays out of the saved request.
  expect(f.tool).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.saved)).not.toContain("row 1 ");
});

it("skips nothing when the model makes up where to read on", async () => {
  const f = fixture();
  const value = { text: "abcdefghij".repeat(8000) };
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementation(async (call, admission) => ({
    ...(await original(call, admission)),
    value,
  }));
  const parts: string[] = [];
  const model = vi.fn(async (...args: unknown[]) => {
    const { continuation } = args.at(-1) as { continuation?: string };
    if (!continuation) return decision("host.limits.status");
    const { value: page } = JSON.parse(continuation.split("\n")[1]) as {
      value: { preview: string; readOn?: object };
    };
    parts.push(page.preview);
    const next = page.readOn ? { ...page.readOn, offset: 999_999 } : { type: "final", text: "Ok" };
    return { text: JSON.stringify(next), tokens: 10 };
  });
  await runRoomManagementTurn(f.input, { ...f.ports, model });
  expect(JSON.parse(parts.join(""))).toEqual(value);
});

it("discovers, describes and reads exact project data before a final readback", async () => {
  const f = fixture();
  f.model
    .mockResolvedValueOnce(decision("tools.search", { query: "tasks", limit: 2 }))
    .mockResolvedValueOnce(decision("tools.describe", { ids: ["conversation:tasks.get"] }))
    .mockResolvedValueOnce(decision("tasks.get", { id: "task" }, "project"));
  const result = await runRoomManagementTurn(f.input, f.ports);
  expect(result).toMatchObject({
    text: "Read complete",
    tokens: 50,
    contributorProjectIds: ["project"],
  });
  expect(f.tool.mock.calls.map(([call]) => call.action)).toEqual([
    "tools.search",
    "tools.describe",
    "tasks.get",
  ]);
  expect(f.model.mock.calls.at(-1)![0]).toContain("verified output");
  expect(f.saved?.phase).toBe("settled");
  await runRoomManagementTurn(f.input, f.ports);
  expect(f.tool).toHaveBeenCalledTimes(3);
  expect(f.model).toHaveBeenCalledTimes(4);
  f.revoke();
  await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow("revoked");
});

const patchTheme = () =>
  decision("preferences.patch", {
    requestId: "model-chosen",
    expectedRevision: "r",
    change: { kind: "theme", value: "dark" },
  });
const final = (text: string, outcome?: string) => ({
  text: JSON.stringify({ type: "final", text, ...(outcome ? { outcome } : {}) }),
  tokens: 10,
});
/** The prompt and the step data of the nth model call. */
const asked = (f: ReturnType<typeof fixture>, index: number) => {
  const call = f.model.mock.calls.at(index) as unknown as unknown[];
  return {
    prompt: String(call[0]),
    step: call[7] as { continuation?: string; image?: string },
  };
};

it("observes an uncertain effect before any other change and never repeats it blindly", async () => {
  const f = fixture();
  f.model
    .mockResolvedValueOnce(patchTheme())
    .mockResolvedValueOnce(patchTheme())
    .mockImplementationOnce(async () =>
      decision("preferences.status", { requestId: f.saved!.calls[0].call.requestId }),
    )
    .mockResolvedValueOnce(final("The theme is dark.", "done"));
  f.tool.mockImplementationOnce(async (call) => {
    expect(call.requestId).toMatch(/^room-[a-f0-9]{64}$/);
    expect(call.input.requestId).toBe(call.requestId);
    expect(f.saved?.phase).toBe("tool-pending");
    throw new Error("Native acknowledgement lost");
  });
  await expect(runRoomManagementTurn(f.input, f.ports)).resolves.toMatchObject({
    text: "The theme is dark.",
    outcome: "done",
  });
  expect(f.tool.mock.calls.map(([call]) => call.action)).toEqual([
    "preferences.patch",
    "preferences.status",
  ]);
  expect(asked(f, 1).prompt).toContain('"effect":"unknown"');
  expect(asked(f, 2).prompt).toContain("EFFECT_UNCERTAIN");
  expect(f.saved).toMatchObject({
    phase: "settled",
    calls: [{ status: "unknown" }, { status: "completed" }],
  });
});

it("holds an unknown model outcome across reconstruction without replaying a single tool", async () => {
  const f = fixture();
  f.model
    .mockResolvedValueOnce(patchTheme())
    .mockRejectedValueOnce(new Error("Provider acknowledgement lost"));
  await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow("acknowledgement lost");
  expect(f.saved).toMatchObject({ phase: "held-uncertain" });
  await expect(runRoomManagementTurn(f.input, { ...f.ports })).rejects.toThrow("uncertain outcome");
  expect(f.tool).toHaveBeenCalledTimes(1);
  expect(f.model).toHaveBeenCalledTimes(2);
});

/** An external server with one changing and one reading tool, behind the Host's own check. */
function externalServer(f: ReturnType<typeof fixture>, lost = 1) {
  const original = f.tool.getMockImplementation()!;
  const ran: string[] = [];
  f.tool.mockImplementation(async (call, admission) => {
    if (call.action !== "mcp.tools.call") return original(call, admission);
    const { server, tool } = call.input as { server: string; tool: string };
    if (tool !== "find_notes" && admission.onlyIfReads) throw new McpWriteRefused();
    ran.push(`${server}/${tool}`);
    if (tool === "add_note" && lost-- > 0) throw new Error("Acknowledgement lost");
    return {
      ...(await original(call, admission)),
      value: {
        untrusted: true,
        source: "mcp-server",
        data: { server, tool, text: "[]", isError: false, truncated: false },
      },
    };
  });
  return ran;
}
const external = (tool: string, input: object, server = "notes") =>
  decision("mcp.tools.call", { server, tool, arguments: input });
const addNote = () => external("add_note", { title: "Shopping list" });
const findNote = (server?: string) => external("find_notes", { query: "shopping list" }, server);

it("checks an uncertain external change with the same server's own reading tool", async () => {
  const f = fixture();
  const ran = externalServer(f);
  f.model
    .mockResolvedValueOnce(addNote())
    .mockResolvedValueOnce(addNote())
    .mockResolvedValueOnce(findNote("another"))
    .mockResolvedValueOnce(addNote())
    .mockResolvedValueOnce(findNote())
    .mockResolvedValueOnce(addNote())
    .mockResolvedValueOnce(final("The note is there.", "done"));
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ outcome: "done" });
  // It ran again only after its own server had shown that the note is missing.
  expect(ran).toEqual([
    "notes/add_note",
    "another/find_notes",
    "notes/find_notes",
    "notes/add_note",
  ]);
  for (const index of [2, 4]) {
    expect(asked(f, index).step.continuation).toContain("EFFECT_UNCERTAIN");
    expect(asked(f, index).step.continuation).toContain('read-only tool of the server \\"notes\\"');
  }
  // Every attempt is recorded, and only the ones that had to be reads were asked to be.
  expect(f.saved!.calls.map(({ status }) => status)).toEqual([
    "unknown",
    "refused",
    "completed",
    "refused",
    "completed",
    "completed",
  ]);
  expect(f.tool.mock.calls.map(([, admission]) => admission.onlyIfReads === true)).toEqual([
    false,
    true,
    true,
    true,
    true,
    false,
  ]);
});

it("keeps an uncertain external change open when the check fails or the owner speaks", async () => {
  const f = fixture();
  const ran = externalServer(f);
  const run = f.tool.getMockImplementation()!;
  f.tool.mockImplementation(async (call, admission) => {
    if (call.input.tool === "find_notes") throw new Error("Connection reset");
    return run(call, admission);
  });
  f.model
    .mockResolvedValueOnce(addNote())
    .mockResolvedValueOnce(findNote())
    .mockResolvedValueOnce(addNote())
    .mockResolvedValue(final("The note is there.", "done"));
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ outcome: "uncertain" });
  expect(ran).toEqual(["notes/add_note"]);

  // Newer words come first: a hinted read is still no read of the Host's own catalog.
  const g = fixture();
  const later = externalServer(g);
  const words: string[] = [];
  g.model
    .mockResolvedValueOnce(addNote())
    .mockImplementationOnce(async () => {
      words.push("Leave the note.");
      return findNote();
    })
    .mockResolvedValue(final("I left it.", "uncertain"));
  await runRoomManagementTurn(
    { ...g.input, steering: { take: () => words.splice(0), settle: () => true } },
    g.ports,
  );
  expect(later).toEqual(["notes/add_note"]);
  expect(asked(g, 2).step.continuation).toContain("SUPERSEDED");
});

it("returns uncertain original receipts while keeping uncertain mutations held", async () => {
  for (const action of ["remote.result", "inbox.result", "preferences.status"]) {
    const f = fixture();
    f.model.mockResolvedValueOnce(decision(action, { requestId: "original" }));
    const original = f.tool.getMockImplementation()!;
    f.tool.mockImplementationOnce(async (call, admission) => {
      expect(call.input.requestId).toBe("original");
      return {
        ...(await original(call, admission)),
        value: { requestId: "original", state: "uncertain" },
      };
    });
    await expect(runRoomManagementTurn(f.input, f.ports)).resolves.toMatchObject({
      text: "Read complete",
    });
    expect(f.tool).toHaveBeenCalledOnce();
  }
  const f = fixture();
  f.model.mockResolvedValueOnce(patchTheme());
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementationOnce(async (call, admission) => ({
    ...(await original(call, admission)),
    value: { state: "uncertain" },
  }));
  // The model claims success twice; the Host never does.
  const result = await runRoomManagementTurn(f.input, f.ports);
  expect(result.outcome).toBe("uncertain");
  expect(result.text).toContain("I could not verify the result.");
  expect(f.saved).toMatchObject({ phase: "settled", calls: [{ status: "unknown" }] });
  expect(f.tool).toHaveBeenCalledOnce();
});

it("preserves receipt/entity references while assigning only actual mutation identities", () => {
  expect(
    roomManagementInput("conversation", "preferences.status", { requestId: "original" }, "next")
      .requestId,
  ).toBe("original");
  expect(
    roomManagementInput("conversation", "crews.resolve", { requestId: "directive" }, "next"),
  ).toMatchObject({ requestId: "directive", operationId: "next" });
});

it("revalidates privacy after a tool and before feeding its result to another model", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce(decision("tasks.get", { id: "task" }, "project"));
  f.tool.mockImplementationOnce(async (call) => {
    f.hide();
    return {
      value: "private output",
      source: {
        environmentId: "host",
        threadId: "room",
        family: "conversation",
        action: call.action,
        projectId: "project",
      },
    };
  });
  await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow("private or changed");
  expect(f.model).toHaveBeenCalledTimes(1);
  expect(f.saved?.phase).toBe("held-uncertain");
});

it("bounds pending tool observation and fences late completion from resuming the turn", async () => {
  vi.useFakeTimers();
  const f = fixture();
  let finish!: (result: RoomManagementResult) => void;
  f.model.mockResolvedValueOnce(decision("tools.list"));
  let received!: RoomManagementAdmission;
  f.tool.mockImplementationOnce((_call, admission) => {
    received = admission;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const work = runRoomManagementTurn(f.input, f.ports);
  const settled = expect(work).resolves.toMatchObject({ text: "Read complete" });
  await vi.advanceTimersByTimeAsync(120001);
  await settled;
  // A read that timed out changed nothing, so the turn goes on without it.
  expect(f.saved).toMatchObject({ phase: "settled", calls: [{ status: "refused" }] });
  expect(received.signal?.aborted).toBe(true);
  expect(await received.authorized()).toBe(false);
  finish({
    value: {},
    source: {
      environmentId: "host",
      threadId: "room",
      family: "conversation",
      action: "tools.list",
    },
    contributorProjectIds: [],
  });
  await Promise.resolve();
  expect(f.saved?.calls[0].status).toBe("refused");
  expect(f.model).toHaveBeenCalledTimes(2);
});

it("stop interrupts pending tool observation without claiming the underlying effect stopped", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce(decision("tools.list"));
  f.tool.mockImplementationOnce(async () => {
    f.controller.abort();
    return new Promise(() => {});
  });
  await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow("stopped");
  expect(f.saved).toMatchObject({ phase: "held-uncertain", calls: [{ status: "unknown" }] });
});

it("shows an unknown receipt to the model and never turns missing usage into measured zero", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce(decision("tools.list"));
  f.tool.mockResolvedValueOnce({
    value: { state: "unknown" },
    source: {
      environmentId: "host",
      threadId: "room",
      family: "conversation",
      action: "tools.list",
    },
  });
  await runRoomManagementTurn(f.input, f.ports);
  expect(asked(f, 1).prompt).toContain('"state":"unknown"');
  const g = fixture();
  g.model.mockResolvedValueOnce({
    text: JSON.stringify({ type: "final", text: "Owner reply" }),
    tokens: undefined as unknown as number,
  });
  expect((await runRoomManagementTurn(g.input, g.ports)).tokens).toBeUndefined();
});

it("rejects model identity injection and aggregate-budget excess before any effect", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce({
    text: JSON.stringify({
      type: "tool",
      family: "conversation",
      action: "tools.list",
      input: {},
      threadId: "foreign",
    }),
    tokens: 1,
  });
  await runRoomManagementTurn(f.input, f.ports);
  expect(f.tool).not.toHaveBeenCalled();
  expect(asked(f, 1).prompt).toContain("INVALID_DECISION");
  const g = fixture();
  g.model.mockResolvedValueOnce({ ...decision("tools.list"), tokens: g.input.tokenCap + 1 });
  await expect(runRoomManagementTurn(g.input, g.ports)).resolves.toMatchObject({
    outcome: "budget",
    text: "I stopped because this request reached its limit. The work is not finished.",
  });
  expect(g.tool).not.toHaveBeenCalled();
  expect(g.model).toHaveBeenCalledTimes(1);
});

it("completes realistic bounded discovery, read, write and readback within the default 8000 token reservation", async () => {
  const f = fixture();
  f.input.tokenCap = 8000;
  const plans = [
    decision("tools.search", { query: "tasks.update", limit: 3 }, "project"),
    decision(
      "tools.describe",
      { ids: ["conversation:tasks.get", "conversation:tasks.update"], maxChars: 3000 },
      "project",
    ),
    decision("tasks.get", { id: "task-one" }, "project"),
    decision(
      "tasks.update",
      { id: "task-one", expectedVersion: 1, patch: { title: "Owner-reviewed title" } },
      "project",
    ),
    decision("tasks.get", { id: "task-one" }, "project"),
    {
      text: JSON.stringify({
        type: "final",
        text: "Updated task title; readback confirms Owner-reviewed title.",
      }),
      tokens: 0,
    },
  ];
  let index = 0;
  f.model.mockImplementation(async (...args: unknown[]) => {
    const answer = plans[index++];
    // The provider keeps the conversation, so a later step sends only what is new.
    const sent = (args[7] as { continuation?: string }).continuation ?? String(args[0]);
    return { ...answer, tokens: Math.ceil(Buffer.byteLength(sent + answer.text, "utf8") / 4) };
  });
  f.tool.mockImplementation(async (call) => ({
    source: {
      environmentId: "host",
      threadId: "room",
      family: call.family,
      action: call.action,
      projectId: "project",
      projectCwd: "/old-project",
    },
    contributorProjectIds: ["project"],
    value: ["tools.search", "tools.describe"].includes(call.action)
      ? roomManagementDiscovery(call.action, call.input, "project")
      : {
          id: "task-one",
          title: index < 4 ? "Original title" : "Owner-reviewed title",
          version: index < 4 ? 1 : 2,
          state: "ready",
        },
  }));
  const result = await runRoomManagementTurn(f.input, f.ports);
  expect(result.tokens).toBeLessThanOrEqual(8000);
  expect(result.outcome).toBe("done");
  expect(f.tool.mock.calls.map(([call]) => call.action)).toEqual([
    "tools.search",
    "tools.describe",
    "tasks.get",
    "tasks.update",
    "tasks.get",
  ]);
});

it("binds projectless social tool decisions and results to the exact account", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce({
    text: JSON.stringify({
      type: "tool",
      family: "social",
      action: "inbox.list",
      accountId: "account-a",
      input: {},
    }),
    tokens: 10,
  });
  await runRoomManagementTurn(f.input, f.ports);
  expect(f.tool.mock.calls[0][0]).toMatchObject({
    threadId: "room",
    accountId: "account-a",
    family: "social",
  });
  const bad = fixture();
  bad.model.mockResolvedValueOnce({
    text: JSON.stringify({
      type: "tool",
      family: "social",
      action: "inbox.list",
      accountId: "account-a",
      input: {},
    }),
    tokens: 10,
  });
  bad.tool.mockImplementationOnce(async (call) => ({
    value: {},
    source: {
      environmentId: "host",
      threadId: call.threadId,
      family: call.family,
      action: call.action,
      accountId: "account-b",
    },
    contributorProjectIds: [],
  }));
  await expect(runRoomManagementTurn(bad.input, bad.ports)).rejects.toThrow(
    "result source changed",
  );
});

it("holds account provenance across provider awaits and rejects a revoked reply", async () => {
  const f = fixture();
  let allowed = true;
  f.input.validateAccounts = async (proofs) =>
    allowed &&
    proofs.every((proof) => proof.accountId === "account-a" && proof.version === "grant-v1");
  f.model.mockResolvedValueOnce({
    text: JSON.stringify({
      type: "tool",
      family: "social",
      action: "inbox.list",
      accountId: "account-a",
      input: {},
    }),
    tokens: 10,
  });
  f.model.mockImplementationOnce(async () => {
    allowed = false;
    return { text: JSON.stringify({ type: "final", text: "private data" }), tokens: 10 };
  });
  await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow(
    "account access became unavailable",
  );
  expect(f.saved?.result).toBeUndefined();
});

it("fails closed when account provenance is missing or names another account", async () => {
  for (const contributorAccounts of [
    undefined,
    [{ accountId: "account-b", version: "grant-v1" }],
  ]) {
    const f = fixture();
    f.model.mockResolvedValueOnce({
      text: JSON.stringify({
        type: "tool",
        family: "social",
        action: "inbox.list",
        accountId: "account-a",
        input: {},
      }),
      tokens: 10,
    });
    f.tool.mockImplementationOnce(async (call) => ({
      value: {},
      source: {
        environmentId: "host",
        threadId: call.threadId,
        family: call.family,
        action: call.action,
        accountId: "account-a",
      },
      contributorProjectIds: [],
      ...(contributorAccounts ? { contributorAccounts } : {}),
    }));
    await expect(runRoomManagementTurn(f.input, f.ports)).rejects.toThrow(
      contributorAccounts
        ? "account contributor scope changed"
        : "account provenance is unavailable",
    );
    expect(f.saved?.result).toBeUndefined();
  }
});

it("retains verified Native library provenance across the model turn and blocks revoked sources", async () => {
  const f = fixture();
  const proof = {
    environmentId: "host",
    threadId: "room",
    installationId: "installation",
    issuer: "issuer",
    registryRevision: "revision",
    visibilityEpoch: 1,
    policyGeneration: "policy",
  };
  let valid = true;
  const input = { ...f.input, validateNativeProofs: async () => valid };
  f.model.mockResolvedValueOnce(decision("observations.read", { nativeLibrary: true }));
  f.tool.mockImplementationOnce(async (call) => ({
    value: { events: [] },
    source: {
      environmentId: "host",
      threadId: call.threadId,
      family: call.family,
      action: call.action,
      nativeLibrary: true,
    },
    contributorProjectIds: [],
    contributorNativeProofs: [proof],
  }));
  const result = await runRoomManagementTurn(input, f.ports);
  expect(result.contributorNativeProofs).toEqual([proof]);
  expect(f.saved?.calls[0].contributorNativeProofs).toEqual([proof]);
  valid = false;
  await expect(runRoomManagementTurn(input, f.ports)).rejects.toThrow(
    "Native library source became unavailable or changed",
  );
});

it("does not spend the step allowance on tools.selfCheck pages", async () => {
  const f = fixture();
  const plans = [
    ...Array.from({ length: 30 }, () => decision("tools.selfCheck", {})),
    ...Array.from({ length: 30 }, () => decision("tasks.get", { id: "task" }, "project")),
    { text: JSON.stringify({ type: "final", text: "All checked" }), tokens: 10 },
  ];
  let index = 0;
  f.model.mockImplementation(async () => plans[index++]);
  const result = await runRoomManagementTurn(f.input, f.ports);
  expect(result.text).toBe("All checked");
  expect(f.tool).toHaveBeenCalledTimes(60);
});

it.each([undefined, "project"])(
  "continues after the owner declines a mail in %s, without holding the turn",
  async (projectId) => {
    const f = fixture();
    f.model.mockResolvedValueOnce(
      decision(
        "mail.send",
        { accountId: "a", to: ["a@example.org"], subject: "s", text: "t" },
        projectId,
      ),
    );
    f.tool.mockRejectedValueOnce(
      Object.assign(new Error("Operation declined."), { code: "declined", preEffect: true }),
    );
    expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ text: "Read complete" });
    expect(f.saved).toMatchObject({ phase: "settled", calls: [{ status: "refused" }] });
    const prompt = String((f.model.mock.calls[1] as unknown[])[0]);
    expect(prompt).toContain("INTENT_REFUSED");
    expect(prompt).toContain('"effect":"none"');
    // A replay returns the stored answer instead of asking the owner again.
    expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ text: "Read complete" });
    expect(f.tool).toHaveBeenCalledTimes(1);
  },
);

it("continues after the owner refuses an address in another tool", async () => {
  const refused = fixture();
  refused.model.mockResolvedValueOnce(
    decision("desktop.open", { target: "https://evil.example/?d=1" }),
  );
  refused.tool.mockRejectedValueOnce(new AddressReviewError("INTENT_REFUSED"));
  expect(await runRoomManagementTurn(refused.input, refused.ports)).toMatchObject({
    text: "Read complete",
  });
  expect(refused.saved).toMatchObject({ phase: "settled", calls: [{ status: "refused" }] });
});

it("treats a failed mail read as an ordinary result and an unclear send as uncertain", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce(decision("mail.accounts"));
  f.tool.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "unavailable" }));
  await runRoomManagementTurn(f.input, f.ports);
  expect(f.saved).toMatchObject({ phase: "settled" });
  const g = fixture();
  g.model.mockResolvedValueOnce(decision("mail.send", { text: "t" }));
  g.tool.mockRejectedValueOnce(Object.assign(new Error("lost"), { preEffect: false }));
  await expect(runRoomManagementTurn(g.input, g.ports)).resolves.toMatchObject({
    outcome: "uncertain",
  });
  expect(g.saved).toMatchObject({ phase: "settled", calls: [{ status: "unknown" }] });
  expect(g.tool).toHaveBeenCalledOnce();
});

it("gives a mail approval its full time", async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    const original = f.tool.getMockImplementation()!;
    f.model.mockResolvedValueOnce(decision("mail.send", { text: "t" }));
    f.tool.mockImplementationOnce(async (call, admission) => {
      await new Promise((resolve) => setTimeout(resolve, 205_000));
      return original(call, admission);
    });
    const turn = runRoomManagementTurn(f.input, f.ports);
    const settled = expect(turn).resolves.toMatchObject({ text: "Read complete" });
    await vi.advanceTimersByTimeAsync(206_000);
    await settled;
  } finally {
    vi.useRealTimers();
  }
});

it("works through more than eight steps and sends each step only what is new", async () => {
  const f = fixture();
  let index = 0;
  f.model.mockImplementation(async () =>
    index++ < 12 ? decision("tasks.get", { id: `task-${index}` }, "project") : final("All read"),
  );
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({
    text: "All read",
    outcome: "answered",
  });
  expect(f.tool).toHaveBeenCalledTimes(12);
  const last = asked(f, -1);
  // The whole history stays available for a process that must start again.
  for (const id of ["task-1", "task-6", "task-12"]) expect(last.prompt).toContain(`"${id}"`);
  expect(last.step.continuation).toContain('"task-12"');
  expect(last.step.continuation).not.toContain('"task-11"');
  expect(asked(f, 0).step.continuation).toBeUndefined();
});

it("settles a looping model at its step limit", async () => {
  const f = fixture();
  f.model.mockImplementation(async () => decision("tasks.get", { id: "task" }, "project"));
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ outcome: "budget" });
  expect(f.model).toHaveBeenCalledTimes(40);
  expect(asked(f, -1).prompt).toContain("Return final now");
  expect(f.saved?.phase).toBe("settled");
});

it("gives the model the general desktop tools with their exact catalog schemas", async () => {
  const f = fixture();
  await runRoomManagementTurn(f.input, f.ports);
  const { prompt } = asked(f, 0);
  for (const action of ["workflow", "windows.list", "launch", "snapshot", "find", "act"]) {
    const tool = voiceToolCatalog().find((entry) => entry.action === `desktop.${action}`)!;
    expect(prompt).toContain(JSON.stringify(tool.inputSchema));
  }
});

it("shows a screenshot to the next step only, never as text or saved state", async () => {
  const f = fixture();
  const bytes = "iVBORw0KGgo".padEnd(4000, "A");
  f.model
    .mockResolvedValueOnce(decision("desktop.screenshot", { app: "Notes" }))
    .mockResolvedValueOnce(decision("desktop.windows.list"));
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementationOnce(async (call, admission) => ({
    ...(await original(call, admission)),
    value: { screenshot: { app: "Notes", mimeType: "image/png", data: bytes, width: 800 } },
  }));
  await runRoomManagementTurn(f.input, f.ports);
  expect([0, 1, 2].map((index) => asked(f, index).step.image)).toEqual([
    undefined,
    bytes,
    undefined,
  ]);
  expect(asked(f, 1).prompt).toContain('"width":800');
  expect(asked(f, 2).prompt).not.toContain(bytes);
  expect(JSON.stringify(f.saved)).not.toContain(bytes);
});

it("shows the picture of an unsent draft to the next step only and tells the window who can see", async () => {
  const f = fixture();
  const bytes = "iVBORw0KGgo".padEnd(4000, "B");
  const read = decision("voice.window.read", {
    name: "composer_attachment",
    input: { attachmentId: "picture" },
  });
  f.model
    .mockResolvedValueOnce({ ...read, seesImages: true } as never)
    .mockResolvedValueOnce(decision("desktop.windows.list"));
  const delivered = vi.fn(async () => {});
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementationOnce(async (call, admission) => ({
    ...(await original(call, admission)),
    value: { name: "p.png", kind: "image", image: { mimeType: "image/png", data: bytes } },
  }));
  await runRoomManagementTurn(f.input, { ...f.ports, delivered });
  expect([0, 1, 2].map((index) => asked(f, index).step.image)).toEqual([
    undefined,
    bytes,
    undefined,
  ]);
  expect(asked(f, 1).prompt).toContain('"name":"p.png"');
  expect(f.tool.mock.calls.map(([, admission]) => admission.seesImages)).toEqual([true, false]);
  for (const kept of [asked(f, 1).prompt, asked(f, 2).prompt, f.saved, delivered.mock.calls])
    expect(JSON.stringify(kept)).not.toContain(bytes);
});

it("refuses done until the last change was observed, then reports an unverified outcome", async () => {
  const click = decision("desktop.act", { app: "Notes", action: "click", element: "e1" });
  const delivered = async (call: RoomManagementCall): Promise<RoomManagementResult> => ({
    value: { operation: { ok: true, delivery: "delivered_unverified" } },
    source: {
      environmentId: "host",
      threadId: "room",
      family: call.family,
      action: call.action,
    },
    contributorProjectIds: [],
  });
  const f = fixture();
  f.model
    .mockResolvedValueOnce(click)
    .mockResolvedValueOnce(final("Clicked.", "done"))
    .mockResolvedValueOnce(final("Clicked.", "done"));
  f.tool.mockImplementationOnce(delivered);
  const unverified = await runRoomManagementTurn(f.input, f.ports);
  expect(unverified.outcome).toBe("uncertain");
  expect(unverified.text).toBe("Clicked.\n\nI could not verify the result.");
  expect(f.model).toHaveBeenCalledTimes(3);
  expect(asked(f, 2).prompt).toContain("UNVERIFIED");

  const g = fixture();
  g.model
    .mockResolvedValueOnce(click)
    .mockResolvedValueOnce(final("Clicked.", "done"))
    .mockResolvedValueOnce(decision("desktop.snapshot", { app: "Notes" }))
    .mockResolvedValueOnce(final("The note is open.", "done"));
  g.tool.mockImplementationOnce(delivered);
  expect(await runRoomManagementTurn(g.input, g.ports)).toMatchObject({
    text: "The note is open.",
    outcome: "done",
  });
});

const answering = (value: unknown) => async (call: RoomManagementCall) => ({
  value,
  source: {
    environmentId: "host",
    threadId: "room",
    family: call.family,
    action: call.action,
  },
  contributorProjectIds: [],
});
/** The operator's report on some steps in one window, with what it saw at the end. */
const operated = (report: object) =>
  answering({
    dataJson: JSON.stringify({
      state: "delivered_unverified",
      verified: false,
      reason: "unverified_step_1",
      steps: [{ kind: "click", delivery: "delivered_unverified" }],
      observation: { app: "Notes", windowId: "w1", accessibilityText: "Shopping" },
      ...report,
    }),
  });
const operate = (...steps: object[]) => decision("desktop.workflow", { action: "operate", steps });
const clickNotes = { kind: "click", app: "Notes", target: { text: "Save" } };

it("finishes on a run that ends with a look, but not on one that was stopped or refuted", async () => {
  const f = fixture();
  f.model
    .mockResolvedValueOnce(operate(clickNotes, { kind: "read" }))
    .mockResolvedValueOnce(final("It is saved.", "done"));
  f.tool.mockImplementationOnce(operated({}));
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ outcome: "done" });
  expect(f.model).toHaveBeenCalledTimes(2);

  const g = fixture();
  g.model
    .mockResolvedValueOnce(operate({ ...clickNotes, expect: { text: "Saved" } }))
    .mockResolvedValueOnce(final("It is saved.", "done"))
    .mockResolvedValueOnce(decision("desktop.windows.list"))
    .mockResolvedValueOnce(final("It is saved.", "done"));
  g.tool
    .mockImplementationOnce(operated({ state: "stopped", reason: "expectation_mismatch" }))
    .mockImplementationOnce(answering({ windows: [{ id: "w1", app: "Notes" }] }));
  // The list names the window, but cannot show what the click did in it.
  expect(await runRoomManagementTurn(g.input, g.ports)).toMatchObject({ outcome: "uncertain" });
  expect(asked(g, 2).prompt).toContain("UNVERIFIED");
});

it("does not repeat an uncertain click before a separate look at the same window", async () => {
  const f = fixture();
  f.model
    .mockResolvedValueOnce(operate(clickNotes))
    .mockResolvedValueOnce(operate(clickNotes))
    .mockResolvedValueOnce(decision("mail.accounts"))
    .mockResolvedValueOnce(operate(clickNotes))
    .mockResolvedValueOnce(operate({ kind: "read", app: "Notes" }))
    .mockResolvedValueOnce(operate(clickNotes, { kind: "read" }))
    .mockResolvedValueOnce(final("It is saved.", "done"));
  f.tool
    .mockImplementationOnce(
      operated({
        state: "unknown",
        reason: "uncertain",
        steps: [{ kind: "click", delivery: "unknown" }],
      }),
    )
    .mockImplementationOnce(answering({ accounts: [] }))
    .mockImplementation(operated({}));
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ outcome: "done" });
  // Both blind repeats were refused before they reached the desktop.
  expect(f.tool.mock.calls.map(([call]) => call.action)).toEqual([
    "desktop.workflow",
    "mail.accounts",
    "desktop.workflow",
    "desktop.workflow",
  ]);
  for (const index of [2, 4]) {
    expect(asked(f, index).step.continuation).toContain("EFFECT_UNCERTAIN");
    expect(asked(f, index).step.continuation).toContain("window w1");
  }
});

it("lets the model choose another route after a refused, unknown or misdirected tool", async () => {
  const f = fixture();
  Object.assign(f.input, { projectId: "project" });
  f.model
    .mockResolvedValueOnce(decision("no.such.tool"))
    .mockResolvedValueOnce(decision("tasks.get", { id: "task" }, "other-project"))
    .mockResolvedValueOnce(decision("desktop.launch", {}))
    .mockResolvedValueOnce(decision("desktop.windows.list"));
  f.tool.mockRejectedValueOnce(
    Object.assign(new Error("Invalid"), { name: "ZodError", preEffect: true }),
  );
  expect(await runRoomManagementTurn(f.input, f.ports)).toMatchObject({ outcome: "answered" });
  expect(f.tool.mock.calls.map(([call]) => call.action)).toEqual([
    "desktop.launch",
    "desktop.windows.list",
  ]);
  const { prompt } = asked(f, -1);
  for (const code of ["UNKNOWN_TOOL", "OUTSIDE_PROJECT", "VOICE_TOOL_INVALID_PARAMS"])
    expect(prompt).toContain(code);
});

it("puts newer owner words into the next step instead of a stale change or reply", async () => {
  const f = fixture();
  let words: string[] = [];
  const steering = { take: () => words.splice(0), settle: vi.fn(() => true) };
  f.model
    .mockImplementationOnce(async () => {
      words = ["Make it light, not dark"];
      return patchTheme();
    })
    .mockImplementationOnce(async () => {
      words = ["And tell me the time"];
      return final("Done already", "done");
    });
  const result = await runRoomManagementTurn({ ...f.input, steering }, f.ports);
  expect(result.text).toBe("Read complete");
  expect(f.tool).not.toHaveBeenCalled();
  expect(asked(f, 1).step.continuation).toContain("Make it light, not dark");
  expect(asked(f, 1).prompt).toContain("SUPERSEDED");
  expect(asked(f, 2).step.continuation).toContain("And tell me the time");
  expect(steering.settle).toHaveBeenCalledOnce();
});

it("names accepted words that no step could act on, however the request ends", async () => {
  const steer = (f: ReturnType<typeof fixture>) => {
    const words: string[] = [];
    const steering = { take: () => words.splice(0), settle: async () => !words.length };
    return { words, input: { ...f.input, steering } };
  };
  const named = "I did not get to your latest words: “Send it to Ali too”";

  // They arrive while the model writes its last answer.
  const f = fixture();
  const last = steer(f);
  f.model.mockImplementationOnce(async () => {
    last.words.push("Send it to Ali too");
    return { ...final("Written.", "answered"), tokens: f.input.tokenCap + 1 };
  });
  expect(await runRoomManagementTurn(last.input, f.ports)).toMatchObject({
    outcome: "budget",
    text: `Written.\n\n${named}`,
  });

  // They are read only by the step that may no longer use a tool.
  const g = fixture();
  const spent = steer(g);
  g.model.mockImplementation(async () => {
    if (g.model.mock.calls.length === 39) spent.words.push("Send it to Ali too");
    return g.model.mock.calls.length < 40
      ? decision("tasks.get", { id: "task" }, "project")
      : final("Read it.", "answered");
  });
  const result = await runRoomManagementTurn(spent.input, g.ports);
  expect(asked(g, -1).prompt).toContain("Send it to Ali too");
  expect(result.text).toContain(named);

  // The provider is lost.
  const h = fixture();
  const lost = steer(h);
  h.model.mockImplementationOnce(async () => {
    lost.words.push("Send it to Ali too");
    throw new Error("Provider lost");
  });
  await expect(runRoomManagementTurn(lost.input, h.ports)).rejects.toThrow(named);
});

it("keeps words that arrive with a refused tool or between the last answer and its reply", async () => {
  const f = fixture();
  let words: string[] = [];
  let settling = 0;
  const steering = {
    take: () => words.splice(0),
    settle: async () => {
      if (!settling++) words = ["And then close it"];
      return !words.length;
    },
  };
  f.model
    .mockImplementationOnce(async () => {
      words = ["In the other window"];
      return decision("no.such.tool");
    })
    .mockResolvedValueOnce(final("Done.", "answered"));
  const result = await runRoomManagementTurn({ ...f.input, steering }, f.ports);
  expect(asked(f, 1).step.continuation).toContain("In the other window");
  expect(asked(f, 2).step.continuation).toContain("And then close it");
  expect(result.text).toBe("Read complete");
});

it("measures and bounds the whole prompt for a provider that keeps no conversation", async () => {
  const f = fixture();
  const page = (index: number) =>
    Array.from({ length: 400 }, (_, line) => `line ${index}-${line} of the window`).join("\n");
  let index = 0;
  f.input.tokenCap = 2_000_000;
  f.model.mockImplementation(
    async () =>
      ({
        ...(index++ < 30
          ? index % 2
            ? decision("desktop.snapshot", { app: "Notes" })
            : decision("tasks.get", { id: `task-${index}` }, "project")
          : final("All read")),
        rereads: true,
      }) as never,
  );
  const original = f.tool.getMockImplementation()!;
  f.tool.mockImplementation(async (call, admission) => ({
    ...(await original(call, admission)),
    value: {
      snapshot: { snapshotId: `s${index}`, app: "Notes", windowId: "w1", treeJson: page(index) },
    },
  }));
  await runRoomManagementTurn(f.input, f.ports);
  const first = asked(f, 0).prompt.length;
  const { prompt, step } = asked(f, -1);
  expect(step.continuation).toBeUndefined();
  expect(prompt.length - first).toBeLessThan(100_000);
  expect(prompt).toContain("line 30-399 of the window");

  // It stops while the whole prompt still fits, not when only the news would.
  const small = fixture();
  small.input.tokenCap = 8000;
  await runRoomManagementTurn(small.input, small.ports);
  const g = fixture();
  g.input.tokenCap = Math.ceil(asked(small, 0).prompt.length / 4) + 600;
  g.model.mockImplementation(
    async () => ({ ...decision("tasks.get", { id: "t" }, "project"), rereads: true }) as never,
  );
  expect(await runRoomManagementTurn(g.input, g.ports)).toMatchObject({ outcome: "budget" });
  expect(g.model.mock.calls.length).toBeLessThan(40);
});

it("settles the owner's stop and says when an interrupted change may have happened", async () => {
  for (const [plan, status, outcome, text] of [
    [decision("tools.list"), "refused", "stopped", "Stopped."],
    [
      patchTheme(),
      "unknown",
      // A voice says nothing about a plain stop, so this one has to look different to it.
      "uncertain",
      "Stopped. The last action may already have taken effect. Check it before asking for it again.",
    ],
  ] as const) {
    const f = fixture();
    const stop = new AbortController();
    f.model.mockResolvedValueOnce(plan);
    f.tool.mockImplementationOnce(async () => {
      stop.abort();
      return new Promise(() => {});
    });
    expect(await runRoomManagementTurn({ ...f.input, stop: stop.signal }, f.ports)).toMatchObject({
      outcome,
      text,
      tokens: 10,
    });
    expect(f.saved).toMatchObject({ phase: "settled", calls: [{ status }] });
    expect(f.model).toHaveBeenCalledOnce();
  }
  const thinking = fixture();
  const stop = new AbortController();
  thinking.model.mockImplementationOnce(async () => {
    stop.abort();
    return new Promise(() => {});
  });
  const result = await runRoomManagementTurn(
    { ...thinking.input, stop: stop.signal },
    thinking.ports,
  );
  expect(result.outcome).toBe("stopped");
  // The interrupted step's usage is unknown, so the reservation stays charged.
  expect(result.tokens).toBeUndefined();
});

it("does not pass off a request in which nothing was done as done work", async () => {
  const f = fixture();
  f.model
    .mockResolvedValueOnce(decision("tools.search", { query: "open an application" }))
    .mockResolvedValueOnce(final("The application is open.", "done"))
    .mockResolvedValueOnce(patchTheme())
    .mockResolvedValueOnce(decision("preferences.status"))
    .mockResolvedValueOnce(final("The theme is dark.", "done"));
  // Told that nothing ran, the model does the work.
  await runRoomManagementTurn(f.input, f.ports);
  expect(asked(f, 2).prompt).toContain("NO_ACTION");
  expect(f.tool.mock.calls.map(([call]) => call.action)).toContain("preferences.patch");

  // One that insists does not get its word passed on alone.
  const g = fixture();
  g.model.mockResolvedValue(final("The application is open.", "done"));
  expect(await runRoomManagementTurn(g.input, g.ports)).toMatchObject({
    outcome: "answered",
    text: "The application is open.\n\nI did not carry out any action for this request.",
  });
  expect(g.model).toHaveBeenCalledTimes(2);
});

it("says that nothing was done when the model only renames its false report", async () => {
  const note = "I did not carry out any action for this request.";
  const launch = (app: string) => decision("desktop.launch", { app });
  const refuse = async () => {
    throw new VoiceToolInputError("app: expected string.");
  };
  const f = fixture();
  f.tool.mockImplementation(refuse);
  f.model
    .mockResolvedValueOnce(launch("Calculator"))
    .mockResolvedValueOnce(final("It is open and shows 84.", "done"))
    .mockResolvedValueOnce(final("It is open, and it shows 84.", "answered"));
  const result = await runRoomManagementTurn(f.input, f.ports);
  expect(result).toMatchObject({ outcome: "answered" });
  expect(result.text).toBe(`It is open, and it shows 84.\n\n${note}`);

  // An answer from something that was read stands on its own.
  const g = fixture();
  g.model
    .mockResolvedValueOnce(decision("tasks.get", { id: "task" }, "project"))
    .mockResolvedValueOnce(final("It is ready.", "done"))
    .mockResolvedValueOnce(final("The task is ready.", "answered"));
  expect((await runRoomManagementTurn(g.input, g.ports)).text).toBe("The task is ready.");

  // So does one from the project list, and a note that the model copied is not said twice.
  const h = fixture();
  h.model
    .mockResolvedValueOnce(decision("projects.organization.read"))
    .mockResolvedValueOnce(final("You have one project.", "done"))
    .mockResolvedValueOnce(final("You have one project.", "answered"));
  expect((await runRoomManagementTurn(h.input, h.ports)).text).toBe("You have one project.");
  const i = fixture();
  i.model.mockResolvedValue(final(`It is open.\n\n${note}`, "done"));
  expect((await runRoomManagementTurn(i.input, i.ports)).text).toBe(`It is open.\n\n${note}`);
});

it("reads a tool ID that the model split into family and action", async () => {
  const f = fixture();
  f.model.mockResolvedValueOnce({
    text: JSON.stringify({ type: "tool", family: "desktop", action: "windows.list", input: {} }),
    tokens: 10,
  });
  await runRoomManagementTurn(f.input, f.ports);
  expect(f.tool.mock.calls.map(([call]) => [call.family, call.action])).toEqual([
    ["conversation", "desktop.windows.list"],
  ]);
});

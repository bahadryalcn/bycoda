import { describe, expect, it, vi } from "vitest";
import { beginOperatorRun } from "../operator/operator-grant";
import { recordSessionCaller } from "../sessions/session-caller";
import { HostStore } from "../store";
import { assertOperatorLimit } from "../operator/operator-limit";
import { newSession, type RuntimeMode } from "../../src/features/sessions/model/session";
import { createManagementRuntime, sessionFullAccessCoversInbox } from "./management";

type Dependencies = Parameters<typeof createManagementRuntime>[0];
type Exclusion =
  | "pushMain"
  | "deleteProject"
  | "deleteSession"
  | "sendMessages"
  | "computerUse"
  | "spend";
const session = { kind: "session", projectId: "p", sessionId: "s", provider: "claude" } as const;
const operation = (action: string, input: Record<string, unknown> = {}) => ({
  action,
  input,
  operationHash: "a".repeat(64),
});
const push = (targetRef: string) => operation("git.push", { review: { targetRef } });
const merge = (currentBranch: string) => operation("git.merge", { review: { currentBranch } });

function runtime(
  runtimeMode: string,
  profile: () => Promise<{ criticalExclusions?: Exclusion[] }> = async () => ({
    criticalExclusions: [],
  }),
  blocks: unknown[] = [],
) {
  const call = vi.fn(async () => ({ approved: false, operationHash: "a".repeat(64) }));
  const store = {
    project: async () => ({ cwd: "/repo" }),
    db: { prepare: () => ({ get: async () => undefined }) },
  };
  const dependencies = {
    crews: {},
    assistant: { request: vi.fn(), profile },
    engine: { store },
    featureSession: async () => ({
      projectId: "p",
      status: "running",
      runId: "run",
      session: { id: "s", runtimeMode, blocks },
    }),
    conversationDesktop: { call },
  } as unknown as Dependencies;
  return { approve: createManagementRuntime(dependencies).approveManagementOperation, call, store };
}

const autoApproved = {
  approved: true,
  operationHash: "a".repeat(64),
  approvedBy: "sessionFullAccess",
};

describe("management approval in a coding session", () => {
  it("skips the native prompt for a Full access session and marks the approval", async () => {
    for (const op of [
      operation("git.commit"),
      push("refs/heads/feature"),
      push("refs/heads/main"),
      operation("social.send"),
    ]) {
      const { approve, call } = runtime("full-access");
      await expect(approve(op, session, async () => true)).resolves.toEqual(autoApproved);
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("asks the owner in other modes", async () => {
    for (const [mode, op] of [
      ["auto", operation("git.commit")],
      ["supervised", operation("files.write")],
      ["supervised", push("refs/heads/feature")],
      ["auto", operation("social.send")],
      // Desktop input keeps the computer-use permission mode's own gate.
      ["full-access", operation("desktop.act")],
    ] as const) {
      const { approve, call } = runtime(mode);
      await expect(approve(op, session, async () => true)).resolves.toMatchObject({
        approved: false,
      });
      expect(call).toHaveBeenCalledOnce();
    }
  });

  it("keeps the prompt for publication an owner exclusion holds", async () => {
    for (const [exclusions, op] of [
      [["pushMain"], push("refs/heads/main")],
      [["pushMain"], merge("main")],
      [["pushMain"], operation("git.merge")],
      [["sendMessages"], operation("social.send")],
      // No reviewed destination: the exclusion cannot be ruled out.
      [["pushMain"], operation("git.push")],
    ] as const) {
      const { approve, call } = runtime("full-access", async () => ({
        criticalExclusions: [...exclusions],
      }));
      await expect(approve(op, session, async () => true)).resolves.toMatchObject({
        approved: false,
      });
      expect(call).toHaveBeenCalledOnce();
    }
    const { approve, call } = runtime("full-access", async () => ({
      criticalExclusions: ["pushMain"],
    }));
    await expect(approve(push("refs/heads/feature"), session, async () => true)).resolves.toEqual(
      autoApproved,
    );
    await expect(approve(merge("feature"), session, async () => true)).resolves.toEqual(
      autoApproved,
    );
    expect(call).not.toHaveBeenCalled();
    const free = runtime("full-access");
    await expect(free.approve(merge("main"), session, async () => true)).resolves.toEqual(
      autoApproved,
    );
    expect(free.call).not.toHaveBeenCalled();
  });

  it("treats an unreadable exclusion mirror as every exclusion selected", async () => {
    const { approve, call } = runtime("full-access", async () => {
      throw new Error("profile unavailable");
    });
    await expect(
      approve(push("refs/heads/main"), session, async () => true),
    ).resolves.toMatchObject({ approved: false });
    expect(call).toHaveBeenCalledOnce();
  });

  it("lets Operator answer only its own list, and only in the run the owner started with it", async () => {
    const folder = operation("projects.organization.patch", { change: { kind: "folderCreate" } });
    const operator = runtime("supervised");
    beginOperatorRun(operator.store, "s", "run", true);
    const own = { ...session };
    recordSessionCaller(own, { sessionId: "s", runId: "run" });
    await expect(operator.approve(folder, own, async () => true)).resolves.toEqual({
      ...autoApproved,
      approvedBy: "sessionOperator",
    });
    expect(operator.call).not.toHaveBeenCalled();
    await expect(operator.approve(folder, own, async () => false)).rejects.toThrow(
      "Conversation authority revoked.",
    );
    // Voice and unknown callers, a copy of the run's own principal, and an earlier run's process.
    const earlier = { ...session };
    recordSessionCaller(earlier, { sessionId: "s", runId: "earlier" });
    for (const principal of [session, { ...own }, earlier])
      await expect(operator.approve(folder, principal, async () => true)).resolves.toMatchObject({
        approved: false,
      });
    expect(operator.call).toHaveBeenCalledTimes(3);
    operator.call.mockClear();
    const other = [
      "desktop.act",
      "git.push",
      "social.send",
      "sessions.draft",
      "workspaces.prepare",
    ];
    for (const action of other)
      await expect(
        operator.approve(operation(action), own, async () => true),
      ).resolves.toMatchObject({ approved: false });
    expect(operator.call).toHaveBeenCalledTimes(other.length);

    // A mark an old app, an import or a branch left in the transcript gives nothing.
    const marked = runtime("supervised", undefined, [
      { id: "m1", role: "user", text: "/operator sort the chats", bycoda: true },
    ]);
    await expect(marked.approve(folder, session, async () => true)).resolves.toMatchObject({
      approved: false,
    });
    expect(marked.call).toHaveBeenCalledOnce();
  });

  it("never approves after the session authority was revoked", async () => {
    for (const op of [operation("git.commit"), push("refs/heads/feature")]) {
      const { approve } = runtime("full-access");
      await expect(approve(op, session, async () => false)).rejects.toThrow(
        "Conversation authority revoked.",
      );
    }
  });

  it("sends a message within the sender's own access without the prompt, and asks above it", async () => {
    const store = new HostStore(":memory:");
    vi.spyOn(store, "project").mockResolvedValue({ cwd: "/repo" } as never);
    const call = vi.fn(async () => ({ approved: false, operationHash: "a".repeat(64) }));
    const access: Record<string, string> = {
      s: "auto",
      lower: "supervised",
      higher: "full-access",
    };
    const approve = createManagementRuntime({
      crews: {},
      assistant: { request: vi.fn(), profile: async () => ({ criticalExclusions: [] }) },
      engine: { store },
      featureSession: async (id: string) => ({
        projectId: "p",
        status: "idle",
        session: { id, cwd: "/repo", runtimeMode: access[id], modelSettings: {}, blocks: [] },
      }),
      conversationDesktop: { call },
    } as unknown as Dependencies).approveManagementOperation;
    const message = (sessionId: string, requestId: string) =>
      operation("sessions.message", { requestId, sessionId, text: "Please check" });
    try {
      await expect(approve(message("lower", "a"), session, async () => true)).resolves.toEqual({
        ...autoApproved,
        approvedBy: "sessionAccess",
      });
      await expect(approve(message("lower", "b"), session, async () => false)).rejects.toThrow(
        "Conversation authority revoked.",
      );
      expect(call).not.toHaveBeenCalled();
      // More access than the sender, and every other action: the owner decides.
      for (const op of [
        message("higher", "c"),
        operation("sessions.cancel", { requestId: "d", sessionId: "lower", runId: "run" }),
      ])
        await expect(approve(op, session, async () => true)).resolves.toMatchObject({
          approved: false,
        });
      expect(call).toHaveBeenCalledTimes(2);
    } finally {
      await store.close();
    }
  });
});

it.each([
  "deliver",
  "locked before approval",
  "locked before queue",
  "locked before steer",
  "command",
  "higher access",
  "room",
] as const)("handles a cross-project message when state is %s", async (state) => {
  const store = new HostStore(":memory:");
  const source = { id: "p", cwd: "/repo", name: "Source" };
  const target = { id: "other", cwd: "/other", name: "Destination" };
  vi.spyOn(store, "project").mockImplementation(async (id) => (id === "p" ? source : target));
  let visibilityReads = 0;
  const call = vi.fn(async (action: string) => {
    if (action !== "organization.visibleProjects") return { approved: false };
    visibilityReads++;
    const visible =
      state !== "locked before approval" &&
      (!["locked before queue", "locked before steer"].includes(state) || visibilityReads === 1);
    return {
      coverage: "visible-desktop-projects",
      environmentId: store.environmentId,
      items: visible ? [{ cwd: target.cwd, name: target.name }] : [],
      total: visible ? 1 : 0,
      nextOffset: null,
    };
  });
  const senderMode: RuntimeMode = state === "command" ? "full-access" : "auto";
  const targetMode: RuntimeMode = state === "higher access" ? "full-access" : "supervised";
  const targetSession = {
    ...newSession("codex", target.cwd),
    id: "target",
    runtimeMode: targetMode,
  };
  const queue = { messages: [] };
  const update = vi.fn(async () => queue);
  const steer = vi.fn(async () => {
    throw new Error("No steer expected");
  });
  const runtime = createManagementRuntime({
    crews: {},
    assistant: { request: vi.fn(), profile: async () => ({}) },
    engine: {
      store,
      command: steer,
      withMessageAuthor: (_author: unknown, work: () => unknown) => work(),
    },
    featureSession: async (id: string) =>
      id === "target"
        ? {
            projectId: target.id,
            status: state === "locked before steer" ? "running" : "idle",
            runId: "run",
            session: targetSession,
          }
        : {
            projectId: source.id,
            status: "running",
            session: { ...newSession("codex", source.cwd), id, runtimeMode: senderMode },
          },
    sessionQueues: { get: async () => queue, update },
    localSessionReference: async () => undefined,
    conversationDesktop: { call },
  } as unknown as Dependencies);
  const input = {
    requestId: "message",
    sessionId: "target",
    text: state === "command" ? "/review" : "Review results",
    mode: state === "locked before steer" ? "steer" : "queue",
  };
  try {
    if (state === "room") {
      const room = {
        kind: "assistant-thread",
        threadId: "room",
        projectId: source.id,
        provider: "assistant",
      } as const;
      await expect(
        runtime.approveManagementOperation(
          operation("sessions.message", input),
          room,
          async () => true,
        ),
      ).resolves.toEqual({ approved: false });
      expect(call).toHaveBeenCalledOnce();
      expect(call.mock.calls[0]?.[0]).toBe("management.write.authorize");
      return;
    }
    const result = await runtime.conversationManagement.call(
      "sessions.message",
      input,
      session,
      async () => true,
    );
    expect(steer).not.toHaveBeenCalled();
    if (state === "deliver") {
      expect(result).toMatchObject({
        state: "completed",
        approvedBy: "sessionAccess",
        result: { delivery: "queued" },
      });
      expect(visibilityReads).toBe(2);
      expect(update).toHaveBeenCalledOnce();
      const author = {
        kind: "conversation",
        id: session.sessionId,
        name: "Source",
        reason: "message",
        operationId: input.requestId,
      } as const;
      await expect(
        assertOperatorLimit(
          store,
          { ...targetSession, runtimeMode: "full-access" },
          input.text,
          author,
        ),
      ).rejects.toThrow("more access");
    } else {
      expect(update).not.toHaveBeenCalled();
      if (state === "command" || state === "higher access") {
        expect(call).toHaveBeenCalledWith(
          "management.write.authorize",
          expect.anything(),
          source.cwd,
          { ...session, targetProjectCwd: target.cwd },
          expect.any(Function),
        );
        expect(result).toMatchObject({ state: "failed", error: "Native owner approval required." });
      } else {
        expect(result).toMatchObject({
          error: expect.stringContaining("Project is not reachable"),
        });
        expect(visibilityReads).toBe(state === "locked before approval" ? 1 : 2);
      }
    }
  } finally {
    await store.close();
  }
});

describe("inbox writes in a Full access coding session", () => {
  const covers = (operation: Record<string, unknown>, exclusions?: Exclusion[]) =>
    sessionFullAccessCoversInbox(operation, async () => ({ criticalExclusions: exclusions }));

  it("covers every write when the owner saved no exclusion", async () => {
    for (const op of [
      { action: "comment" },
      { action: "jira-comment-images" },
      { action: "review" },
      { action: "pr-action", prAction: "merge" },
      { action: "reaction" },
      { action: "labels", mode: "set" },
    ])
      expect(await covers(op, [])).toBe(true);
  });

  it("keeps the prompt for what an exclusion holds", async () => {
    for (const action of ["comment", "jira-comment-images", "review"])
      expect(await covers({ action }, ["sendMessages"])).toBe(false);
    for (const prAction of ["merge", "squash", "rebase"])
      expect(await covers({ action: "pr-action", prAction }, ["pushMain"])).toBe(false);
    expect(await covers({ action: "pr-action", prAction: "close" }, ["pushMain"])).toBe(true);
    expect(await covers({ action: "comment" }, ["pushMain", "spend"])).toBe(true);
    expect(await covers({ action: "reaction" }, ["sendMessages", "pushMain"])).toBe(true);
  });

  it("treats an unsaved or unreadable mirror as every exclusion selected", async () => {
    expect(await covers({ action: "comment" })).toBe(false);
    expect(
      await sessionFullAccessCoversInbox({ action: "review" }, async () => {
        throw new Error("profile unavailable");
      }),
    ).toBe(false);
    expect(await covers({ action: "labels", mode: "set" })).toBe(true);
  });
});

it("routes coding-session cross-project organization reads, patches and status with targetProjectCwd and strips originalInput", async () => {
  const store = new HostStore(":memory:");
  try {
    const source = { id: "p-source", cwd: "/source-project", name: "Source" };
    const target = { id: "p-target", cwd: "/target-project", name: "Target" };
    const locked = { id: "p-locked", cwd: "/locked-project", name: "Locked" };
    vi.spyOn(store, "project").mockImplementation(async (id) => {
      if (id === source.id) return source;
      if (id === target.id) return target;
      if (id === locked.id) return locked;
      throw new Error("Unknown project");
    });
    const sourceSession = {
      id: "source-session",
      cwd: source.cwd,
      title: "Source",
      harness: "codex" as const,
      model: "gpt-5.4",
      runtimeMode: "full-access" as const,
      blocks: [],
      updatedAt: 1,
    };
    const call = vi.fn(async (action: string, input: Record<string, unknown>) => {
      if (action === "organization.visibleProjects") {
        return {
          coverage: "visible-desktop-projects",
          environmentId: store.environmentId,
          items: [
            { cwd: source.cwd, name: "Source" },
            { cwd: target.cwd, name: "Target" },
          ],
          total: 2,
          nextOffset: null,
        };
      }
      return { ok: true, action, input };
    });
    const runtime = createManagementRuntime({
      conversationDesktop: { call, callAssistantThread: vi.fn() },
      engine: { store },
      visibleProjectForThread: vi.fn(),
      tasks: { list: vi.fn(async () => []) },
      epics: { list: vi.fn(async () => []) },
      automations: {},
      crews: {},
      assistant: {
        profile: async () => ({ criticalExclusions: [] }),
        request: vi.fn(async () => ({})),
        trackDirectWork: vi.fn(),
      },
      featureSession: vi.fn(async () => ({
        projectId: source.id,
        session: sourceSession,
        revision: 1,
        status: "idle" as const,
      })),
    } as never);
    const principal = {
      kind: "session" as const,
      sessionId: sourceSession.id,
      projectId: source.id,
      provider: "codex" as const,
    };

    const read = await runtime.conversationManagement.call(
      "projects.organization.read",
      { projectId: target.id },
      principal,
      async () => true,
    );
    expect(read).toMatchObject({
      ok: true,
      action: "organization.read",
      input: { sessionId: sourceSession.id, targetProjectCwd: target.cwd },
    });

    const patch = await runtime.conversationManagement.call(
      "projects.organization.patch",
      {
        projectId: target.id,
        requestId: "org-patch-1",
        expectedRevision: "a".repeat(64),
        change: { kind: "projectGroup", groupId: "group-1" },
      },
      principal,
      async () => true,
    );
    expect(patch).toMatchObject({
      state: "completed",
      approvedBy: "sessionFullAccess",
      result: {
        ok: true,
        action: "organization.patch",
        input: {
          sessionId: sourceSession.id,
          operationId: "org-patch-1",
          expectedRevision: "a".repeat(64),
          targetProjectCwd: target.cwd,
          change: { kind: "projectGroup", groupId: "group-1" },
        },
      },
    });

    const status = await runtime.conversationManagement.call(
      "projects.organization.status",
      {
        projectId: target.id,
        requestId: "org-patch-1",
        originalInput: { change: { kind: "projectGroup", groupId: "group-1" } },
      },
      principal,
      async () => true,
    );
    expect(status).toMatchObject({
      ok: true,
      action: "organization.status",
      input: {
        sessionId: sourceSession.id,
        operationId: "org-patch-1",
        targetProjectCwd: target.cwd,
      },
    });
    expect((status as { input: Record<string, unknown> }).input.originalInput).toBeUndefined();

    await expect(
      runtime.conversationManagement.call(
        "projects.organization.read",
        { projectId: locked.id },
        principal,
        async () => true,
      ),
    ).rejects.toThrow("Project is not reachable");
  } finally {
    await store.close();
  }
});

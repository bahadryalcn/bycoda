import { describe, expect, it, vi } from "vitest";
import {
  AssistantRoomActions,
  assistantCriticalApprovalRequired,
  assistantProjectMutationAllowed,
  assistantRoomMutationAllowed,
} from "./assistant-permissions";
import type { RoomManagementCall } from "./assistant-management-turn";

vi.mock("../../voice/voice-tools", () => ({
  voiceToolCatalog: () => [
    { family: "conversation", action: "files.read", annotations: { readOnlyHint: true } },
    { family: "conversation", action: "files.write", annotations: { readOnlyHint: false } },
  ],
}));
const call = (action = "files.write", projectId?: string): RoomManagementCall => ({
  action,
  projectId,
  family: "conversation",
  threadId: "thread",
  requestId: "request",
  input: {},
});

describe("explicit assistant authority", () => {
  it("honors full access for server starts and preserves spend and opaque-command exclusions", () => {
    const start = { action: "devServers.start", input: { command: "npx --yes serve -l 4173 ." } };
    expect(assistantCriticalApprovalRequired({ criticalExclusions: [] }, start)).toBe(false);
    expect(assistantCriticalApprovalRequired({ criticalExclusions: ["sendMessages"] }, start)).toBe(
      true,
    );
    expect(
      assistantCriticalApprovalRequired(
        { criticalExclusions: ["spend"] },
        { action: "tasks.start" },
      ),
    ).toBe(true);
    expect(
      assistantCriticalApprovalRequired(
        { criticalExclusions: ["spend"] },
        { action: "tasks.reorder" },
      ),
    ).toBe(false);
  });
  it("asks for work.compose under spend only when the work starts spending", () => {
    const compose = (kind: string, shape: string) => ({
      action: "work.compose",
      input: { draft: { shape, when: { kind }, projectIds: ["p"] }, projectId: "p" },
    });
    for (const [kind, shape] of [
      ["now", "task"],
      ["later", "plan"],
      ["repeat", "plan"],
    ]) {
      expect(
        assistantCriticalApprovalRequired({ criticalExclusions: [] }, compose(kind, shape)),
      ).toBe(false);
      expect(
        assistantCriticalApprovalRequired({ criticalExclusions: ["spend"] }, compose(kind, shape)),
      ).toBe(true);
    }
    for (const kind of ["later", "repeat"])
      expect(
        assistantCriticalApprovalRequired({ criticalExclusions: ["spend"] }, compose(kind, "task")),
      ).toBe(false);
    // A missing draft asks, as native review does.
    expect(
      assistantCriticalApprovalRequired(
        { criticalExclusions: ["spend"] },
        { action: "work.compose", input: {} },
      ),
    ).toBe(true);
  });
  it("limits a projects grant to the draft's projects", () => {
    const compose = (projectIds: string[]): RoomManagementCall => ({
      ...call("work.compose", "p"),
      input: { draft: { projectIds } },
    });
    const profile = { permissionLevel: "projects" as const, permissionProjectIds: ["p"] };
    expect(assistantRoomMutationAllowed(profile, compose(["p"]))).toBe(true);
    expect(assistantRoomMutationAllowed(profile, compose([]))).toBe(true);
    expect(assistantRoomMutationAllowed(profile, compose(["p", "other"]))).toBe(false);
  });
  it("gates a session created with submit like a submit", () => {
    const create = (submit?: boolean) => ({
      action: "workspace.sessions.create",
      input: { prompt: "Build it", ...(submit === undefined ? {} : { submit }) },
    });
    for (const exclusion of ["spend", "sendMessages"] as const) {
      const profile = { criticalExclusions: [exclusion] };
      expect(assistantCriticalApprovalRequired(profile, create(true))).toBe(true);
      expect(assistantCriticalApprovalRequired(profile, create(false))).toBe(false);
      expect(assistantCriticalApprovalRequired(profile, create())).toBe(false);
    }
    expect(assistantCriticalApprovalRequired({ criticalExclusions: [] }, create(true))).toBe(false);
  });
  it("critical mirror restrictions use the reviewed push destination", () => {
    const profile = {
      criticalExclusions: ["pushMain", "sendMessages"] as ("pushMain" | "sendMessages")[],
    };
    expect(
      assistantCriticalApprovalRequired(profile, {
        action: "git.push",
        input: { review: { targetRef: "refs/heads/main", localBranch: "feature" } },
      }),
    ).toBe(true);
    expect(
      assistantCriticalApprovalRequired(profile, {
        action: "git.push",
        input: { review: { targetRef: "refs/heads/feature", localBranch: "main" } },
      }),
    ).toBe(false);
    expect(
      assistantCriticalApprovalRequired(profile, {
        action: "git.merge",
        input: { review: { currentBranch: "main", source: "feature" } },
      }),
    ).toBe(true);
    expect(
      assistantCriticalApprovalRequired(profile, {
        action: "git.merge",
        input: { review: { currentBranch: "feature", source: "main" } },
      }),
    ).toBe(false);
    expect(assistantCriticalApprovalRequired(profile, { action: "git.merge", input: {} })).toBe(
      true,
    );
    expect(assistantCriticalApprovalRequired(profile, { action: "social.send" })).toBe(true);
    expect(
      assistantCriticalApprovalRequired({ criticalExclusions: [] }, { action: "social.send" }),
    ).toBe(false);
  });
  it("keeps legacy per-operation gates and rejects empty project scope", () => {
    expect(assistantProjectMutationAllowed({}, [])).toBe(true);
    expect(
      assistantProjectMutationAllowed({ permissionLevel: "projects", permissionProjectIds: [] }, [
        "p",
      ]),
    ).toBe(false);
    expect(
      assistantProjectMutationAllowed(
        { permissionLevel: "projects", permissionProjectIds: ["p"] },
        ["p", "other"],
      ),
    ).toBe(false);
    expect(assistantProjectMutationAllowed({ permissionLevel: "everything" }, [])).toBe(true);
    // "ask" is no mirror restriction: native authority prompts for every operation.
    expect(assistantProjectMutationAllowed({ permissionLevel: "ask" }, ["p"])).toBe(true);
  });
  it("Watch allows known reads and denies mutations and unknown tools", () => {
    expect(
      assistantRoomMutationAllowed({ permissionLevel: "watch" }, call("files.read", "p")),
    ).toBe(true);
    expect(
      assistantRoomMutationAllowed({ permissionLevel: "watch" }, call("files.write", "p")),
    ).toBe(false);
    expect(
      assistantRoomMutationAllowed({ permissionLevel: "watch" }, call("unclassified", "p")),
    ).toBe(false);
  });
  it("does not turn selected-project authority into application or shell authority", () => {
    const profile = { permissionLevel: "projects" as const, permissionProjectIds: ["p"] };
    expect(assistantRoomMutationAllowed(profile, call("files.write", "p"))).toBe(true);
    expect(assistantRoomMutationAllowed(profile, call("preferences.patch", "p"))).toBe(false);
    expect(assistantRoomMutationAllowed(profile, call("commands.run", "p"))).toBe(false);
    expect(
      assistantRoomMutationAllowed(profile, {
        ...call("files.write", "p"),
        input: { projectId: "other" },
      }),
    ).toBe(false);
    expect(assistantRoomMutationAllowed(profile, call("files.write"))).toBe(false);
  });
  it("lets selected-project authority create notebook notes from its own project only", () => {
    const profile = { permissionLevel: "projects" as const, permissionProjectIds: ["p"] };
    expect(assistantRoomMutationAllowed(profile, call("notebook.create", "p"))).toBe(true);
    // The notebook is Host-global and keyed by id: existing notes are not project-scoped.
    expect(assistantRoomMutationAllowed(profile, call("notebook.update", "p"))).toBe(false);
    // Outside the granted project, or with no project at all, the write is refused.
    expect(assistantRoomMutationAllowed(profile, call("notebook.create", "other"))).toBe(false);
    expect(assistantRoomMutationAllowed(profile, call("notebook.create"))).toBe(false);
    expect(
      assistantRoomMutationAllowed(profile, {
        ...call("notebook.create", "p"),
        input: { projectId: "other" },
      }),
    ).toBe(false);
    // Deleting a note stays an owner decision.
    expect(assistantRoomMutationAllowed(profile, call("notebook.delete", "p"))).toBe(false);
  });
  it("Full autonomy drops the spend exclusion and keeps destructive approvals", () => {
    // The exclusions the web "full-autonomy" preset saves (host code never imports features).
    const profile = {
      criticalExclusions: [
        "pushMain",
        "deleteProject",
        "deleteSession",
        "sendMessages",
        "computerUse",
      ] as ("pushMain" | "deleteProject" | "deleteSession" | "sendMessages" | "computerUse")[],
    };
    for (const action of ["tasks.start", "epics.create", "automations.runNow", "crews.start"])
      expect(assistantCriticalApprovalRequired(profile, { action })).toBe(false);
    for (const action of [
      "sessions.message",
      "workspace.sessions.submit",
      "commands.run",
      "terminals.create",
      "devServers.start",
      "projects.delete",
      "sessions.delete",
      "social.send",
      "desktop.act",
      "desktop.click",
      "desktop.setValue",
      "desktop.press",
      "desktop.launch",
      "desktop.clipboard",
    ])
      expect(assistantCriticalApprovalRequired(profile, { action })).toBe(true);
    expect(
      assistantCriticalApprovalRequired(profile, {
        action: "git.push",
        input: { review: { targetRef: "refs/heads/main" } },
      }),
    ).toBe(true);
  });
  it("Stop revokes captured direct-voice actions across Resume, while reads remain available", async () => {
    const actions = new AssistantRoomActions(
      async () => ({ permissionLevel: "everything" }),
      async () => false,
    );
    const captured = actions.capture(call("files.write", "p"), {
      environmentId: "host",
      deviceHash: "device",
      authorized: async () => true,
    });
    expect(await captured.authorized()).toBe(true);
    actions.stop();
    actions.resume();
    expect(captured.signal?.aborted).toBe(true);
    expect(await captured.authorized()).toBe(false);
    expect(await actions.allowed(call("files.read", "p"))).toBe(true);
  });
});

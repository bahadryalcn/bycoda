import { describe, expect, it } from "vitest";
import { parseTaskWorkspace } from "./taskWorkspace";
import { parseHostEpic } from "./hostEpics";

describe("workspace contracts", () => {
  it("keeps explicit host paths and omits empty selections", () => {
    expect(parseTaskWorkspace(undefined)).toBeUndefined();
    expect(parseTaskWorkspace({ baseBranch: "", checkoutCwd: "" })).toBeUndefined();
    expect(
      parseTaskWorkspace({
        checkoutCwd: "G:\\work\\selected",
        baseBranch: "epic/settings",
        branchName: "mc/controls",
      }),
    ).toEqual({
      checkoutCwd: "G:\\work\\selected",
      baseBranch: "epic/settings",
      branchName: "mc/controls",
    });
  });
  it.each([null, [], { baseBranch: "-main" }, { checkoutCwd: "a\0b" }, { branchName: "a\nb" }])(
    "rejects malformed workspace data %j",
    (value) => expect(() => parseTaskWorkspace(value)).toThrow(),
  );
  const epic = {
    id: "goal",
    title: "Epic",
    prompt: "Do work",
    projectIds: ["project"],
    leadProjectId: "project",
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
  };
  it("validates concurrency, start mode and project-scoped workspace inheritance", () => {
    expect(parseHostEpic({ ...epic, isolate: false }).isolate).toBe(false);
    expect(parseHostEpic(epic).isolate).toBeUndefined();
    expect(() => parseHostEpic({ ...epic, isolate: "false" })).toThrow("Invalid epic options");
    expect(
      parseHostEpic({
        ...epic,
        maxRunningTasks: 3,
        manualStart: true,
        workspaces: { project: { baseBranch: "integration" } },
      }),
    ).toMatchObject({ maxRunningTasks: 3, manualStart: true });
    for (const maxRunningTasks of [9, 99, Number.MAX_SAFE_INTEGER])
      expect(parseHostEpic({ ...epic, maxRunningTasks }).maxRunningTasks).toBe(maxRunningTasks);
    for (const maxRunningTasks of [0, -1, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, 1.5, "2"])
      expect(() => parseHostEpic({ ...epic, maxRunningTasks })).toThrow("concurrency");
    expect(() => parseHostEpic({ ...epic, manualStart: "yes" })).toThrow("start mode");
    expect(() => parseHostEpic({ ...epic, workspaces: { other: { baseBranch: "main" } } })).toThrow(
      "outside",
    );
    expect(() =>
      parseHostEpic({ ...epic, workspaces: { project: { branchName: "shared" } } }),
    ).toThrow("base branch");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { HostDomainRefusalError } from "../domains/context";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { HostTasks } from "../tasks/service";
import { composeWork } from "../work/compose";
import { ownerTaskDraft, readOwnerTask, runOwnerTask } from "./owner-task";
import { PROJECTLESS_SCOPE } from "./projectless-scope";

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

const session = {
  id: "chat",
  harness: "claude" as const,
  model: "claude:test",
  modelSettings: { effort: "high" },
  runtimeMode: "auto" as const,
};
const plain = { plan: false, attachments: false, cards: false };

describe("readOwnerTask", () => {
  it.each([
    ["/task Fix the label", "Fix the label"],
    ["  /TASK Fix the label", "Fix the label"],
    ["/task\nFix the label\nIt says Sing in.", "Fix the label\nIt says Sing in."],
  ])("reads %j", (text, request) => expect(readOwnerTask(text, plain)).toBe(request));

  it.each([
    "/tasks list",
    "Please run /task Fix it",
    "`/task Fix it`",
    "```\n/task Fix it\n```",
    "\\/task Fix it",
    "/claude:task Fix it",
    "/subagents Check it",
    "/epic Rebuild it",
  ])("leaves %j to the turn", (text) => expect(readOwnerTask(text, plain)).toBeUndefined());

  it.each([
    ["/task", plain],
    ["/epic ", plain],
    ["/automation every day at 9", plain],
    ["/automation", plain],
    ["/task Fix it", { ...plain, plan: true }],
    ["/task Fix it", { ...plain, attachments: true }],
    ["/task Fix it", { ...plain, cards: true }],
  ])("refuses %j before anything is sent", (text, message) => {
    expect(() => readOwnerTask(text, message)).toThrow(HostDomainRefusalError);
  });
});

describe("runOwnerTask", () => {
  const input = {
    session,
    message: { id: "row", text: "/task Fix the label" },
    blockId: "command",
    request: "Fix the label",
  };

  it("makes one to-do task when the same message is sent again", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    const project = await store.addProject(process.cwd(), "Shop");
    const tasks = new HostTasks(store, new HostEngine(store, {}), () => 1000);
    const unused = { exists: async () => false };
    const compose = (draft: Parameters<typeof composeWork>[1]) =>
      composeWork(
        {
          store,
          tasks,
          epics: { ...unused, create: vi.fn() },
          automations: { ...unused, save: vi.fn() },
        },
        draft,
      );
    const first = await runOwnerTask(compose, { ...input, projectId: project.id });
    // A retry may have a new command id; the message's own id decides.
    await runOwnerTask(compose, { ...input, projectId: project.id, blockId: "retry" });

    expect(await tasks.list(project.id)).toEqual([
      expect.objectContaining({
        request: "Fix the label",
        status: "todo",
        review: true,
        origin: { kind: "session", sessionId: "chat" },
      }),
    ]);
    expect(first).toEqual([
      { id: "command", role: "user", text: "/task Fix the label" },
      expect.objectContaining({ role: "system", text: "Task created: Fix the label" }),
    ]);
  });

  it("makes separate tasks for separate messages with the same text", () => {
    const id = (messageId: string) =>
      ownerTaskDraft(session, "shop", messageId, "Fix the label").requestId;
    expect(id("row")).toBe(id("row"));
    expect(id("row")).not.toBe(id("other"));
  });

  it("refuses a chat without a project", async () => {
    const compose = vi.fn();
    await expect(
      runOwnerTask(compose, { ...input, projectId: PROJECTLESS_SCOPE.id }),
    ).rejects.toThrow(HostDomainRefusalError);
    expect(compose).not.toHaveBeenCalled();
  });

  it("adds no rows when the task cannot be created", async () => {
    const compose = vi.fn().mockRejectedValue(new Error("No such project"));
    await expect(runOwnerTask(compose, { ...input, projectId: "shop" })).rejects.toThrow(
      "No such project",
    );
  });
});

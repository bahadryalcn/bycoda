// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppCommands } from "./useAppCommands";

const createSessionTask = vi.hoisted(() => vi.fn());
const openWorkBoardAt = vi.hoisted(() => vi.fn());
const kept = vi.hoisted(() => ({
  beginTaskSend: vi.fn(),
  clearKeptTask: vi.fn(),
  endTaskSend: vi.fn(),
  hasKeptTask: vi.fn(),
  isTaskStillKept: vi.fn(),
  keepTask: vi.fn(),
  keptTaskRequest: vi.fn(),
}));
vi.mock("../../tasks/public/taskCreation", () => ({ createSessionTask }));
vi.mock("../../tasks/public/workBoard", () => ({ openWorkBoardAt }));
vi.mock("../../automations/public/proposal", () => ({ openAutomationProposal: vi.fn() }));
vi.mock("../model/keptTasks", () => kept);

let commands: ReturnType<typeof useAppCommands>;
let root: Root;
let alive: { current: boolean };
const refuse = vi.fn((_reason: string): false => false);
const work = { title: "Fix it", machineId: "machine", taskId: "work-a" };
const answer = { records: "record", finished: "" };
const taskSend = { shellId: "shell" };
const turn = { commandId: "kept", text: "/task Fix it" } as never;
const send = (onSendRejected?: () => boolean) =>
  act(async () => void commands.runAppCommand("/task Fix it", [], { onSendRejected } as never));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  createSessionTask.mockReset();
  kept.beginTaskSend.mockReturnValue(taskSend);
  kept.keepTask.mockReset().mockReturnValue(true);
  kept.hasKeptTask.mockReset().mockReturnValue(false);
  kept.keptTaskRequest.mockReset().mockReturnValue("Fix it");
  alive = { current: true };
  function Probe() {
    commands = useAppCommands({
      session: { id: "chat" } as never,
      shellId: "shell",
      alive,
      refuse,
    });
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("gives every task notice its own id, also when the text is the same", async () => {
  createSessionTask.mockResolvedValue({ kind: "created", ...work });
  await send();
  const first = commands.taskNotice;
  expect(first?.text).toBe("Task created: Fix it");
  act(() => commands.dismissTaskNotice());
  expect(commands.taskNotice).toBeUndefined();
  await send();
  expect(commands.taskNotice?.text).toBe(first?.text);
  expect(commands.taskNotice?.id).not.toBe(first?.id);
});

it("opens an existing task, and creates another only when the owner asks", async () => {
  createSessionTask
    .mockResolvedValueOnce({ kind: "existing", answer, ...work })
    .mockResolvedValue({ kind: "created", ...work });
  await send();
  expect(commands.taskNotice).toMatchObject({
    tone: "info",
    text: "This task already exists",
    detail: "Fix it",
  });
  commands.taskNotice?.open?.();
  expect(openWorkBoardAt).toHaveBeenCalledWith(
    expect.objectContaining({ task: { machineId: "machine", taskId: "work-a" } }),
  );
  expect(createSessionTask).toHaveBeenCalledTimes(1);
  expect(createSessionTask.mock.calls[0][2]).toMatchObject({
    earlierId: "shell",
    createNew: undefined,
    stillUnsent: undefined,
  });

  await act(async () => commands.taskNotice?.createNew?.());
  expect(createSessionTask.mock.calls[1][2]).toMatchObject({ createNew: answer });
  expect(commands.taskNotice?.text).toBe("Task created: Fix it");
  openWorkBoardAt.mockClear();
  commands.taskNotice?.open?.();
  expect(openWorkBoardAt).toHaveBeenCalledWith(
    expect.objectContaining({ task: { machineId: "machine", taskId: "work-a" } }),
  );
});

it.each(["deleted", "unknown"] as const)("asks and keeps the text: %s", async (reason) => {
  createSessionTask.mockResolvedValue({ kind: "ask", reason, answer });
  const restore = vi.fn(() => true);
  await send(restore);
  expect(restore).toHaveBeenCalledOnce();
  expect(commands.taskNotice).toMatchObject({ tone: "warning", detail: undefined });
  expect(commands.taskNotice?.createNew).toBeTypeOf("function");
  expect(commands.taskNotice?.retry).toBeUndefined();
  expect(kept.keepTask).not.toHaveBeenCalled();

  // Newer text owns the composer, so the list keeps the request.
  await send(() => false);
  expect(kept.keepTask).toHaveBeenCalledWith(taskSend, commands.taskNotice?.text, true);
  expect(commands.taskNotice?.detail).toBeUndefined();
  expect(commands.taskNotice?.createNew).toBeTypeOf("function");
  expect(createSessionTask.mock.calls.every(([, , options]) => !options.createNew)).toBe(true);
});

it.each([
  [
    "a question",
    () => createSessionTask.mockResolvedValue({ kind: "ask", reason: "unknown", answer }),
  ],
  ["a failure", () => createSessionTask.mockRejectedValue(new Error("Task store is closed"))],
])("keeps the text in the list when the pane closed before %s", async (_, fail) => {
  fail();
  alive.current = false;
  const restore = vi.fn(() => true);
  await send(restore);
  expect(restore).not.toHaveBeenCalled();
  expect(kept.keepTask).toHaveBeenCalledWith(taskSend, expect.any(String), false);
  expect(kept.keepTask.mock.calls[0][1]).not.toBe("");
  expect(kept.endTaskSend).toHaveBeenCalledWith(taskSend);
  expect(commands.taskNotice).toBeUndefined();
});

it("shows a failure once: in the list, or in the notice when the composer took the text", async () => {
  createSessionTask.mockRejectedValue(new Error("Task store is closed"));
  await send(() => false);
  expect(kept.keepTask).toHaveBeenCalledWith(taskSend, "Task store is closed", true);
  expect(commands.taskNotice).toBeUndefined();

  // An older copy in the list doesn't hide why this one failed.
  kept.hasKeptTask.mockReturnValue(true);
  await send(() => true);
  expect(kept.keepTask).toHaveBeenCalledOnce();
  expect(commands.taskNotice).toMatchObject({ detail: "Task store is closed" });
  expect(commands.taskNotice?.retry).toBeUndefined();
});

it("keeps the text in the notice when no list can take it", async () => {
  createSessionTask.mockRejectedValue(new Error("Task store is closed"));
  kept.keepTask.mockReturnValue(false);
  await send(() => false);
  expect(commands.taskNotice?.detail).toContain("/task Fix it");
  expect(commands.taskNotice?.retry).toBeTypeOf("function");
});

it("starts nothing and keeps the composer's text while the Host is unknown", async () => {
  kept.beginTaskSend.mockReturnValue(undefined);
  let handled: boolean | undefined;
  await act(async () => void (handled = commands.runAppCommand("/task Fix it", [], undefined)));
  expect(handled).toBe(false);
  expect(refuse).toHaveBeenCalledWith("The computer is not connected.");
  expect(createSessionTask).not.toHaveBeenCalled();
});

it("tries a kept task again without a new id, and only while it is still in the list", async () => {
  kept.hasKeptTask.mockReturnValue(true);
  createSessionTask.mockRejectedValueOnce(new Error("Still closed"));
  let handled: boolean | undefined;
  await act(async () => void (handled = commands.retryKeptTask(turn)));
  expect(handled).toBe(true);
  const options = createSessionTask.mock.calls[0][2];
  expect(options.createNew).toBeUndefined();
  kept.isTaskStillKept.mockResolvedValue(false);
  expect(await options.stillUnsent()).toBe(false);
  options.clearUnsent();
  expect(kept.clearKeptTask).toHaveBeenCalledWith(taskSend);
  expect(kept.keepTask).toHaveBeenCalledWith(taskSend, "Still closed", true);

  // Deleted from the list while it ran: the failure doesn't bring it back.
  kept.keepTask.mockClear();
  kept.hasKeptTask.mockReturnValue(false);
  createSessionTask.mockRejectedValueOnce(new Error("Still closed"));
  await act(async () => void commands.retryKeptTask(turn));
  expect(kept.keepTask).not.toHaveBeenCalled();

  createSessionTask.mockResolvedValueOnce({ kind: "gone" });
  await act(async () => void commands.retryKeptTask(turn));
  expect(commands.taskNotice).toBeUndefined();
});

it("leaves every other unsent message to the normal Try again", () => {
  kept.keptTaskRequest.mockReturnValue(undefined);
  expect(commands.retryKeptTask(turn)).toBe(false);
  expect(createSessionTask).not.toHaveBeenCalled();
});

it("never asks for a new id when a new task's send is tried again", async () => {
  createSessionTask
    .mockResolvedValueOnce({ kind: "ask", reason: "unknown", answer })
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockResolvedValue({ kind: "created", ...work });
  await send();
  kept.keepTask.mockReturnValue(false);
  await act(async () => commands.taskNotice?.createNew?.());
  await act(async () => commands.taskNotice?.retry?.());
  expect(createSessionTask.mock.calls.map(([, , options]) => !!options.createNew)).toEqual([
    false,
    true,
    false,
  ]);
});

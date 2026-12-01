// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppCommands } from "./useAppCommands";

const createSessionTask = vi.hoisted(() => vi.fn());
const openWorkBoardAt = vi.hoisted(() => vi.fn());
const keepUnsentAsDraft = vi.hoisted(() => vi.fn());
vi.mock("../../tasks/public/taskCreation", () => ({ createSessionTask }));
vi.mock("../../tasks/public/workBoard", () => ({ openWorkBoardAt }));
vi.mock("../../automations/public/proposal", () => ({ openAutomationProposal: vi.fn() }));
vi.mock("../model/sendBudgetGate", () => ({ keepUnsentAsDraft }));

let commands: ReturnType<typeof useAppCommands>;
let root: Root;
let alive: { current: boolean };
const work = { title: "Fix it", machineId: "machine", taskId: "work-a" };
const send = (onSendRejected?: () => boolean) =>
  act(async () => void commands.runAppCommand("/task Fix it", [], { onSendRejected } as never));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  createSessionTask.mockReset();
  alive = { current: true };
  function Probe() {
    commands = useAppCommands({
      session: { id: "chat" } as never,
      shellId: "shell",
      alive,
      refuse: () => false,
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
    .mockResolvedValueOnce({ kind: "existing", ...work })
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
  expect(createSessionTask.mock.calls[0][2]).toEqual({ earlierId: "shell", createNew: undefined });

  await act(async () => commands.taskNotice?.createNew?.());
  expect(createSessionTask.mock.calls[1][2]).toMatchObject({ createNew: true });
  expect(commands.taskNotice?.text).toBe("Task created: Fix it");
});

it.each(["deleted", "unknown"] as const)("asks and keeps the text: %s", async (reason) => {
  createSessionTask.mockResolvedValue({ kind: "ask", reason });
  const restore = vi.fn(() => true);
  await send(restore);
  expect(restore).toHaveBeenCalledOnce();
  expect(commands.taskNotice).toMatchObject({ tone: "warning", detail: undefined });
  expect(commands.taskNotice?.createNew).toBeTypeOf("function");
  expect(commands.taskNotice?.retry).toBeUndefined();

  // Newer text owns the composer.
  await send(() => false);
  expect(commands.taskNotice?.detail).toBe("/task Fix it");
  expect(createSessionTask.mock.calls.every(([, , options]) => !options.createNew)).toBe(true);
});

it("keeps the text as a draft when the pane closed before the question", async () => {
  createSessionTask.mockResolvedValue({ kind: "ask", reason: "unknown" });
  alive.current = false;
  await send();
  expect(keepUnsentAsDraft).toHaveBeenCalledWith("shell", {
    text: "/task Fix it",
    attachments: [],
  });
  expect(commands.taskNotice).toBeUndefined();
});

it("never asks for a new id when a new task's send is tried again", async () => {
  createSessionTask
    .mockResolvedValueOnce({ kind: "ask", reason: "unknown" })
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockResolvedValue({ kind: "created", ...work });
  await send();
  await act(async () => commands.taskNotice?.createNew?.());
  await act(async () => commands.taskNotice?.retry?.());
  expect(createSessionTask.mock.calls.map(([, , options]) => !!options.createNew)).toEqual([
    false,
    true,
    false,
  ]);
});

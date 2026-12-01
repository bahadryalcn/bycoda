// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useAppCommands } from "./useAppCommands";

const createSessionTask = vi.hoisted(() => vi.fn());
vi.mock("../../tasks/public/taskCreation", () => ({ createSessionTask }));
vi.mock("../../automations/public/proposal", () => ({ openAutomationProposal: vi.fn() }));
vi.mock("../model/sendBudgetGate", () => ({ keepUnsentAsDraft: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("gives every task notice its own id, also when the text is the same", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  createSessionTask.mockResolvedValue({ kind: "task", id: "work-a", title: "Fix it" });
  let commands!: ReturnType<typeof useAppCommands>;
  function Probe() {
    commands = useAppCommands({
      session: { id: "chat" } as never,
      shellId: "chat",
      alive: { current: true },
      refuse: () => false,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));

  await act(async () => void commands.runAppCommand("/task Fix it", [], undefined));
  const first = commands.taskNotice;
  act(() => commands.dismissTaskNotice());
  expect(commands.taskNotice).toBeUndefined();
  await act(async () => void commands.runAppCommand("/task Fix it", [], undefined));

  expect(commands.taskNotice?.text).toBe(first?.text);
  expect(commands.taskNotice?.id).not.toBe(first?.id);
  await act(async () => root.unmount());
});

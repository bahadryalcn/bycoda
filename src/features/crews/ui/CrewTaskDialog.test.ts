// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrewTaskDialog } from "./CrewTaskDialog";

const h = vi.hoisted(() => ({
  saveTask: vi.fn(),
  startTask: vi.fn(),
  refetch: vi.fn(),
  newDraft: vi.fn(),
  data: {
    machine: { id: "m1", name: "Mac" },
    project: { id: "p1" },
    definitions: [],
    modelPoolsSupported: false,
    taskExecutionSupported: true,
  },
}));

vi.mock("../../tasks/public/taskCreation", () => ({
  newTaskDraft: (cwd: string, harness?: string, model?: string) => {
    h.newDraft(cwd, harness, model);
    return { cwd, model: model ?? "", modelSettings: {} };
  },
  saveTask: h.saveTask,
  startTask: h.startTask,
  newComposerDraft: (draft: object) => ({ ...draft, shape: "task", when: "now" }),
  WorkComposerDialog: ({
    draft,
    notice,
    onSaveTask,
    onCancel,
    crewPreselected,
  }: {
    draft: { executor?: object; when: string };
    notice?: string;
    onSaveTask: (mode: string, draft: object) => void;
    onCancel: () => void;
    crewPreselected?: boolean;
  }) =>
    createElement(
      "div",
      null,
      notice,
      createElement(
        "button",
        {
          type: "button",
          "data-preselected": String(!!crewPreselected),
          "data-executor": JSON.stringify(draft.executor),
          "data-when": draft.when,
          onClick: () => onSaveTask("queued", { cwd: "/repo", model: "" }),
        },
        "submit",
      ),
      createElement("button", { type: "button", onClick: onCancel }, "cancel"),
    ),
}));
vi.mock("../../connections/public/HostModelSource", () => ({
  HostModelSource: ({ children }: { children: unknown }) => children,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  h.refetch.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const task = { id: "t1", machineId: "m1", workspaceControlsSupported: true };
const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);
const click = async (label: string) => {
  const target = button(label);
  expect(target).toBeDefined();
  await act(async () => {
    target!.click();
  });
};
const render = (onClose = vi.fn(), definitionId?: string) => {
  act(() => {
    root.render(
      createElement(CrewTaskDialog, {
        cwd: "/repo",
        state: { data: h.data, error: undefined, refetch: h.refetch } as never,
        definitionId,
        onClose,
      }),
    );
  });
  return onClose;
};

it("keeps the form and reports a creation failure without a success notice", async () => {
  h.saveTask.mockRejectedValue(new Error("offline"));
  const onClose = render();
  await click("submit");
  expect(button("submit")).toBeDefined();
  expect(text()).not.toContain("Task created");
  expect(h.startTask).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps the created identity when the start fails and retries only the start", async () => {
  const second = Promise.withResolvers<typeof task>();
  const third = Promise.withResolvers<typeof task>();
  h.saveTask.mockResolvedValue(task);
  h.startTask
    .mockRejectedValueOnce(new Error("lost connection"))
    .mockImplementationOnce(() => second.promise)
    .mockImplementationOnce(() => third.promise);
  const onClose = render();
  await click("submit");
  expect(text()).toContain("could not be started");
  expect(button("submit")).toBeUndefined();
  expect(onClose).not.toHaveBeenCalled();

  await click("Retry");
  const retryButton = button("Retry");
  const closeButton = button("Close");
  const modalCloseButton = [...document.querySelectorAll("button")].find(
    (entry) => entry.getAttribute("aria-label") === "Close",
  );
  expect(retryButton?.getAttribute("aria-busy")).toBe("true");
  expect(retryButton?.getAttribute("aria-disabled")).toBe("true");
  expect(closeButton?.disabled).toBe(true);

  // Both close paths and duplicate retries are guarded while the start retry is in flight.
  await act(async () => {
    retryButton?.click();
    closeButton?.click();
    modalCloseButton?.click();
  });
  expect(h.saveTask).toHaveBeenCalledTimes(1);
  expect(h.startTask).toHaveBeenCalledTimes(2);
  expect(h.startTask.mock.calls[1][0]).toBe(task);
  expect(onClose).not.toHaveBeenCalled();

  // After a second failure, controls are restored and the same receipt is preserved.
  await act(async () => {
    second.reject(new Error("still offline"));
    await Promise.resolve();
  });
  expect(text()).toContain("still offline");
  expect(button("Retry")?.getAttribute("aria-busy")).not.toBe("true");
  expect(button("Retry")?.getAttribute("aria-disabled")).not.toBe("true");
  expect(button("Close")?.disabled).toBe(false);
  expect(onClose).not.toHaveBeenCalled();

  // Retrying again uses the exact same receipt and closes once on completion.
  await click("Retry");
  expect(h.startTask).toHaveBeenCalledTimes(3);
  expect(h.startTask.mock.calls[2][0]).toBe(task);
  await act(async () => {
    third.resolve(task);
    await Promise.resolve();
  });
  expect(h.saveTask).toHaveBeenCalledTimes(1);
  expect(h.refetch).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("closes after a confirmed start even when the list refresh fails", async () => {
  h.saveTask.mockResolvedValue(task);
  h.startTask.mockResolvedValue(task);
  h.refetch.mockRejectedValue(new Error("refresh offline"));
  const onClose = render();
  await click("submit");
  expect(h.saveTask).toHaveBeenCalledTimes(1);
  expect(text()).not.toContain("could not be started");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("explains instead of showing the form when the host cannot run crew tasks", () => {
  h.data.taskExecutionSupported = false;
  try {
    render();
    expect(button("submit")).toBeUndefined();
    expect(text()).toContain("does not support crew work yet");
  } finally {
    h.data.taskExecutionSupported = true;
  }
});

it("forgets the draft when the dialog is cancelled", async () => {
  const onClose = render();
  await act(async () => {
    button("cancel")?.click();
  });
  expect(onClose).toHaveBeenCalled();
  // A reopened dialog starts from a fresh draft rather than the abandoned one.
  expect(h.newDraft).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  root = createRoot(container);
  render();
  expect(h.newDraft).toHaveBeenCalledTimes(2);
});

it("does not ask for the crew again when the caller named it", () => {
  render(vi.fn(), "crew-1");
  expect(button("submit")?.getAttribute("data-preselected")).toBe("true");
});

it("opens the work composer with the named crew as the executor", () => {
  render(vi.fn(), "crew-1");
  expect(JSON.parse(button("submit")!.getAttribute("data-executor")!)).toEqual({
    kind: "crew",
    crewDefinitionId: "crew-1",
  });
  expect(button("submit")?.getAttribute("data-when")).toBe("now");
});

it("leaves the crew choice to the form when several crews exist and none was named", () => {
  h.data.definitions = [
    { id: "a", agents: [], policy: { runtimeMode: "supervised" } },
    { id: "b", agents: [], policy: { runtimeMode: "supervised" } },
  ] as never;
  try {
    render();
    expect(button("submit")?.getAttribute("data-preselected")).toBe("false");
  } finally {
    h.data.definitions = [];
  }
});

it("supplies a non-empty fallback model when a crew coordinator has no fixed candidates", () => {
  h.data.definitions = [
    {
      id: "pool-crew",
      agents: [{ role: "coordinator", candidates: [] }],
      policy: { runtimeMode: "supervised" },
    },
  ] as never;
  try {
    render(vi.fn(), "pool-crew");
    expect(h.newDraft).toHaveBeenCalledWith(
      "/repo",
      expect.any(String),
      expect.stringMatching(/.+/),
    );
  } finally {
    h.data.definitions = [];
  }
});

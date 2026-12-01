// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { extractChatCitations } from "../model/chatCitation";
import { CodeExecutionProvider, CodeRunButton } from "./CodeExecutionContext";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  start: vi.fn(),
  dialog: vi.fn(() => null),
  toast: vi.fn(),
}));
vi.mock("../../terminal/public/codeExecution", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createCodeTerminal: mocks.create,
  CodeTerminalDialog: mocks.dialog,
}));
vi.mock("../../../shared/ui/ToastRegion", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { show: mocks.toast },
}));
afterEach(() => vi.clearAllMocks());

it("hides execution outside session scope and on non-shell fences", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeRunButton, { code: "echo hi", language: "bash", incomplete: false }),
      ),
    );
    expect(container.querySelector("button")).toBeNull();
    await act(async () =>
      root.render(
        createElement(CodeExecutionProvider, {
          scope: { sessionId: "s", projectCwd: "/project", native: true },
          cwd: "/project",
          children: createElement(CodeRunButton, {
            code: "print('hi')",
            language: "python",
            incomplete: false,
          }),
        }),
      ),
    );
    expect(container.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(["~", "C:/project"])(
  "hides Run when another computer's conversation has no address (%s)",
  async (projectCwd) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          createElement(CodeExecutionProvider, {
            scope: { sessionId: "s", projectCwd, native: false },
            cwd: projectCwd,
            children: createElement(CodeRunButton, {
              code: "echo hi",
              language: "bash",
              incomplete: false,
            }),
          }),
        ),
      );
      expect(container.querySelector("button")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it("runs in the conversation's own folder when the transcript does not name it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.start.mockResolvedValue(undefined);
  mocks.create.mockReturnValue({ start: mocks.start });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeExecutionProvider, {
          scope: { sessionId: "s", projectCwd: "~", native: true, cwd: "/scratch/shop" },
          cwd: "~",
          children: createElement(CodeRunButton, {
            code: "echo hi",
            language: "bash",
            incomplete: false,
          }),
        }),
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ cwd: "/scratch/shop" });
  } finally {
    await act(async () => root.unmount());
  }
});

it("blocks partial source and executes complete source once despite double click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.start.mockResolvedValue(undefined);
  mocks.create.mockReturnValue({ start: mocks.start });
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (incomplete: boolean) =>
    createElement(CodeExecutionProvider, {
      scope: { sessionId: "s", projectCwd: "/project", native: true },
      cwd: "/project/tree",
      children: createElement(CodeRunButton, { code: "echo hi\n", language: "bash", incomplete }),
    });
  try {
    await act(async () => root.render(render(true)));
    expect(container.querySelector("button")?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => root.render(render(false)));
    await act(async () => {
      container.querySelector("button")!.click();
      container.querySelector("button")!.click();
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      command: "echo hi",
      shellKind: "posix",
      cwd: "/project/tree",
    });
    expect(mocks.start).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("opens a native run in the project dock and reports its settled output once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const listeners = new Set<() => void>();
  let state = { id: "run-1", phase: "starting", shell: "bash", profile: "bash", output: "" };
  const controller = {
    start: vi.fn(async () => {
      state = { ...state, phase: "running" };
    }),
    snapshot: () => ({ ...state, truncated: false, exitCode: 0 }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  mocks.create.mockReturnValue(controller);
  const openTerminal = vi.fn().mockReturnValue(true);
  const report = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeExecutionProvider, {
          scope: { sessionId: "s", projectCwd: "/project", native: true, openTerminal },
          cwd: "/project",
          onReport: report,
          children: createElement(CodeRunButton, {
            code: "echo hi",
            language: "bash",
            incomplete: false,
          }),
        }),
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(openTerminal).toHaveBeenCalledWith("s", "/project", "bash", "run-1");
    state = { ...state, phase: "exited", output: "hi" };
    for (const listener of listeners) listener();
    for (const listener of listeners) listener();
    expect(report).toHaveBeenCalledTimes(1);
    expect(extractChatCitations(report.mock.calls[0][0])).toMatchObject({
      text: "",
      citations: [
        {
          text: "hi",
          terminal: { command: "echo hi", cwd: "/project", shell: "bash", exitCode: 0 },
        },
      ],
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  ["exited", 1],
  ["unknown", 0],
])("adds a closed dock command once, only when it ended (%s)", async (end, reports) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const listeners = new Set<() => void>();
  let phase = "running";
  mocks.create.mockReturnValue({
    start: async () => {},
    snapshot: () => ({
      id: "run-closed",
      phase,
      shell: "bash",
      profile: "bash",
      output: "so far",
      truncated: false,
      exitCode: null,
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const report = vi.fn();
  const container = document.createElement("div");
  const view = createRoot(container);
  try {
    await act(async () =>
      view.render(
        createElement(CodeExecutionProvider, {
          scope: { sessionId: "s", projectCwd: "/project", native: true, openTerminal: () => true },
          cwd: "/project",
          onReport: report,
          children: createElement(CodeRunButton, {
            code: "sleep 10",
            language: "bash",
            incomplete: false,
          }),
        }),
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    phase = end;
    for (const listener of [...listeners]) listener();
    for (const listener of [...listeners]) listener();
    expect(report).toHaveBeenCalledTimes(reports);
    if (reports)
      expect(extractChatCitations(report.mock.calls[0][0]).citations).toMatchObject([
        { text: "so far", terminal: { exitCode: null } },
      ]);
  } finally {
    await act(async () => view.unmount());
  }
});

it("opens a remote run in the project dock before dispatching it on the Host", async () => {
  const controller = {
    snapshot: () => ({ id: "remote-run", phase: "starting" }),
    start: vi.fn(async () => {}),
  };
  mocks.create.mockReturnValue(controller);
  const openRemoteTerminal = vi.fn(() => {
    expect(controller.start).not.toHaveBeenCalled();
    return true;
  });
  const cwd = "remote://mac/project";
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeExecutionProvider, {
          scope: { sessionId: "s", projectCwd: cwd, native: false, openRemoteTerminal },
          cwd,
          children: createElement(CodeRunButton, {
            code: "sleep 10",
            language: "bash",
            incomplete: false,
          }),
        }),
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(openRemoteTerminal).toHaveBeenCalledWith(
      "s",
      expect.objectContaining({ controller, options: expect.objectContaining({ cwd }) }),
    );
    expect(controller.start).toHaveBeenCalledOnce();
    expect(mocks.dialog).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a deferred native startup failure in the fallback dialog without a toast", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const controller = {
    start: vi.fn(async () => {}),
    snapshot: () => ({
      phase: "unknown",
      actionError: new Error("[RPC_TIMEOUT] Terminal profiles timed out."),
    }),
  };
  mocks.create.mockReturnValue(controller);
  const openTerminal = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(CodeExecutionProvider, {
          scope: { sessionId: "s", projectCwd: "/project", native: true, openTerminal },
          cwd: "/project",
          children: createElement(CodeRunButton, {
            code: "echo hi",
            language: "bash",
            incomplete: false,
          }),
        }),
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(mocks.dialog).toHaveBeenCalledOnce();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(openTerminal).not.toHaveBeenCalled();
    expect(controller.start).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

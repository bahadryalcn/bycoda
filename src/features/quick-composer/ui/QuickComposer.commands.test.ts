// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { QuickComposer } from "./QuickComposer";
import { quickNativeReply } from "../model/nativeQuickLaunch.fixture";
import { createQuickComposerClosureRuntime } from "../model/quickComposerClosure";
import { createMountedComposerRegistry } from "../../sessions/data/composerClosure";
import { PersistenceDrainRegistry } from "../../sessions/data/persistenceDrain";

const native = vi.hoisted(() => ({
  shown: () => {},
  mac: true,
  turkish: false,
}));
vi.mock("../../../shared/i18n", async (original) => ({
  ...(await original<typeof import("../../../shared/i18n")>()),
  useLocale: () => (native.turkish ? "tr" : "en"),
}));
vi.mock("../../sessions/model/plan", async (original) => {
  const actual = await original<typeof import("../../sessions/model/plan")>();
  return {
    ...actual,
    PLAN_COMMAND: {
      ...actual.PLAN_COMMAND,
      get name() {
        return native.turkish ? "inspect" : actual.PLAN_COMMAND.name;
      },
    },
  };
});
vi.mock("../../../platform/tauri/platform", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/platform")>()),
  get IS_MAC() {
    return native.mac;
  },
  get MOD() {
    return native.mac ? "⌘" : "Ctrl+";
  },
}));
vi.mock("../../workspaces/model/workspaceCreation", () => ({
  shortWorkspaceRef: (value: string) => value,
  useWorkspaceCreation: (_cwd: string, _active: boolean, choice?: string) => ({
    mode: choice ?? "current",
    pending: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(async (name, callback) => {
    if (name === "quick_composer_shown") native.shown = callback;
    return () => {};
  }),
}));
vi.mock("./useQuickPickerMotion", () => ({ useQuickPickerMotion: () => {} }));
vi.mock("./QuickWorkspaceControls", () => ({
  QuickWorkspaceControls: () => null,
}));
vi.mock("./QuickProjectIcon", () => ({
  QuickProjectIcon: () => null,
  loadQuickProjectAppearance: () => ({}),
}));
vi.mock("./QuickModelSelector", () => ({ QuickModelSelector: () => null }));
vi.mock("../../sessions/ui/useComposerSkills", () => ({
  useComposerSkills: () => ({
    skills: [{ name: "break-ui", invocation: "break-ui", kind: "file" }],
  }),
}));
vi.mock("./useQuickAttachments", () => ({
  useQuickAttachments: () => ({ files: [], clear: () => {}, clearAfterHandoff: async () => {} }),
}));
vi.mock("../model/quickComposer", async (actual) => ({
  ...(await actual<object>()),
  loadQuickProjects: () => ["/tmp/project"],
  initialQuickChoice: () => ({ harness: "codex", model: "test" }),
  resolveQuickModel: () => ({
    harness: "codex",
    id: "test",
    name: "Test model",
  }),
}));

let root: Root;
let container: HTMLDivElement;
let prompt: HTMLTextAreaElement;

function commands() {
  return container.querySelector('[role="listbox"][aria-label="Commands"]');
}

function input(text: string, cursor = text.length) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      prompt,
      text,
    );
    prompt.setSelectionRange(cursor, cursor);
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function key(key: string, options: KeyboardEventInit = {}) {
  await act(async () => {
    prompt.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...options,
      }),
    );
  });
}

beforeEach(async () => {
  native.mac = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    callback();
    return 0;
  });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => quickNativeReply(command, args));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const closure = createQuickComposerClosureRuntime(
    createMountedComposerRegistry({
      registry: new PersistenceDrainRegistry(),
      publish: async () => {},
    }),
  );
  await act(async () => root.render(createElement(QuickComposer, { onShown: () => {}, closure })));
  prompt = container.querySelector("textarea")!;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("exposes the active project option on the focused project search", async () => {
  await key("p", { metaKey: true });
  const search = container.querySelector<HTMLInputElement>(
    '[role="combobox"][aria-label="Search projects"]',
  )!;
  const list = container.querySelector('[role="listbox"][aria-label="Projects"]')!;
  const option = list.querySelector('[role="option"]')!;
  await act(async () => {
    search.focus();
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
  expect(document.activeElement).toBe(search);
  expect(search.getAttribute("aria-controls")).toBe(list.id);
  expect(search.getAttribute("aria-activedescendant")).toBe(option.id);
  expect(option.getAttribute("aria-selected")).toBe("true");
});

it("highlights a link after a mode without changing the draft", () => {
  input("/plan Review https://example.com/path");
  expect(prompt.value).toBe("/plan Review https://example.com/path");
  expect(container.querySelector("[data-composer-link-token]")).not.toBeNull();
});

it("capitalizes a command label using the active locale", () => {
  native.turkish = true;
  try {
    input("/ins");
    expect(container.querySelector("#quick-command-plan")?.textContent).toContain("İnspect");
  } finally {
    native.turkish = false;
  }
});

it("uses Control+Enter to start and open a Windows session", async () => {
  native.mac = false;
  input("Windows quick launch");
  await key("Enter", { ctrlKey: true });
  expect(invoke).toHaveBeenCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({ prompt: "Windows quick launch", reveal: true }),
      }),
    }),
  );
  expect(prompt.value).toBe("");
});

it.each(["\n    /crew:docs Go\n", "/draft\n    /crew:docs Go"])(
  "keeps the indentation that makes the first line of %j code",
  async (text) => {
    native.mac = false;
    input(text);
    await key("Enter", { ctrlKey: true });
    expect(invoke).toHaveBeenCalledWith(
      "quick_composer_submit_intent",
      expect.objectContaining({
        submission: expect.objectContaining({
          request: expect.objectContaining({ prompt: "    /crew:docs Go" }),
        }),
      }),
    );
  },
);

it.each([
  { key: "p", label: "project" },
  { key: ".", label: "Test model" },
])(
  "opens the Windows picker with Control+$key without changing the draft",
  async ({ key: chord, label }) => {
    native.mac = false;
    input("Retain this Windows draft");
    await key(chord, { ctrlKey: true });
    const trigger = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === label,
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(prompt.value).toBe("Retain this Windows draft");
  },
);

it.each(["/break-ui", "$break-ui"])("deletes skill %s as one token", async (token) => {
  input(`use ${token}`);
  await key("Backspace");
  expect(prompt.value).toBe("use ");
});

it("shows launch progress once and preserves a newer draft after completion", async () => {
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "quick_composer_submit_intent")
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return quickNativeReply(command, args);
  });
  input("First request");
  const start = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Start",
  )!;
  start.focus();
  act(() => {
    start.click();
    start.click();
  });
  await act(async () => {});
  expect(
    vi.mocked(invoke).mock.calls.filter(([command]) => command === "quick_composer_submit_intent"),
  ).toHaveLength(1);
  expect(start.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(start);
  input("Next draft while the first request finishes");
  await act(async () => finish());
  expect(prompt.value).toBe("Next draft while the first request finishes");
  expect(start.getAttribute("aria-busy")).not.toBe("true");
});

it("keeps a failed launch draft and exposes the complete error for recovery", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "quick_composer_submit_intent")
      throw new Error("Reconnect the owning computer before retrying this unchanged draft.");
    return quickNativeReply(command, args);
  });
  input("Keep this request");
  await key("Enter");
  expect(prompt.value).toBe("Keep this request");
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Could not start the session.");
  await act(async () => alert.querySelector("button")!.click());
  expect(document.body.textContent).toContain(
    "Reconnect the owning computer before retrying this unchanged draft.",
  );
});

it.each(["Enter", "Tab"])(
  "hides Operator, completes Plan with %s and preserves typed /operator",
  async (completionKey) => {
    input("/");
    expect(commands()?.textContent).not.toContain("Operator");
    input("/pl");
    await key("ArrowDown");
    await key("ArrowUp");
    expect(commands()?.querySelector('[aria-selected="true"]')?.textContent).toContain("Plan");
    await key(completionKey);
    expect(prompt.value).toBe("/plan ");
    expect(prompt.selectionStart).toBe(prompt.value.length);
    expect(commands()).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("quick_composer_submit_intent", expect.anything());

    input("/operator list my notes");
    await key("Enter");
    expect(invoke).toHaveBeenCalledWith(
      "quick_composer_submit_intent",
      expect.objectContaining({
        submission: expect.objectContaining({
          request: expect.objectContaining({
            prompt: "/operator list my notes",
            reveal: false,
          }),
        }),
      }),
    );
    expect(prompt.value).toBe("");
  },
);

it("completes a command by mouse while preserving the rest of the prompt and caret", async () => {
  input("  /pl list my notes", 5);
  await act(async () => commands()!.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(prompt.value).toBe("  /plan list my notes");
  expect(prompt.selectionStart).toBe("  /plan ".length);
  expect(prompt.selectionEnd).toBe(prompt.selectionStart);
  expect(document.activeElement).toBe(prompt);
  expect(commands()).toBeNull();
});

it("closes command suggestions with Escape before dismissing the composer", async () => {
  input("/op");
  await key("Escape");
  expect(commands()).toBeNull();
  expect(prompt.value).toBe("/op");
  expect(invoke).not.toHaveBeenCalledWith("quick_composer_dismiss");
  await key("Escape");
  expect(invoke).toHaveBeenCalledWith("quick_composer_dismiss");
});

it("does not suggest Operator inside normal text or paths and filters unknown commands", () => {
  for (const text of ["Explain /op", "/tmp/project", "https://example.com", "> /op"]) {
    input(text);
    expect(commands()).toBeNull();
  }
  input("/unknown");
  expect(commands()?.textContent).toContain("No matches");
  expect(commands()?.querySelector('[role="option"]')).toBeNull();
});

it("preserves typed /operator for start-and-open and retains it after a failed launch", async () => {
  input("/operator list my notes");
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "quick_composer_submit_intent") throw new Error("Could not start session");
    return quickNativeReply(command, args);
  });
  await key("Enter", { metaKey: true });
  expect(invoke).toHaveBeenCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({
          prompt: "/operator list my notes",
          reveal: true,
        }),
      }),
    }),
  );
  expect(prompt.value).toBe("/operator list my notes");
  expect(container.textContent).toContain("Could not start the session.");
  await act(async () => native.shown());
  expect(prompt.value).toBe("/operator list my notes");
  await key("Enter", { metaKey: true });
  expect(prompt.value).toBe("");
});

it("does not consume command selection keys during IME composition", async () => {
  input("/op");
  await key("Enter", { isComposing: true });
  expect(prompt.value).toBe("/op");
  expect(commands()).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("quick_composer_submit_intent", expect.anything());
});

function modePill() {
  return container.querySelector('[aria-label^="Turn off"]');
}

it("lists every mode command and launches each in its mode", async () => {
  input("/");
  const listed = commands()!.textContent;
  for (const name of ["Plan", "Orchestrator", "Draft"]) expect(listed).toContain(name);
  expect(listed).not.toContain("Operator");

  input("/orch");
  await key("Enter");
  expect(prompt.value).toBe("/orchestrator ");
  // The command shows in the prompt only; the floating UI has no mode pill.
  expect(modePill()).toBeNull();
  input("/orchestrator ship it");
  await key("Enter");
  expect(invoke).toHaveBeenLastCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({
          prompt: "ship it",
          intent: "orchestrate",
        }),
      }),
    }),
  );

  input("/draft remember this");
  expect(container.textContent).toContain("Save draft");
  await key("Enter");
  expect(invoke).toHaveBeenLastCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({ prompt: "remember this", draft: true }),
      }),
    }),
  );
});

it("keeps /plan in the prompt and sends the plan intent", async () => {
  input("/pla");
  await key("Enter");
  expect(prompt.value).toBe("/plan ");
  input("/plan sketch the refactor");
  await key("Enter");
  expect(invoke).toHaveBeenLastCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({
          prompt: "sketch the refactor",
          intent: "plan",
        }),
      }),
    }),
  );
});

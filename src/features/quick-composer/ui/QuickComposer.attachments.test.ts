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
  hide: vi.fn(),
  shown: () => {},
  submitFails: false,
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
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide: native.hide }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(async (name, callback) => {
    if (name === "quick_composer_shown") native.shown = callback;
    return () => {};
  }),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  pickFiles: async () => ["/tmp/image.png"],
  basename: (path: string) => path.split("/").pop(),
  subscribeGitChanged: () => () => {},
  gitBranches: async () => null,
  saveGeneratedImage: vi.fn(),
  deleteGeneratedImages: vi.fn(),
}));
vi.mock("./useQuickPickerMotion", () => ({ useQuickPickerMotion: () => {} }));
vi.mock("./QuickProjectIcon", () => ({
  QuickProjectIcon: () => null,
  loadQuickProjectAppearance: () => ({}),
}));
vi.mock("./QuickModelSelector", () => ({ QuickModelSelector: () => null }));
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
function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
  )!;
}
async function attach() {
  act(() => button("Add attachment").click());
  await act(async () => {
    button("Choose files…").click();
  });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    callback();
    return 0;
  });
  native.submitFails = false;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "inspect_paths")
      return [{ path: "/tmp/image.png", name: "image.png", size: 4, isDir: false }];
    if (cmd === "read_file_base64") return "dGVzdA==";
    if (cmd === "quick_composer_submit_intent" && native.submitFails)
      throw new Error("Could not start session");
    return quickNativeReply(cmd, args);
  });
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
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("uploads from the plus menu, preserves attachments on dismissal, and submits them", async () => {
  await attach();
  expect(container.querySelector('[data-composer-attachment-kind="image"]')).not.toBeNull();
  expect(container.querySelector('button[aria-label="Open image.png full screen"]')).not.toBeNull();
  act(() => button("Close composer").click());
  expect(invoke).toHaveBeenCalledWith("quick_composer_dismiss");
  await act(async () => native.shown());
  expect(container.querySelector('button[aria-label="Open image.png full screen"]')).not.toBeNull();
  expect(button("Start").disabled).toBe(false);
  await act(async () => button("Start").click());
  expect(invoke).toHaveBeenCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({
          prompt: "[Image 1 · 4 B]",
          attachments: [expect.objectContaining({ path: "/tmp/image.png", kind: "image" })],
        }),
      }),
    }),
  );
  expect(container.querySelector('button[aria-label="Open image.png full screen"]')).toBeNull();
});

it("retains attachments for retry if starting the session fails", async () => {
  await attach();
  native.submitFails = true;
  await act(async () => button("Start").click());
  expect(container.textContent).toContain("Could not start the session.");
  expect(container.querySelector('button[aria-label="Open image.png full screen"]')).not.toBeNull();
  expect(button("Start").disabled).toBe(false);
});

it("selects permissions separately and sends them with the existing attachments", async () => {
  await attach();
  act(() => button("Permissions").click());
  const menu = container.querySelector('[role="listbox"][aria-label="Permissions"]')!;
  expect(document.activeElement).toBe(menu);
  act(() => menu.querySelectorAll<HTMLButtonElement>('[role="option"]')[3].click());
  expect(container.querySelector('[role="listbox"][aria-label="Permissions"]')).toBeNull();
  await act(async () => button("Start").click());
  expect(invoke).toHaveBeenCalledWith(
    "quick_composer_submit_intent",
    expect.objectContaining({
      submission: expect.objectContaining({
        request: expect.objectContaining({
          runtimeMode: "full-access",
          attachments: [expect.objectContaining({ path: "/tmp/image.png" })],
        }),
      }),
    }),
  );
});

it("references an attachment in the prompt and drops the token with the chip", async () => {
  const prompt = container.querySelector<HTMLTextAreaElement>("textarea")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(prompt, "fix the");
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await attach();
  expect(prompt.value).toBe("fix the [Image 1 · image.png · 4 B] ");
  expect(button("Insert [Image 1 · image.png · 4 B] into the message")).toBeDefined();

  act(() => button("Remove image.png").click());
  expect(prompt.value).toBe("fix the");
});

it.each(["Backspace", "Delete"])("%s removes an attachment token and its card", async (key) => {
  await attach();
  const prompt = container.querySelector<HTMLTextAreaElement>("textarea")!;
  const at = key === "Backspace" ? prompt.value.length : 0;
  prompt.setSelectionRange(at, at);
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => prompt.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(prompt.value).toBe("");
  expect(container.querySelector('[aria-label="Remove image.png"]')).toBeNull();
});

it("Backspace takes a scoped mention without removing the neighboring reference", () => {
  const prompt = container.querySelector<HTMLTextAreaElement>("textarea")!;
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(prompt, "@notes:plan @crews:planner ");
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const edit = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
  act(() => prompt.dispatchEvent(edit));
  expect(edit.defaultPrevented).toBe(true);
  expect(prompt.value).toBe("@notes:plan ");
});

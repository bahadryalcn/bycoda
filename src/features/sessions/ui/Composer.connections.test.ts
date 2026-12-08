// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectFile } from "../../../platform/tauri/fs";

const seen = vi.hoisted(() => ({
  mentions: {} as Record<string, unknown>,
  queue: {} as Record<string, unknown>,
  picked: null as ProjectFile | null,
  voice: [] as { sessionId?: string }[],
}));

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: async () => [],
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));
vi.mock("../../voice/public/dictationActivity", () => ({ activeDictations: () => seen.voice }));
vi.mock("./MessageQueue", () => ({
  MessageQueue: (props: Record<string, unknown>) => {
    seen.queue = props;
    return null;
  },
}));
vi.mock("./useComposerMentionSources", async (original) => {
  const actual = await original<typeof import("./useComposerMentionSources")>();
  const { buildMentionIndex } = await import("../../files/public/fileMentions");
  return {
    ...actual,
    useComposerMentionSources: (input: Parameters<typeof actual.useComposerMentionSources>[0]) => {
      seen.mentions = input;
      const result = actual.useComposerMentionSources(input);
      return seen.picked
        ? {
            ...result,
            rankedFiles: [seen.picked],
            mentionIndex: buildMentionIndex([seen.picked]),
            fileRankingPending: false,
          }
        : result;
    },
  };
});

import { Composer } from "./Composer";
import { insertDictatedText } from "./composerTextareaEdit";
import { returnToComposer } from "../model/composerIntake";
import { setComposerAttachments, setComposerMcpTags } from "../model/draftCache";
import { newMcpTag } from "../model/mcpPicker";

const note = { id: "n", slug: "n", title: "Review", body: "Check the totals" };
let container: HTMLDivElement;
let root: Root;
let chat = 0;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(seen, { mentions: {}, queue: {}, picked: null, voice: [] });
  chat += 1;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const sessionId = () => `connections-${chat}`;

async function render(props: Partial<ComponentProps<typeof Composer>> = {}) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        focused: false,
        harness: "claude",
        model: "m",
        runtimeMode: "supervised",
        executionCwd: "/work/shop",
        sessionId: sessionId(),
        hideProjectPicker: true,
        hideBranchPicker: true,
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: () => {},
        ...props,
      }),
    ),
  );
  return container.querySelector("textarea")!;
}

async function type(field: HTMLTextAreaElement, text: string) {
  await act(async () => {
    field.focus();
    field.value = text;
    field.setSelectionRange(text.length, text.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEnter(field: HTMLTextAreaElement) {
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

// 22: notes and saved servers follow the computer, not the Host connection.
it.each([true, false])(
  "offers this computer's notes and servers only here (runs here: %s)",
  async (runsHere) => {
    const field = await render({
      remoteSession: true,
      runsHere,
      cwd: "/work/shop",
      executionCwd: "~",
    });
    await type(field, "@");
    expect(seen.mentions).toMatchObject({
      runsHere,
      projectCwd: "/work/shop",
      mentionOpen: runsHere,
    });
    expect(seen.queue.suggestions).toMatchObject({ runsHere, projectCwd: "/work/shop" });
  },
);

it("writes a picked path with spaces as one mention in a Host-backed chat", async () => {
  seen.picked = {
    name: "price list.md",
    relative: "docs/price list.md",
    path: "/work/shop/docs/price list.md",
    positions: [],
  } as ProjectFile;
  const field = await render({ remoteSession: true, runsHere: true, cwd: "/work/shop" });
  await type(field, "@price");
  await pressEnter(field);
  expect(field.value).toMatch(/^@docs\/\S+ $/);
});

// 30
it.each([true, false])("lists /btw only where it is offered: %s", async (sideQuestions) => {
  const field = await render({
    remoteSession: true,
    sideQuestions,
    onBtwCommand: () => true,
  });
  await type(field, "/bt");
  const rows = [...document.querySelectorAll('[role="option"]')];
  expect(rows.some((row) => row.textContent?.includes("/btw"))).toBe(sideQuestions);
});

// 32
it("changes the project of a Host-backed chat and keeps its draft", async () => {
  const onCwdChange = vi.fn();
  const onNewTerminal = vi.fn();
  const props = {
    remoteSession: true,
    hideProjectPicker: false,
    cwd: "/work/garden",
    recents: [{ path: "/work/shop", openedAt: 1 }],
    onCwdChange,
    onNewTerminal,
  };
  const field = await render(props);
  await type(field, "Keep this draft");
  const choose = async (label: string) => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label^="Project "]')!.click(),
    );
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.includes(label),
    );
    await act(async () => row!.click());
  };
  await choose("shop");
  expect(onCwdChange).toHaveBeenLastCalledWith("/work/shop");
  await choose("Standalone chats");
  expect(onCwdChange).toHaveBeenLastCalledWith("~");
  await choose("New terminal");
  expect(onNewTerminal).toHaveBeenCalledOnce();
  expect(field.value).toBe("Keep this draft");

  await render({ ...props, hideProjectPicker: true });
  expect(container.querySelector('button[aria-label^="Project "]')).toBeNull();
});

it.each([true, false])(
  "lets a typed /mcp list this computer's servers only here (runs here: %s)",
  async (runsHere) => {
    const field = await render({ remoteSession: true, runsHere, executionCwd: "/work/scratch" });
    await type(field, "/mcp");
    // The button runs the typed command, whatever the open menu lists.
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click(),
    );
    expect(!!document.querySelector('[aria-label="Choose an MCP server"]')).toBe(runsHere);
    expect(field.value).toBe(runsHere ? "" : "/mcp");
    if (!runsHere)
      expect(container.textContent).toContain(
        "MCP servers can only be added to chats on this computer.",
      );
  },
);

// 16
it("fades partial dictation directly after the field", async () => {
  const field = await render();
  await act(async () => insertDictatedText(field, "check the totals", false, "one"));
  const layer = field.nextElementSibling;
  expect(layer?.hasAttribute("data-composer-dictation-preview")).toBe(true);
  expect(layer?.querySelector("span")?.textContent).toBe("check the totals");
  await act(async () => insertDictatedText(field, "check the totals", true, "one"));
  expect(container.querySelector("[data-composer-dictation-preview]")).toBeNull();
});

// 35
it("takes a returned text without moving the focus or activating the pane", async () => {
  const onDraftChange = vi.fn();
  const onFocus = vi.fn();
  const field = await render({ onDraftChange, onFocus });
  field.blur();
  const focusField = vi.spyOn(field, "focus");
  let taken = false;
  await act(async () => {
    taken = returnToComposer(sessionId(), "Check the totals");
  });
  expect(taken).toBe(true);
  expect(field.value).toBe("Check the totals");
  expect(onDraftChange).toHaveBeenLastCalledWith("Check the totals");
  expect(focusField).not.toHaveBeenCalled();
  expect(onFocus).not.toHaveBeenCalled();
  expect(returnToComposer(sessionId(), "Another message")).toBe(false);
  expect(field.value).toBe("Check the totals");
});

it.each<[string, Partial<ComponentProps<typeof Composer>>, (() => void)?]>([
  ["typed text", { initialDraft: "Newer text" }],
  ["a card", { noteCard: note }],
  ["an earlier message being edited", { editingLastTurn: true, editLastTurnSupported: true }],
  ["a locked composer", { disabled: true }],
  [
    "a file",
    {},
    () =>
      setComposerAttachments(sessionId(), [
        {
          id: "f",
          name: "list.txt",
          kind: "file",
          mimeType: "text/plain",
          size: 4,
          path: "/work/list.txt",
        },
      ]),
  ],
  [
    "an MCP tag",
    {},
    () =>
      setComposerMcpTags(sessionId(), [
        newMcpTag(
          {
            provider: "claude",
            name: "docs",
            scope: "project",
            configPath: "/work/shop/.mcp.json",
            transport: "stdio",
          } as Parameters<typeof newMcpTag>[0],
          [],
        ),
      ]),
  ],
  [
    "dictation that may still add words",
    {},
    () => {
      seen.voice = [{ sessionId: sessionId() }];
    },
  ],
  ["a nested composer", { parentSessionId: "parent" }],
])("leaves a returned text in the unsent list with %s", async (_name, props, prepare) => {
  prepare?.();
  const field = await render(props);
  const before = field.value;
  expect(returnToComposer(sessionId(), "Check the totals")).toBe(false);
  expect(field.value).toBe(before);
});

it.each(["Review a plan before building", "Save this message without starting the agent"])(
  "leaves a returned text in the unsent list while a mode is selected: %s",
  async (description) => {
    const field = await render({ canSaveDraft: true, onSaveDraft: () => true });
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[data-composer-mode-trigger]")!.click(),
    );
    const choice = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes(description),
    );
    await act(async () => choice!.click());
    expect(returnToComposer(sessionId(), "Check the totals")).toBe(false);
    expect(field.value).toBe("");
  },
);

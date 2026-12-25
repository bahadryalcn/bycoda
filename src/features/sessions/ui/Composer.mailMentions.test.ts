// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveExperimentalFeature } from "../../settings/public/experimentalFeatures";
import { clearMailMentionTitles } from "../model/mailMentions";

const mocks = vi.hoisted(() => ({
  mailOptions: vi.fn(),
  lockView: {
    storageAvailable: true,
    lock: { lockedGroupIds: new Set<string>() },
  },
  lockListeners: new Set<() => void>(),
  connectedProviders: vi.fn(async () => ["github"]),
  listFiles: vi.fn(async () => [
    { name: "main.ts", path: "/work/shop/src/main.ts", relative: "src/main.ts" },
  ]),
}));

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: async () => [],
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/fs")>()),
  listProjectFiles: () => mocks.listFiles(),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));
vi.mock("../../group-lock/public/projectLock", () => ({
  getGroupLockView: () => mocks.lockView,
  isProjectLocked: () => false,
  subscribeGroupLock: (listener: () => void) => {
    mocks.lockListeners.add(listener);
    return () => mocks.lockListeners.delete(listener);
  },
}));
vi.mock("../../messaging/public/mailMentions", () => ({
  mailMentionOptions: (...args: unknown[]) => mocks.mailOptions(...args),
}));
vi.mock("../../inbox/public/workItemMentions", async (original) => ({
  ...(await original<typeof import("../../inbox/public/workItemMentions")>()),
  connectedWorkItemProviders: () => mocks.connectedProviders(),
  peekWorkItemMentionCandidates: () => [],
  searchWorkItemMentionCandidates: async () => ({ items: [] }),
}));

import { Composer } from "./Composer";

const REF_A = "550e8400-e29b-41d4-a716-446655440000_1734000000000_0123456789abcdef0123456789abcdef";
const REF_B = "11111111-2222-3333-4444-555555555555_42_fedcba9876543210fedcba9876543210";

let container: HTMLDivElement;
let root: Root;
let chat = 0;

function setLocked(locked: boolean) {
  mocks.lockView = {
    storageAvailable: true,
    lock: { lockedGroupIds: locked ? new Set(["private"]) : new Set() },
  };
  for (const listener of mocks.lockListeners) listener();
}

beforeEach(() => {
  localStorage.clear();
  clearMailMentionTitles();
  setLocked(false);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.mailOptions.mockReset();
  mocks.mailOptions.mockResolvedValue([
    { token: `@mail:${REF_A}`, title: "Q4 Invoice", subtitle: "billing@acme.com · me@acme.com" },
    { token: `@mail:${REF_B}`, title: "Release Notes", subtitle: "ops@acme.com · me@acme.com" },
  ]);
  chat += 1;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearMailMentionTitles();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function render(props: Partial<ComponentProps<typeof Composer>> = {}) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        focused: false,
        harness: "claude",
        model: "m",
        runtimeMode: "supervised",
        cwd: "/work/shop",
        executionCwd: "/work/shop",
        sessionId: `mail-mentions-${chat}`,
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
    await Promise.resolve();
  });
}

async function press(field: HTMLTextAreaElement, key: string) {
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

it("shows Mail alongside GitHub, loads only after @mail: scope, and inserts a readable Mail chip by keyboard", async () => {
  saveExperimentalFeature("messaging-email", true);
  const field = await render();

  // Bare @ shows GitHub and Mail shortcuts without fetching mailbox headers.
  await type(field, "@");
  const initialOptions = [...document.querySelectorAll('[role="option"]')].map(
    (row) => row.textContent,
  );
  expect(initialOptions).toContain("GitHub@github:");
  expect(initialOptions).toContain("Mail@mail:");
  expect(mocks.mailOptions).not.toHaveBeenCalled();

  // Typing @ma narrows to Mail shortcut (still no mailbox read), Enter enters @mail: scope.
  await type(field, "@ma");
  expect(mocks.mailOptions).not.toHaveBeenCalled();
  expect([...document.querySelectorAll('[role="option"]')][0]?.textContent).toBe("Mail@mail:");

  await press(field, "Enter");
  expect(field.value).toBe("@mail:");
  expect(mocks.mailOptions).toHaveBeenCalledTimes(1);
  expect(mocks.mailOptions.mock.calls[0]?.[0]).toBe("");

  // ArrowDown + Enter selects the second email and renders a compact readable Mail chip.
  await press(field, "ArrowDown");
  await press(field, "Enter");
  expect(field.value).toBe(`@mail:${REF_B} `);
  const chip = container.querySelector('[data-scoped-mention="mail"] [data-draft-token-label]');
  expect(chip?.textContent).toBe("Mail · Release Notes");

  // Locking desktop drops the remembered subject back to plain Mail.
  await act(async () => {
    setLocked(true);
  });
  expect(
    container.querySelector('[data-scoped-mention="mail"] [data-draft-token-label]')?.textContent,
  ).toBe("Mail");
});

it("accepts @email: scope directly with search text after the colon", async () => {
  saveExperimentalFeature("messaging-email", true);
  vi.useFakeTimers();
  try {
    const field = await render();
    await type(field, "@email:invoice");
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
    });
    expect(mocks.mailOptions).toHaveBeenCalledTimes(1);
    expect(mocks.mailOptions.mock.calls[0]?.[0]).toBe("invoice");

    await press(field, "Enter");
    expect(field.value).toBe(`@mail:${REF_A} `);
  } finally {
    vi.useRealTimers();
  }
});

it("suppresses Mail shortcut and mailbox reads on remote hosts and when email is disabled", async () => {
  const disabledField = await render();
  await type(disabledField, "@ma");
  expect(
    [...document.querySelectorAll('[role="option"]')].some((row) =>
      row.textContent?.includes("@mail:"),
    ),
  ).toBe(false);
  expect(mocks.mailOptions).not.toHaveBeenCalled();

  saveExperimentalFeature("messaging-email", true);
  const remoteField = await render({ remoteSession: true, runsHere: false });
  await type(remoteField, "@mail:");
  expect(mocks.mailOptions).not.toHaveBeenCalled();
  expect(
    [...document.querySelectorAll('[role="option"]')].some((row) =>
      row.textContent?.includes("@mail:"),
    ),
  ).toBe(false);
});

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceRecoveryDialog } from "./WorkspaceRecoveryDialog";

const state = vi.hoisted(() => ({ chatPending: false }));
vi.mock("../../shell/SessionRecoveryPanel", () => ({
  SessionRecoveryPanel: ({
    renderContainer,
  }: {
    renderContainer: (content: ReactNode, pending: boolean) => ReactNode;
  }) => renderContainer("Recovered conversations", state.chatPending),
}));
vi.mock("./EditorDraftRecoverySection", () => ({
  EditorDraftRecoverySection: () => "Retained file drafts",
}));

type Props = ComponentProps<typeof WorkspaceRecoveryDialog>;
let root: Root;
let host: HTMLDivElement;
const onClose = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.chatPending = false;
  onClose.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = (
  pending: boolean,
  sessions = false,
  options: {
    records?: NonNullable<Props["editorDraftRecords"]>;
    hiddenRecords?: NonNullable<Props["editorDraftRecovery"]>["hiddenRecords"];
    error?: string | null;
    hiddenError?: string | null;
    refreshHidden?: () => Promise<void>;
  } = {},
) =>
  act(async () =>
    root.render(
      createElement(WorkspaceRecoveryDialog, {
        sessions: [],
        remoteSessions: [],
        recovery: sessions
          ? ({
              workspace: { sessions: [{ id: "s1" }] },
            } as unknown as NonNullable<Props["recovery"]>)
          : null,
        editorDraftRecords:
          options.records ??
          (sessions ? ([{}] as unknown as NonNullable<Props["editorDraftRecords"]>) : []),
        onClose,
        onOpen: async () => {},
        onRemove: async () => {},
        // Only the recovery-shell boundary is exercised; file storage/actions stay mocked.
        editorDraftRecovery: {
          available: true,
          pendingKeys: new Set(pending ? ["draft"] : []),
          hiddenRecords: options.hiddenRecords ?? [],
          error: options.error ?? null,
          hiddenError: options.hiddenError ?? null,
          refreshHidden: options.refreshHidden,
        } as unknown as NonNullable<Props["editorDraftRecovery"]>,
      }),
    ),
  );

it.each(["file", "conversation"])(
  "disables Close while %s recovery is pending and restores it afterwards",
  async (kind) => {
    state.chatPending = kind === "conversation";
    // Conversation recovery needs a workspace with sessions; file recovery stands alone.
    await render(kind === "file", kind === "conversation");
    const close = () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    expect(close().disabled).toBe(true);
    await act(async () => close().click());
    expect(onClose).not.toHaveBeenCalled();
    state.chatPending = false;
    await render(false, kind === "conversation");
    expect(close().disabled).toBe(false);
    await act(async () => close().click());
    expect(onClose).toHaveBeenCalledOnce();
  },
);

it("shows the sole recovery section without a one-tab landmark", async () => {
  await render(false);
  expect(document.querySelector('[role="tablist"]')).toBeNull();
  const section = document.getElementById("workspace-recovery-panel-files")!;
  expect(section.getAttribute("aria-labelledby")).toBeNull();
  // One section is not a tab set or a landmark: the dialog title names it.
  expect(section.getAttribute("role")).toBeNull();
  expect(section.getAttribute("aria-label")).toBeNull();
  expect(section.textContent).toContain("Retained file drafts");
});

it("preserves tab and panel naming when multiple recovery kinds are available", async () => {
  await render(false, true);
  const panel = document.querySelector('[role="tabpanel"]')!;
  const label = document.getElementById(panel.getAttribute("aria-labelledby")!);
  expect(label?.getAttribute("role")).toBe("tab");
  expect(label?.textContent).toBe("Sessions");
  expect(label?.getAttribute("aria-controls")).toBe(panel.id);
  expect(panel.hasAttribute("aria-label")).toBe(false);
});

it("keeps the File drafts tab reachable when recoverable sessions exist and all file drafts are hidden", async () => {
  const refreshHidden = vi.fn(async () => {});
  await render(false, true, {
    records: [],
    hiddenRecords: [{}] as unknown as NonNullable<Props["editorDraftRecovery"]>["hiddenRecords"],
    refreshHidden,
  });
  expect(refreshHidden).toHaveBeenCalledTimes(1);
  const tabs = [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
  expect(tabs).toEqual(["Sessions", "File drafts0"]);

  const fileTab = document.querySelector<HTMLButtonElement>(
    '[role="tab"][data-tab-value="files"]',
  )!;
  await act(async () => fileTab.click());
  expect(document.getElementById("workspace-recovery-panel-files")?.textContent).toContain(
    "Retained file drafts",
  );
});

it("omits the File drafts tab when recoverable sessions exist and neither visible nor hidden drafts are stored", async () => {
  const refreshHidden = vi.fn(async () => {});
  await render(false, true, {
    records: [],
    hiddenRecords: [],
    refreshHidden,
  });
  expect(refreshHidden).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="tablist"]')).toBeNull();
});

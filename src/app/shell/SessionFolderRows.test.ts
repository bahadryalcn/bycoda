// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FolderRow } from "./SessionFolderRows";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("keeps hoverReveal and yielding count synchronized with row actions so count and overflow never overlap", async () => {
  await act(async () =>
    root.render(
      createElement(FolderRow, {
        folder: { name: "Settled" },
        sessions: [],
        total: 36,
        expanded: false,
        busy: false,
        done: false,
        needsApproval: false,
        onToggle: vi.fn(),
        onOpenMenu: vi.fn(),
        menuOpen: false,
      }),
    ),
  );
  const host = container.querySelector<HTMLElement>("[data-action-host]")!;
  const header = container.querySelector<HTMLButtonElement>("[data-folder-row]")!;
  const count = container.querySelector<HTMLElement>("[data-action-yield]")!;
  const slot = container.querySelector<HTMLElement>('[data-action-slot="collapse"]')!;

  // hoverReveal keeps pointer focus from revealing the overflow button while the count is visible.
  expect(host.hasAttribute("data-hover-reveal")).toBe(true);
  expect(host.hasAttribute("data-action-open")).toBe(false);
  expect(header.className).toContain("flex-1");
  expect(header.className).not.toContain("w-full");
  expect(count.textContent).toBe("36");
  expect(count.className).toContain("pointer-fine:min-w-5");
  expect(slot.querySelector('button[aria-haspopup="menu"]')).not.toBeNull();

  await act(async () =>
    root.render(
      createElement(FolderRow, {
        folder: { name: "Work" },
        sessions: [],
        total: 120,
        expanded: true,
        busy: false,
        done: false,
        needsApproval: false,
        onToggle: vi.fn(),
        onNewSession: vi.fn(),
        onOpenMenu: vi.fn(),
        menuOpen: true,
      }),
    ),
  );
  expect(host.hasAttribute("data-action-open")).toBe(true);
  expect(count.className).toContain("pointer-fine:min-w-10");
});

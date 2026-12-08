// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WorkspaceControls, WORKSPACE_REFRESH_EVENT } from "./WorkspaceControls";
import { setTitleBarOverflowMenu } from "./TitleBarActionsSlot";
import { loadSoundsEnabled, saveSoundsEnabled } from "../../features/settings/model/sounds";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFullscreen: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("opens each destination and refreshes without reloading the app", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const reload = vi.fn();
  window.addEventListener(WORKSPACE_REFRESH_EVENT, reload);
  try {
    await act(async () => root.render(createElement(WorkspaceControls, {})));
    document.body.append(host);
    expect(
      [...host.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Refresh current view", "Sounds", "Full screen", "More"]);
    // The wide-footer form: the container query only decides which form is visible.
    const inline = host.querySelector<HTMLButtonElement>('[data-workspace-control="refresh"]')!;
    expect(inline.closest(".hidden")?.className).toContain("@min-[40rem]/footer:flex");
    await act(async () => inline.click());
    expect(reload).toHaveBeenCalledOnce();
    reload.mockClear();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-workspace-control="more"]')!.click(),
    );
    const refreshButton = () =>
      document.querySelector<HTMLButtonElement>(
        '[role^="menuitem"][aria-label="Refresh current view"]',
      )!;
    await act(async () => refreshButton().click());
    expect(reload).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("Manage hidden groups");
    expect(document.body.textContent).not.toContain("Provider usage");
    expect(document.body.textContent).not.toContain("Pull requests");
    await act(async () =>
      root.render(
        createElement(WorkspaceControls, {
          canRefresh: false,
        }),
      ),
    );
    // Picking an item closed the menu; open it again to see the disabled state.
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-workspace-control="more"]')!.click(),
    );
    expect(refreshButton().disabled).toBe(true);
    const inlineRefresh = host.querySelector<HTMLButtonElement>(
      '[data-workspace-control="refresh"]',
    )!;
    expect(inlineRefresh.getAttribute("aria-disabled")).toBe("true");
    await act(async () => inlineRefresh.click());
    expect(reload).toHaveBeenCalledOnce();
    await act(async () => refreshButton().click());
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener(WORKSPACE_REFRESH_EVENT, reload);
    host.remove();
  }
});

it("offers every control in the narrow-footer menu", async () => {
  localStorage.clear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const reload = vi.fn();
  window.addEventListener(WORKSPACE_REFRESH_EVENT, reload);
  const openMenu = async () => {
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-workspace-control="more"]')!.click(),
    );
    return (label: string) =>
      document.body.querySelector<HTMLButtonElement>(`[role^="menuitem"][aria-label="${label}"]`)!;
  };
  try {
    await act(async () => root.render(createElement(WorkspaceControls, {})));
    const row = await openMenu();
    expect(row("Full screen")).not.toBeNull();
    expect(row("Sounds").getAttribute("aria-checked")).toBe("true");
    await act(async () => row("Sounds").click());
    expect(loadSoundsEnabled()).toBe(false);
    expect(row("Sounds").getAttribute("aria-checked")).toBe("false");
    await act(async () => row("Refresh current view").click());
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener(WORKSPACE_REFRESH_EVENT, reload);
    host.remove();
    localStorage.clear();
  }
});

it("persists the sound toggle, follows Settings changes and retains state on failed saves", async () => {
  localStorage.clear();
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    document.body.append(host);
    await act(async () => root.render(createElement(WorkspaceControls, {})));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-workspace-control="more"]')!.click(),
    );
    const button = document.querySelector<HTMLButtonElement>(
      '[role="menuitemcheckbox"][aria-label="Sounds"]',
    )!;
    expect(button.getAttribute("aria-checked")).toBe("true");
    await act(async () => button.click());
    expect(loadSoundsEnabled()).toBe(false);
    expect(button.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      saveSoundsEnabled(true);
    });
    expect(button.getAttribute("aria-checked")).toBe("true");
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    await act(async () => button.click());
    expect(loadSoundsEnabled()).toBe(true);
    expect(button.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("Could not save changes");
    write.mockRestore();
    const retry = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "Retry",
    )!;
    await act(async () => retry.click());
    expect(loadSoundsEnabled()).toBe(false);
    expect(button.getAttribute("aria-checked")).toBe("false");
  } finally {
    vi.restoreAllMocks();
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

it("merges the active session's overflow actions into the single title-bar More menu", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onPick = vi.fn();
  try {
    setTitleBarOverflowMenu("session-1", () => ({
      items: [
        { kind: "item", id: "item:find", label: "Find in conversation" },
        { kind: "sep" },
        { kind: "item", id: "menu:open", label: "Open project in" },
      ],
      onPick,
    }));
    await act(async () =>
      root.render(
        createElement(WorkspaceControls, { mergeTitleBarOverflow: true, menuSide: "bottom" }),
      ),
    );
    const more = host.querySelector<HTMLButtonElement>('[data-workspace-control="more"]')!;
    await act(async () => more.click());
    const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].map(
      (item) => item.getAttribute("aria-label"),
    );
    expect(menuItems).toEqual([
      "Find in conversation",
      "Open project in",
      "Refresh current view",
      "Sounds",
      "Full screen",
    ]);
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Open project in"]')!
        .click(),
    );
    expect(onPick).toHaveBeenCalledWith("menu:open", more);
    setTitleBarOverflowMenu("session-1", null);
    await act(async () => more.click());
    expect(
      document.querySelector('[role="menuitem"][aria-label="Find in conversation"]'),
    ).toBeNull();
  } finally {
    setTitleBarOverflowMenu("session-1", null);
    await act(async () => root.unmount());
    host.remove();
  }
});

// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../i18n";
import { ContextMenu } from "./ContextMenu";

it("keeps point/anchor context actions, disabled gate and submenu keyboard ownership through the shared adapter", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const host = document.createElement("div"),
    anchor = document.createElement("button");
  document.body.append(anchor, host);
  const root = createRoot(host),
    pick = vi.fn(),
    close = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ContextMenu, {
          anchor,
          ariaLabel: "File commands",
          onPick: pick,
          onClose: close,
          items: [
            { kind: "item", id: "disabled", label: "Disabled", disabled: true },
            {
              kind: "item",
              id: "group",
              label: "More",
              submenu: [{ kind: "item", id: "inspect", label: "Inspect" }],
            },
          ],
        }),
      ),
    );
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="File commands"]')!;
    // The keyboard highlight starts on the first enabled row and never lands on a disabled one.
    const disabled = document.querySelector<HTMLButtonElement>('button[data-menu-index="0"]')!;
    const more = document.querySelector<HTMLButtonElement>('button[data-menu-index="1"]')!;
    expect(disabled.disabled).toBe(true);
    expect(disabled.getAttribute("data-highlighted")).toBeNull();
    expect(more.getAttribute("data-highlighted")).toBe("true");
    expect(menu.getAttribute("aria-activedescendant")).toBe(more.id);
    await act(async () => disabled.click());
    expect(pick).not.toHaveBeenCalled();
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"])
      await act(async () =>
        menu.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
      );
    expect(more.getAttribute("data-highlighted")).toBe("true");
    expect(disabled.getAttribute("data-highlighted")).toBeNull();
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2);
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(pick).toHaveBeenCalledExactlyOnceWith("inspect");
    const submenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="More"]')!;
    await act(async () =>
      submenu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(menu);
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    await act(async () =>
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(close).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(
        createElement(ContextMenu, {
          x: 40,
          y: 60,
          ariaLabel: "Point commands",
          onPick: pick,
          onClose: close,
          items: [{ kind: "item", id: "open", label: "Open" }],
        }),
      ),
    );
    expect(document.querySelector('[role="menu"][aria-label="Point commands"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    anchor.remove();
    vi.unstubAllGlobals();
  }
});

it("searches a long submenu while preserving text editing, keyboard picks and Escape recovery", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const pick = vi.fn();
  const close = vi.fn();
  const key = async (target: HTMLElement, value: string) => {
    const event = new KeyboardEvent("keydown", {
      key: value,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };
  const type = async (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () =>
      root.render(
        createElement(ContextMenu, {
          x: 40,
          y: 60,
          ariaLabel: "Session commands",
          onPick: pick,
          onClose: close,
          items: [
            {
              kind: "item",
              id: "add",
              label: "Add to",
              submenuSearch: { placeholder: "Search folders", emptyLabel: "No folders found" },
              submenu: Array.from({ length: 50 }, (_, index) => ({
                kind: "item" as const,
                id: `folder-${index}`,
                label: `Project group ${index}`,
                checked: index === 49,
              })),
            },
          ],
        }),
      ),
    );
    const menu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Session commands"]',
    )!;
    expect(menu.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
    await key(menu, "ArrowRight");
    const submenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Add to"]')!;
    const input = submenu.querySelector<HTMLInputElement>('input[aria-label="Search folders"]')!;
    expect(submenu.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(50);
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const listId = input.getAttribute("aria-controls");
    expect(listId).toBeTruthy();
    const listEl = document.getElementById(listId!);
    expect(listEl).not.toBeNull();
    expect(listEl?.contains(submenu.querySelector('[role="menuitemcheckbox"]'))).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      submenu.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.id,
    );

    for (const value of [" ", "ArrowLeft", "ArrowRight", "Home", "End"]) {
      expect((await key(input, value)).defaultPrevented).toBe(false);
      expect(submenu.isConnected).toBe(true);
    }
    await type(input, "project group 49");
    const result = submenu.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    expect(submenu.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(1);
    expect(result.textContent).toBe("Project group 49");
    expect(result.getAttribute("aria-checked")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    await key(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(result.id);
    await key(input, "Enter");
    expect(pick).toHaveBeenCalledExactlyOnceWith("folder-49");

    await type(input, "unknown folder");
    expect(submenu.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(0);
    expect(submenu.querySelector('[role="status"]')?.textContent).toBe("No folders found");
    await key(input, "ArrowDown");
    await key(input, "Enter");
    expect(pick).toHaveBeenCalledTimes(1);
    await key(input, "Escape");
    expect(submenu.isConnected).toBe(false);
    expect(document.activeElement).toBe(menu);
    expect(close).not.toHaveBeenCalled();
    await key(menu, "ArrowRight");
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Search folders"]')?.value,
    ).toBe("");
    expect(document.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(50);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("uses a translated generic accessible name by default", async () => {
  const previousLanguage = getLanguagePreference();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => setLanguagePreference("tr"));
    await act(async () =>
      root.render(
        createElement(ContextMenu, {
          x: 20,
          y: 20,
          items: [{ kind: "item", id: "open", label: "Open" }],
          onPick: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(document.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe("Eylemler");
  } finally {
    await act(async () => root.unmount());
    await act(async () => setLanguagePreference(previousLanguage));
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("allows keyboard and hover inspection of explained disabled items across main and submenus without activating them", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const pick = vi.fn();
  const close = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ContextMenu, {
          x: 20,
          y: 20,
          ariaLabel: "Explained commands",
          onPick: pick,
          onClose: close,
          items: [
            { kind: "item", id: "skip", label: "Skip", disabled: true, title: "Title only" },
            {
              kind: "item",
              id: "blocked",
              label: "Blocked",
              disabled: true,
              disabledReason: "File is read-only.",
              submenu: [{ kind: "item", id: "never", label: "Never" }],
            },
            {
              kind: "item",
              id: "more",
              label: "More",
              submenu: [
                { kind: "item", id: "ok", label: "Allowed" },
                {
                  kind: "item",
                  id: "sub-blocked",
                  label: "Sub blocked",
                  disabled: true,
                  disabledReason: "Unavailable on remote.",
                },
              ],
            },
          ],
        }),
      ),
    );
    const menu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Explained commands"]',
    )!;
    const skip = document.querySelector<HTMLButtonElement>('button[data-menu-index="0"]')!;
    const blocked = document.querySelector<HTMLButtonElement>('button[data-menu-index="1"]')!;
    const more = document.querySelector<HTMLButtonElement>('button[data-menu-index="2"]')!;
    // Title alone does not turn an unexplained disabled row into an inspectable one.
    expect(skip.disabled).toBe(true);
    expect(blocked.disabled).toBe(false);
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    expect(blocked.getAttribute("aria-description")).toBe("File is read-only.");
    // Starts on the first enabled item ("More").
    expect(more.getAttribute("data-highlighted")).toBe("true");

    // ArrowUp moves to explained "Blocked" and shows its reason, without opening its submenu or picking.
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
    );
    expect(blocked.getAttribute("data-highlighted")).toBe("true");
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("File is read-only.");
    for (const key of ["Enter", " ", "ArrowRight"]) {
      await act(async () =>
        menu.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
      );
    }
    await act(async () => blocked.click());
    expect(pick).not.toHaveBeenCalled();
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);

    // ArrowDown returns to "More" (skipping "Skip"), opens submenu, and inspects explained submenu item.
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    expect(more.getAttribute("data-highlighted")).toBe("true");
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2);
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    const subBlocked = document.querySelector<HTMLButtonElement>(
      '[aria-label="More"] button[data-menu-index="1"]',
    )!;
    expect(subBlocked.getAttribute("data-highlighted")).toBe("true");
    expect(subBlocked.getAttribute("aria-disabled")).toBe("true");
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Unavailable on remote.");
    await act(async () =>
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () => subBlocked.click());
    expect(pick).not.toHaveBeenCalled();

    // Hover on the top-level explained disabled row also reveals its reason without activating.
    await act(async () => {
      blocked.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("File is read-only.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

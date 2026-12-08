// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { ImageLightbox } from "./ImageLightbox";
import { Popover } from "./Popover";
import { NativePopupHost } from "./NativePopupHost";
import { SearchableSelect } from "./SearchableSelect";
import { useDragResize } from "../hooks/useDragResize";
import { Sash } from "./Sash";
import { focusToastCard, shouldHandleGlobalEscape } from "./overlay";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

it("keeps existing inert boundaries stable while streaming and isolates new siblings", async () => {
  const background = document.createElement("div");
  let value = false;
  const writes = vi.fn((next: boolean) => {
    value = next;
  });
  Object.defineProperty(background, "inert", {
    configurable: true,
    get: () => value,
    set: writes,
  });
  document.body.append(background);
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Stable boundary",
        onClose: vi.fn(),
        children: "Contents",
      }),
    ),
  );
  expect(background.inert).toBe(true);
  writes.mockClear();
  await act(async () => {
    background.append(document.createElement("span"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(writes).not.toHaveBeenCalled();
  const sibling = document.createElement("button");
  await act(async () => {
    document.body.append(sibling);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(sibling.inert).toBe(true);
  expect(writes).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(background.inert).toBe(false);
  expect(sibling.inert).toBe(false);
});

it("keeps image preview focus inside, closes with Escape and restores its trigger", async () => {
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(ImageLightbox, {
        src: "data:image/png;base64,",
        alt: "Preview",
        onClose: close,
      }),
    ),
  );
  const button = document.querySelector<HTMLButtonElement>('[aria-label="Close image preview"]')!;
  const viewport = document.querySelector<HTMLElement>(
    '[role="group"][aria-label="Image preview: Preview"]',
  )!;
  expect(trigger.inert).toBe(true);
  expect(document.activeElement).toBe(viewport);
  await key(viewport, "Tab");
  expect(viewport.closest('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
  await key(document.activeElement!, "Tab", true);
  expect(document.activeElement).toBe(viewport);
  await key(viewport, "Escape");
  expect(close).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  expect(trigger.inert).toBe(false);
  expect(document.activeElement).toBe(trigger);
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const key = async (target: Element, value: string, shiftKey = false) => {
  const event = new KeyboardEvent("keydown", {
    key: value,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};

it.each([false, true])(
  "focuses the primary modal action and keeps keyboard navigation (native=%s)",
  async (native) => {
    const trigger = document.createElement("button");
    const host = document.createElement("div");
    document.body.append(trigger, host);
    trigger.focus();
    const close = vi.fn();
    await act(async () =>
      root.render(
        createElement(
          NativePopupHost.Provider,
          { value: native ? host : null },
          createElement(Modal, {
            title: "Rewind and edit message?",
            onClose: close,
            children: [
              createElement(Button, { key: "cancel", id: "cancel" }, "Cancel"),
              createElement(
                Button,
                { key: "edit", id: "edit", variant: "primary" },
                "Rewind and edit",
              ),
            ],
          }),
        ),
      ),
    );
    const edit = document.getElementById("edit")!;
    expect(document.activeElement).toBe(edit);
    await key(edit, "Tab", true);
    expect(document.activeElement?.id).toBe("cancel");
    await key(document.activeElement!, "Tab");
    expect(document.activeElement).toBe(edit);
    await key(edit, "Tab");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
    trigger.focus();
    expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
    await key(edit, "Escape");
    expect(close).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(trigger);
  },
);

it("preserves explicit field autofocus ahead of the primary modal action", async () => {
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Edit name",
        onClose: vi.fn(),
        children: [
          createElement("input", { key: "name", id: "name", autoFocus: true }),
          createElement(Button, { key: "save", variant: "primary" }, "Save"),
        ],
      }),
    ),
  );
  expect(document.activeElement?.id).toBe("name");
});

it.each(["disabled", "loading", "hidden", "aria-disabled"])(
  "skips a %s primary action when choosing initial focus",
  async (state) => {
    await act(async () =>
      root.render(
        createElement(Modal, {
          title: "Save changes",
          onClose: vi.fn(),
          children: [
            createElement(
              Button,
              { key: "blocked", variant: "primary", [state]: true },
              "Unavailable",
            ),
            createElement(Button, { key: "save", id: "save", variant: "primary" }, "Save"),
          ],
        }),
      ),
    );
    expect(document.activeElement?.id).toBe("save");
  },
);

it("traps Tab, blocks the background, and restores the trigger", async () => {
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Example",
        onClose: vi.fn(),
        children: createElement("button", { id: "last" }, "Last"),
      }),
    ),
  );
  const dialog = document.querySelector('[aria-modal="true"]')!;
  const last = document.getElementById("last")!;
  expect(trigger.inert).toBe(true);
  last.focus();
  await key(last, "Tab");
  expect(document.activeElement).toBe(dialog.querySelector('[aria-label="Close"]'));
  await key(document.activeElement!, "Tab", true);
  expect(document.activeElement).toBe(last);
  trigger.focus();
  expect(dialog.contains(document.activeElement)).toBe(true);
  await act(async () => root.render(null));
  expect(document.activeElement).toBe(trigger);
  expect(trigger.inert).toBe(false);
});

it("dismisses only presses on the owning modal surface", async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Example",
        onClose: close,
        children: createElement("button", { id: "inside" }, "Inside"),
      }),
    ),
  );
  const surface = document.querySelector(".modal-backdrop")!.parentElement!;
  expect(surface.inert).not.toBe(true);
  await act(async () => {
    document
      .getElementById("inside")!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  expect(close).not.toHaveBeenCalled();
  const outside = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  await act(async () => {
    surface.dispatchEvent(outside);
  });
  expect(close).toHaveBeenCalledOnce();
  expect(outside.defaultPrevented).toBe(true);
});

it.each([false, true])("dismisses only the top nested popover (native=%s)", async (native) => {
  const closed: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  function Example() {
    const [inner, setInner] = useState(true);
    const [outer, setOuter] = useState(true);
    return createElement(Modal, {
      title: "Example",
      minimalHeader: true,
      onClose: () => closed.push("modal"),
      children: outer
        ? createElement(Popover, {
            anchor: host,
            onDismiss: () => {
              closed.push("outer");
              setOuter(false);
            },
            children: inner
              ? createElement(Popover, {
                  anchor: host,
                  onDismiss: () => {
                    closed.push("inner");
                    setInner(false);
                  },
                  children: createElement("button", { id: "nested" }, "Nested"),
                })
              : "Outer",
          })
        : "Body",
    });
  }
  await act(async () =>
    root.render(
      createElement(
        NativePopupHost.Provider,
        { value: native ? host : null },
        createElement(Example),
      ),
    ),
  );
  document.getElementById("nested")!.focus();
  expect(document.activeElement?.id).toBe("nested");
  await key(document.activeElement!, "Escape");
  expect(closed).toEqual(["inner"]);
  await key(document.activeElement!, "Escape");
  expect(closed).toEqual(["inner", "outer"]);
  await key(document.activeElement!, "Escape");
  expect(closed).toEqual(["inner", "outer", "modal"]);
});

it("restores the trigger when a modal unmounts with a child overlay open", async () => {
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Example",
        onClose: vi.fn(),
        children: createElement(Popover, {
          anchor: trigger,
          onDismiss: vi.fn(),
          children: createElement("button", { id: "child" }, "Child"),
        }),
      }),
    ),
  );
  document.getElementById("child")!.focus();
  await act(async () => root.render(null));
  expect(document.activeElement).toBe(trigger);
  expect(trigger.inert).toBe(false);
});

it.each([false, true])(
  "keeps parent popovers open while interacting with a portalled child (native=%s)",
  async (native) => {
    const outer = vi.fn();
    const inner = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () =>
      root.render(
        createElement(
          NativePopupHost.Provider,
          { value: native ? host : null },
          createElement(Popover, {
            anchor: host,
            onDismiss: outer,
            children: createElement(Popover, {
              anchor: host,
              onDismiss: inner,
              children: createElement("input", { id: "nested-input" }),
            }),
          }),
        ),
      ),
    );
    await act(async () => {
      document
        .getElementById("nested-input")!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(outer).not.toHaveBeenCalled();
    expect(inner).not.toHaveBeenCalled();
  },
);

it("keeps Home/End available to the search caret", async () => {
  await act(async () =>
    root.render(
      createElement(SearchableSelect, {
        label: "Choice",
        value: "a",
        options: [{ value: "a", label: "Alpha" }],
        onChange: vi.fn(),
      }),
    ),
  );
  await act(async () => container.querySelector("button")!.click());
  const input = document.querySelector("input")!;
  expect((await key(input, "Home")).defaultPrevented).toBe(false);
  expect((await key(input, "End")).defaultPrevented).toBe(false);
});

it("leaves IME confirmation and cancellation to the active composition", async () => {
  const onClose = vi.fn();
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Choose",
        onClose,
        children: createElement(SearchableSelect, {
          label: "Choice",
          value: "a",
          options: [{ value: "a", label: "Alpha" }],
          onChange,
        }),
      }),
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Choice: Alpha"]')!.click(),
  );
  const input = document.querySelector("input")!;
  for (const key of ["Enter", "Escape", "ArrowDown"]) {
    const event = new KeyboardEvent("keydown", {
      key,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      input.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
  }
  expect(onChange).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();
});

it("clamps resized viewports below min and allows keyboard reset", async () => {
  let maximum = 500;
  function Example() {
    const resize = useDragResize({
      min: 200,
      max: () => maximum,
      initial: 400,
      defaultWidth: 240,
    });
    return createElement(
      "div",
      { ref: resize.setPaneRef },
      createElement(Sash, { ...resize.sashProps, label: "Resize" }),
    );
  }
  await act(async () => root.render(createElement(Example)));
  const separator = container.querySelector('[role="separator"]')!;
  await key(separator, "ArrowLeft");
  expect(separator.getAttribute("aria-valuenow")).toBe("390");
  await key(separator, "Enter");
  expect(separator.getAttribute("aria-valuenow")).toBe("240");
  maximum = 150;
  await act(async () => window.dispatchEvent(new Event("resize")));
  expect(separator.getAttribute("aria-valuenow")).toBe("150");
  expect(separator.getAttribute("aria-valuemin")).toBe("150");
});

it.each(["ltr", "rtl"] as const)(
  "resizes with physical keys and pointer deltas in %s",
  async (direction) => {
    let sash: ReturnType<typeof useDragResize>["sashProps"] | null = null;
    function Example() {
      const resize = useDragResize({ min: 200, max: () => 600, initial: 400, defaultWidth: 400 });
      sash = resize.sashProps;
      return createElement(
        "div",
        { ref: resize.setPaneRef, style: { direction } },
        createElement(Sash, { ...resize.sashProps, label: "Resize" }),
      );
    }
    await act(async () => root.render(createElement(Example)));
    const pane = container.firstElementChild as HTMLElement;
    await key(pane.querySelector('[role="separator"]')!, "ArrowRight");
    expect(pane.style.width).toBe(direction === "rtl" ? "390px" : "410px");
    await act(async () => {
      sash!.onResizeStart();
      sash!.onResize(20);
      sash!.onResizeEnd(20, { cancelled: false, moved: true, keyboard: false });
    });
    expect(pane.style.width).toBe(direction === "rtl" ? "370px" : "430px");
  },
);

it("keeps the live Sash drag width when the container resizes mid-drag", async () => {
  let sash: ReturnType<typeof useDragResize>["sashProps"] | null = null;
  function Example() {
    const resize = useDragResize({ min: 200, max: () => 600, initial: 400, defaultWidth: 240 });
    sash = resize.sashProps;
    return createElement("div", { ref: resize.setPaneRef });
  }
  await act(async () => root.render(createElement(Example)));
  const pane = container.firstElementChild as HTMLElement;
  await act(async () => {
    sash!.onResizeStart();
    sash!.onResize(60);
  });
  expect(pane.style.width).toBe("460px");
  // The pane's parent resizes with each frame; that must not snap back to 400.
  await act(async () => window.dispatchEvent(new Event("resize")));
  expect(pane.style.width).toBe("460px");
  await act(async () => sash!.onResizeEnd(60, { cancelled: false, moved: true, keyboard: false }));
  expect(pane.style.width).toBe("460px");
});

it("collapses instead of committing when a pointer drag ends below collapseBelow", async () => {
  const onCollapse = vi.fn();
  const onCommit = vi.fn();
  let sash: ReturnType<typeof useDragResize>["sashProps"] | null = null;
  function Example() {
    const resize = useDragResize({
      min: 140,
      max: () => 360,
      initial: 176,
      defaultWidth: 176,
      collapseBelow: 100,
      onCollapse,
      onCommit,
    });
    sash = resize.sashProps;
    return createElement("div", { ref: resize.setPaneRef });
  }
  await act(async () => root.render(createElement(Example)));
  const pane = container.firstElementChild as HTMLElement;
  const end = (delta: number, keyboard: boolean) =>
    act(async () => {
      sash!.onResizeStart();
      sash!.onResize(delta);
      sash!.onResizeEnd(delta, { cancelled: false, moved: true, keyboard });
    });
  // Between the collapse threshold and the min: clamps and commits.
  await end(-60, false);
  expect(pane.style.width).toBe("140px");
  expect(onCollapse).not.toHaveBeenCalled();
  expect(onCommit).toHaveBeenLastCalledWith(140);
  // Keyboard resizing past the threshold only clamps.
  await end(-100, true);
  expect(onCollapse).not.toHaveBeenCalled();
  expect(pane.style.width).toBe("140px");
  onCommit.mockClear();
  // A pointer drag past the threshold collapses and keeps the previous width.
  await end(-60, false);
  expect(onCollapse).toHaveBeenCalledTimes(1);
  expect(onCommit).not.toHaveBeenCalled();
  expect(pane.style.width).toBe("140px");
});

it("changes resize axis without retaining the previous dimension", async () => {
  function Example({ vertical }: { vertical: boolean }) {
    const resize = useDragResize({
      axis: vertical ? "vertical" : "horizontal",
      direction: "left",
      min: 160,
      max: () => 600,
      initial: 420,
      defaultWidth: vertical ? 300 : 420,
    });
    return createElement(
      "div",
      { ref: resize.setPaneRef },
      createElement(Sash, { ...resize.sashProps, label: "Resize" }),
    );
  }
  await act(async () => root.render(createElement(Example, { vertical: false })));
  expect((container.firstElementChild as HTMLElement).style.width).toBe("420px");
  await act(async () => root.render(createElement(Example, { vertical: true })));
  const pane = container.firstElementChild as HTMLElement;
  const separator = container.querySelector('[role="separator"]')!;
  expect(pane.style.width).toBe("");
  expect(pane.style.height).toBe("300px");
  await key(separator, "ArrowUp");
  expect(pane.style.height).toBe("310px");
  await key(separator, "ArrowDown");
  expect(pane.style.height).toBe("300px");
});

it("leaves the toast region interactive while a modal is open", async () => {
  const toasts = document.createElement("div");
  toasts.dataset.toastRegion = "bottom-end";
  const undo = document.createElement("button");
  toasts.append(undo);
  document.body.append(toasts);
  await act(async () =>
    root.render(createElement(Modal, { title: "Toast above", onClose: vi.fn(), children: "Body" })),
  );
  expect(toasts.inert).toBe(false);
  undo.focus();
  expect(document.activeElement).toBe(undo);
  await act(async () => root.render(null));
  toasts.remove();
});

function toastCards(count: number) {
  const region = document.createElement("div");
  region.dataset.toastRegion = "top-center";
  const buttons: HTMLButtonElement[] = [];
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement("article");
    card.className = "request-card";
    const first = document.createElement("button");
    const second = document.createElement("button");
    card.append(first, second);
    region.append(card);
    buttons.push(first, second);
  }
  document.body.append(region);
  return { region, buttons };
}

it("reaches a toast card from inside a modal and returns without closing the dialog", async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Dialog",
        onClose: close,
        children: createElement("input", { "aria-label": "Name" }),
      }),
    ),
  );
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
  input.focus();
  const { buttons } = toastCards(2);
  expect(focusToastCard(".request-card")).toBe(true);
  expect(document.activeElement).toBe(buttons[0]);
  // The toast stays interactive, the page behind the dialog stays isolated.
  expect(document.querySelector("[data-toast-region]")!.closest("[inert]")).toBeNull();
  // Tab walks the toast controls instead of being pulled back into the dialog.
  await key(buttons[0], "Tab");
  expect(document.activeElement).toBe(buttons[1]);
  await key(buttons[1], "Tab", true);
  expect(document.activeElement).toBe(buttons[0]);
  // Escape belongs to the toast: focus returns to the field and the dialog stays open.
  const escape = await key(buttons[0], "Escape");
  expect(escape.defaultPrevented).toBe(true);
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  // With no toast hold left, Escape closes the dialog as before.
  await key(input, "Escape");
  expect(close).toHaveBeenCalledOnce();
});

it("keeps focus inside the modal when Tab runs past either end of the toast controls", async () => {
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Dialog",
        onClose: vi.fn(),
        children: createElement("input", { "aria-label": "Name" }),
      }),
    ),
  );
  const { buttons } = toastCards(1);
  focusToastCard(".request-card");
  await key(buttons[0], "Tab");
  expect(document.activeElement).toBe(buttons[1]);
  await key(buttons[1], "Tab");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.contains(document.activeElement)).toBe(true);
  focusToastCard(".request-card");
  await key(buttons[0], "Tab", true);
  expect(dialog.contains(document.activeElement)).toBe(true);
});

it("moves to the next card on repeat and reports when no card is showing", async () => {
  expect(focusToastCard(".request-card")).toBe(false);
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  const { buttons } = toastCards(2);
  focusToastCard(".request-card");
  expect(document.activeElement).toBe(buttons[0]);
  focusToastCard(".request-card");
  expect(document.activeElement).toBe(buttons[2]);
  focusToastCard(".request-card");
  expect(document.activeElement).toBe(buttons[0]);
  // Without a dialog, Escape still hands focus back to where it was.
  await key(buttons[0], "Escape");
  expect(document.activeElement).toBe(trigger);
});

it("returns focus to its origin when the focused toast leaves, and lets go once focus moves on", async () => {
  const trigger = document.createElement("button");
  const elsewhere = document.createElement("button");
  document.body.append(trigger, elsewhere);
  trigger.focus();
  const { region, buttons } = toastCards(1);
  focusToastCard(".request-card");
  await act(async () => {
    region.querySelector("article")!.remove();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement).toBe(trigger);
  expect(buttons[0].isConnected).toBe(false);
  // Focus the user moved elsewhere on their own is never pulled back.
  const next = toastCards(1);
  focusToastCard(".request-card");
  elsewhere.focus();
  await act(async () => {
    next.region.remove();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement).toBe(elsewhere);
});

it("lets window-level Escape listeners act only on a plain, unclaimed Escape", async () => {
  const escape = (init: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key: "Escape", cancelable: true, ...init });
  expect(shouldHandleGlobalEscape(escape())).toBe(true);
  expect(shouldHandleGlobalEscape(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(false);
  // Escape that cancels an IME candidate window, in both browser flavours.
  expect(shouldHandleGlobalEscape(escape({ isComposing: true }))).toBe(false);
  expect(shouldHandleGlobalEscape(escape({ keyCode: 229 }))).toBe(false);
  // A control that already consumed Escape (a field clearing itself) keeps it.
  const consumed = escape();
  consumed.preventDefault();
  expect(shouldHandleGlobalEscape(consumed)).toBe(false);
  // An open overlay owns Escape until it closes.
  await act(async () =>
    root.render(createElement(Modal, { title: "Owns Escape", onClose: vi.fn(), children: "Body" })),
  );
  expect(shouldHandleGlobalEscape(escape())).toBe(false);
  await act(async () => root.render(null));
  expect(shouldHandleGlobalEscape(escape())).toBe(true);
});

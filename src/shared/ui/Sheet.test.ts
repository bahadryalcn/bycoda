// @vitest-environment happy-dom
import { Activity, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Sheet } from "./Sheet";
import { renderToStaticMarkup } from "react-dom/server";
import { Modal } from "./Modal";

it("leaves Escape in another pane alone and closes only the focused pane", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const first = vi.fn();
  const second = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          ...[first, second].map((onClose, index) =>
            createElement(
              "div",
              { key: index },
              createElement("button", { id: `outside-${index}` }, "Catalog"),
              createElement(Sheet, {
                modal: false,
                anchor: "container",
                title: `Pane ${index}`,
                initialFocus: false,
                dismissOnOutside: false,
                onClose,
                children: createElement("input", { id: `inside-${index}` }),
              }),
            ),
          ),
        ),
      ),
    );
    document.getElementById("inside-1")!.focus();
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("leaves Escape to a nested modal before closing its container sheet", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
  const closeModal = vi.fn();
  const draw = (nested: boolean) =>
    act(() =>
      root.render(
        createElement(Sheet, {
          modal: false,
          anchor: "container",
          title: "Details",
          initialFocus: false,
          onClose: close,
          children: createElement(
            "div",
            null,
            createElement("input", { id: "sheet-draft", defaultValue: "draft" }),
            nested
              ? createElement(Modal, {
                  title: "Edit",
                  onClose: closeModal,
                  children: createElement("input"),
                })
              : null,
          ),
        }),
      ),
    );
  try {
    draw(true);
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(closeModal).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    draw(false);
    document.getElementById("sheet-draft")!.focus();
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("releases Escape while Activity hides the sheet and preserves its draft", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
  const draw = (visible: boolean) =>
    act(() =>
      root.render(
        createElement(Activity, {
          mode: visible ? "visible" : "hidden",
          children: createElement(Sheet, {
            modal: false,
            anchor: "container",
            title: "Details",
            initialFocus: false,
            onClose: close,
            children: createElement("input", { id: "retained-draft", defaultValue: "draft" }),
          }),
        }),
      ),
    );
  try {
    draw(true);
    const field = document.getElementById("retained-draft") as HTMLInputElement;
    field.value = "unfinished";
    draw(false);
    act(() =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(close).not.toHaveBeenCalled();
    draw(true);
    expect(document.getElementById("retained-draft")).toBe(field);
    expect(field.value).toBe("unfinished");
    field.focus();
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      ),
    );
    expect(close).not.toHaveBeenCalled();
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("returns focus to the opener when a container sheet closes, even if the owner moved focus in", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = (open: boolean, mounted = true) =>
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement("textarea", { id: "composer" }),
          mounted
            ? createElement(Sheet, {
                modal: false,
                anchor: "container",
                side: "bottom",
                open,
                initialFocus: false,
                title: "Side question",
                onClose: () => undefined,
                children: createElement("textarea", { id: "side-question" }),
              })
            : null,
        ),
      ),
    );
  try {
    draw(false);
    const composer = document.getElementById("composer")!;
    composer.focus();
    draw(true);
    // The side-question owner moves focus into its own field after the sheet opens.
    document.getElementById("side-question")!.focus();
    expect(document.activeElement?.id).toBe("side-question");
    // Closing and unmounting in the same turn (the owner drops the sheet once it is closed).
    draw(false, false);
    await Promise.resolve();
    expect(document.activeElement).toBe(composer);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("does not pull focus back from a stacked overlay or a control the user moved to", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = (open: boolean, modal: boolean) =>
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement("button", { id: "opener" }, "Open"),
          createElement("input", { id: "elsewhere" }),
          createElement(Sheet, {
            modal: false,
            anchor: "container",
            open,
            initialFocus: false,
            title: "Details",
            onClose: () => undefined,
            children: createElement("input", { id: "inside" }),
          }),
          modal
            ? createElement(Modal, {
                title: "Confirm",
                onClose: () => undefined,
                children: createElement("input", { id: "modal-field" }),
              })
            : null,
        ),
      ),
    );
  try {
    draw(false, false);
    document.getElementById("opener")!.focus();
    draw(true, false);
    document.getElementById("inside")!.focus();
    draw(false, false);
    document.getElementById("elsewhere")!.focus();
    await Promise.resolve();
    expect(document.activeElement?.id).toBe("elsewhere");

    document.getElementById("opener")!.focus();
    draw(true, false);
    document.getElementById("inside")!.focus();
    // A confirmation opens as the sheet closes: it keeps focus.
    draw(false, true);
    document.getElementById("modal-field")!.focus();
    await Promise.resolve();
    expect(document.activeElement?.id).toBe("modal-field");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps a persistent non-modal workspace named as a region with its custom header", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
  try {
    act(() =>
      root.render(
        createElement(Sheet, {
          modal: false,
          role: "region",
          anchor: "container",
          title: "Server details",
          header: createElement("h2", null, "Production"),
          dismissOnOutside: false,
          onClose: close,
          children: createElement("input", { defaultValue: "draft" }),
        }),
      ),
    );
    const region = document.querySelector<HTMLElement>(
      '[role="region"][aria-label="Server details"]',
    )!;
    expect(region.textContent).toContain("Production");
    expect(region.hasAttribute("aria-modal")).toBe(false);
    region.querySelector("input")!.focus();
    act(() =>
      region
        .querySelector("input")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["container", "viewport"] as const)(
  "hides a closed %s sheet that stays mounted, and shows it again on reopen",
  (anchor) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = (open: boolean) =>
      act(() =>
        root.render(
          createElement(Sheet, {
            modal: false,
            anchor,
            side: "end",
            open,
            title: "Panel",
            onClose: () => undefined,
            children: createElement("textarea", { defaultValue: "draft" }),
          }),
        ),
      );
    try {
      render(true);
      const panel = document.querySelector<HTMLElement>('section[role="dialog"]')!;
      expect(panel.hidden).toBe(false);
      render(false);
      // A closed panel must not stay painted over the pane while its content is kept.
      expect(document.querySelector<HTMLElement>('section[role="dialog"]')).toBe(panel);
      expect(panel.hidden).toBe(true);
      expect(panel.querySelector("textarea")?.value).toBe("draft");
      render(true);
      expect(panel.hidden).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  [undefined, undefined, true],
  ["md", "auto", true],
  ["none", "auto", false],
  [undefined, "none", false],
] as const)("non-modal body padding=%s scroll=%s pads: %s", (padding, scroll, padded) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(Sheet, {
          modal: false,
          anchor: "container",
          title: "Panel",
          onClose: () => undefined,
          padding,
          scroll,
          children: createElement("p", { id: "child" }, "x"),
        }),
      ),
    );
    const body = document.getElementById("child")!.parentElement!;
    expect(body.classList.contains("px-4")).toBe(padded);
    expect(body.classList.contains("pb-4")).toBe(padded);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps one detached ground and bounds a bottom sheet against its container", () => {
  const props = {
    modal: false,
    anchor: "container",
    side: "bottom",
    size: 720,
    title: "Panel",
    onClose: () => undefined,
    footer: "Actions",
    children: "x",
  } as const;
  const detached = renderToStaticMarkup(createElement(Sheet, props));
  expect(detached.match(/popover-backdrop/g)).toHaveLength(1);
  expect(detached).toContain("max-block-size:100%");
  expect(detached).toContain("block-size:720px");
  expect(detached.slice(detached.indexOf("<footer"))).toContain("overflow-y-auto");

  const docked = renderToStaticMarkup(createElement(Sheet, { ...props, surface: "canvas" }));
  expect(docked).toContain('data-sheet-docked="true"');
  expect(docked).not.toContain("popover-backdrop");
  expect(docked).not.toContain("backdrop");
});

it("resolves named sizes and leaves CSS lengths alone", () => {
  const width = (size: string) => {
    const html = renderToStaticMarkup(
      createElement(Sheet, {
        modal: false,
        anchor: "container",
        title: "Panel",
        onClose: () => undefined,
        size,
        children: "x",
      }),
    );
    expect(html).toContain("min(100%, max(20rem, 94%))");
    return html.match(/inline-size:min\(([^,]+),/)?.[1];
  };
  expect(width("sm")).toBe("380px");
  expect(width("md")).toBe("40rem");
  expect(width("lg")).toBe("48rem");
  expect(width("xl")).toBe("56rem");
  expect(width("37rem")).toBe("37rem");
});

it("shows a tab strip in the shared pane header, and no header for header={false}", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement(Sheet, {
            modal: false,
            anchor: "container",
            title: "Tabbed",
            tabs: createElement("div", { id: "strip" }, "tabs"),
            closeLabel: "Back",
            onClose: () => undefined,
            children: "x",
          }),
          createElement(Sheet, {
            modal: false,
            anchor: "container",
            title: "Bare",
            header: false,
            onClose: () => undefined,
            children: "y",
          }),
        ),
      ),
    );
    const sections = [...document.querySelectorAll("section")];
    expect(sections[0].getAttribute("aria-label")).toBe("Tabbed");
    expect(sections[0].querySelector("[data-pane-header-body] #strip")).not.toBeNull();
    expect(sections[0].querySelector('button[aria-label="Back"]')).not.toBeNull();
    expect(sections[1].getAttribute("aria-label")).toBe("Bare");
    expect(sections[1].querySelector("header, [data-pane-header-body]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("dims the pane behind an open chat sheet and clears it when closed", () => {
  const openHtml = renderToStaticMarkup(
    createElement(Sheet, {
      modal: false,
      anchor: "container",
      open: true,
      surface: "chat",
      title: "Panel",
      onClose: () => undefined,
      children: "x",
    }),
  );
  expect(openHtml).toContain("backdrop");

  const closedHtml = renderToStaticMarkup(
    createElement(Sheet, {
      modal: false,
      anchor: "container",
      open: false,
      surface: "chat",
      title: "Panel",
      onClose: () => undefined,
      children: "x",
    }),
  );
  expect(closedHtml).not.toContain("backdrop");
});

// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLanguagePreference } from "../i18n";
import { DiffStat } from "./DiffStat";
import { Heading } from "./Heading";
import { scrollAreaAttributes } from "./ScrollArea";
import { Text, optionalTextAttributes, textAttributes } from "./Text";

async function render(node: ReturnType<typeof createElement>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    element: container.firstElementChild as HTMLElement | null,
    done: () => {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("Text keeps the container line height with leading inherit and renders list, label and diff roles", async () => {
  const item = await render(
    createElement(Text, { as: "li", leading: "inherit", tone: "added" }, "A"),
  );
  expect(item.element?.tagName).toBe("LI");
  expect(item.element?.dataset).toMatchObject({ leading: "inherit", tone: "added" });
  item.done();
  const label = await render(createElement(Text, { as: "label", htmlFor: "name" }, "Name"));
  expect(label.element?.tagName).toBe("LABEL");
  expect(label.element?.getAttribute("for")).toBe("name");
  label.done();
});

it("textAttributes inherits every unset role and optionalTextAttributes adds nothing without one", () => {
  expect(textAttributes({})).toMatchObject({
    "data-size": "inherit",
    "data-tone": "inherit",
    "data-leading": "inherit",
  });
  // A set size brings its own line height, so no leading is written.
  expect(textAttributes({ size: "caption" })["data-leading"]).toBeUndefined();
  expect(optionalTextAttributes({}, "placed")).toEqual({ className: "placed" });
  expect(optionalTextAttributes({ tone: "muted" }, "placed")).toMatchObject({
    "data-tone": "muted",
  });
});

it("DiffStat leaves out a zero side, renders nothing for an empty change and groups digits", async () => {
  const both = await render(createElement(DiffStat, { additions: 1200, deletions: 3 }));
  expect(both.element?.querySelector('[data-side="added"]')?.textContent).toBe("+1,200");
  expect(both.element?.querySelector('[data-side="removed"]')?.textContent).toBe("−3");
  both.done();
  const added = await render(createElement(DiffStat, { additions: 4, deletions: 0 }));
  expect(added.element?.querySelector('[data-side="removed"]')).toBeNull();
  added.done();
  const none = await render(createElement(DiffStat, { additions: 0, deletions: 0 }));
  expect(none.element).toBeNull();
  none.done();
  const zero = await render(
    createElement(DiffStat, { additions: 0, deletions: 0, showZero: true }),
  );
  expect(zero.element?.textContent).toBe("+0−0");
  zero.done();
});

it("Text renders b and mark, sets tracking, and takes a ref to a div", async () => {
  const ref = createRef<HTMLDivElement>();
  const view = await render(
    createElement(
      "div",
      null,
      createElement(Text, { as: "b", tracking: "wide" }, "7"),
      createElement(Text, { as: "mark" }, "hit"),
      createElement(Text, { as: "div", ref }, "block"),
      createElement(Text, null, "plain"),
    ),
  );
  const [b, mark, block, plain] = Array.from(view.container.firstElementChild!.children);
  expect(b!.tagName).toBe("B");
  expect((b as HTMLElement).dataset.tracking).toBe("wide");
  expect(mark!.tagName).toBe("MARK");
  expect(ref.current).toBe(block);
  expect((plain as HTMLElement).dataset.tracking).toBeUndefined();
  expect(textAttributes({})["data-tracking"]).toBeUndefined();
  view.done();
});

it("Heading clamps lines and takes a tone, and renders as before without them", async () => {
  const view = await render(
    createElement(
      "div",
      null,
      createElement(Heading, { lines: 2, tone: "danger" }, "A"),
      createElement(Heading, null, "B"),
    ),
  );
  const [clamped, plain] = Array.from(view.container.firstElementChild!.children) as HTMLElement[];
  expect(clamped!.dataset.lines).toBe("2");
  expect(clamped!.style.getPropertyValue("--clamp-lines")).toBe("2");
  expect(clamped!.dataset.tone).toBe("danger");
  expect(plain!.dataset).toMatchObject({ size: "section" });
  expect(plain!.dataset.lines).toBeUndefined();
  expect(plain!.dataset.tone).toBeUndefined();
  expect(plain!.getAttribute("style")).toBeNull();
  expect(plain!.className.split(" ")).toHaveLength(1);
  view.done();
});

it("removes an optional clamp without losing the inline layout and keeps virtualizer overflow", async () => {
  expect(scrollAreaAttributes({ gutter: "stable" }, "list")).toMatchObject({
    "data-axis": undefined,
    "data-gutter": "stable",
  });
  expect(scrollAreaAttributes({ scrollbar: "hidden" })).toMatchObject({
    "data-scrollbar": "hidden",
  });
  const style = { maxWidth: 100 };
  const clamped = await render(createElement(Text, { lines: 2, style }, "Full text"));
  expect(clamped.element?.getAttribute("style")).toContain("--clamp-lines: 2");
  clamped.done();
  const plain = await render(createElement(Text, { style }, "Full text"));
  expect(plain.element?.hasAttribute("data-lines")).toBe(false);
  expect(plain.element?.textContent).toBe("Full text");
  expect(plain.element?.getAttribute("style")).toContain("max-width: 100px");
  plain.done();
});

it("updates grouped diff counts when the app language changes without remounting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("en");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(createElement(DiffStat, { additions: 1234, deletions: 5678 })),
    );
    const added = host.querySelector('[data-side="added"]');
    expect(added?.textContent).toBe("+1,234");
    expect(host.querySelector('[data-side="removed"]')?.textContent).toBe("−5,678");
    await act(async () => setLanguagePreference("tr"));
    expect(host.querySelector('[data-side="added"]')).toBe(added);
    expect(added?.textContent).toBe("+1.234");
    expect(host.querySelector('[data-side="removed"]')?.textContent).toBe("−5.678");
  } finally {
    act(() => root.unmount());
    await setLanguagePreference("en");
    vi.unstubAllGlobals();
  }
});

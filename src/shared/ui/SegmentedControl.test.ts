// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { SegmentedControl } from "./SegmentedControl";

it("switches to a Select before clipping and restores segments with resize hysteresis", async () => {
  let available = 200;
  let natural = 180;
  const observers = new Map<Element, ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observers.set(target, this.callback);
      }
      unobserve(target: Element) {
        observers.delete(target);
      }
      disconnect() {
        for (const [target, callback] of observers)
          if (callback === this.callback) observers.delete(target);
      }
    },
  );
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("bycoda-arc-segmented") ? available : 180;
  });
  const offset = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(180);
  const scroll = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockImplementation(() => natural);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const options = [
    { value: "one", label: "One" },
    { value: "two", label: "Two", disabled: true, tooltip: "Unavailable in this view" },
    { value: "three", label: "Three" },
  ];
  const onValueChange = vi.fn();
  const render = (compact = false, choices = options) =>
    act(async () =>
      root.render(
        createElement(SegmentedControl, {
          label: "View",
          value: "one",
          options: choices,
          onValueChange,
          optionIdPrefix: "view",
          size: "sm",
          compact,
        }),
      ),
    );
  const trigger = () => node.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]');
  const notify = () =>
    act(async () => {
      const target = node.firstElementChild!;
      const resize = observers.get(target);
      if (!resize) throw new Error("No resize observer on the control");
      resize([{ target } as ResizeObserverEntry], {} as ResizeObserver);
    });
  try {
    await render();
    expect(trigger()).toBeNull();
    node.querySelector<HTMLButtonElement>('[data-value="one"]')?.focus();
    available = 179;
    await notify();
    expect(trigger()?.id).toBe("view");
    expect(trigger()?.dataset.fieldSize).toBe("sm");
    expect(trigger()?.getAttribute("aria-label")).toBe("View: One");
    expect(document.activeElement).toBe(trigger());
    await act(async () => trigger()?.click());
    const choices = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const unavailable = choices.find((choice) => choice.textContent === "Two");
    expect(unavailable?.getAttribute("aria-disabled")).toBe("true");
    await act(async () =>
      unavailable?.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true })),
    );
    await act(async () => unavailable?.click());
    expect(onValueChange).not.toHaveBeenCalled();
    await act(async () => choices.find((choice) => choice.textContent === "Three")?.click());
    expect(onValueChange).toHaveBeenCalledWith("three");
    available = 187;
    await notify();
    expect(trigger()).not.toBeNull();
    available = 188;
    await notify();
    expect(trigger()).toBeNull();
    expect(document.activeElement).toBe(node.querySelector('[data-value="one"]'));
    natural = 210;
    await render(false, [{ value: "one", label: "A translated label" }, ...options.slice(1)]);
    await notify();
    expect(trigger()?.getAttribute("aria-label")).toBe("View: A translated label");
    await render(true);
    expect(trigger()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    node.remove();
    width.mockRestore();
    offset.mockRestore();
    scroll.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("keeps option names when a tooltip adds a different keyboard hint", () => {
  const markup = renderToStaticMarkup(
    createElement(SegmentedControl, {
      label: "Translation",
      value: "original",
      onValueChange: vi.fn(),
      options: [
        {
          value: "original",
          label: "Original text",
          tooltip: "After applying: up original, down translation.",
        },
        { value: "translation", label: "Translation" },
      ],
    }),
  );
  expect(markup).toContain('aria-label="Original text"');
  expect(markup).not.toContain('aria-label="After applying:');
});

it.each(["claude", "opencode"])(
  "renders real %s effort options with longest locale labels outside cells and keyboard selection",
  async (provider) => {
    const source = readFileSync(
      "src/integrations/harness/providers/claude/claudeCatalog.ts",
      "utf8",
    );
    const block = source.split("const EFFORT_WITH_XHIGH")[1].split("const EFFORT_OPUS_47")[0];
    const openCode = readFileSync(
      "src/integrations/harness/providers/opencode/opencodeProtocol.ts",
      "utf8",
    );
    const variantLabels = JSON.parse(
      "{" +
        openCode
          .split("const VARIANT_LABELS: Record<string, string> = {")[1]
          .split("};")[0]
          .replace(/([a-z]+):/g, '"$1":')
          .replace(/,\s*$/, "") +
        "}",
    ) as Record<string, string>;
    const labels =
      provider === "claude"
        ? [
            "Automatic",
            ...Array.from(block.matchAll(/label: "([^"]+)"/g), (match) => match[1]).filter(
              (label) => label !== "Reasoning",
            ),
          ]
        : ["Automatic", ...Object.values(variantLabels)];
    expect(labels).toHaveLength(provider === "claude" ? 8 : 10);
    const catalogs = ["en", "tr", "de", "fr", "es", "pt", "zh-CN", "ja"].map(
      (locale) =>
        JSON.parse(readFileSync(`src/shared/i18n/locales/${locale}.json`, "utf8")) as Record<
          string,
          string
        >,
    );
    const options = labels.map((label, index) => ({
      value: String(index),
      label: catalogs
        .map((catalog) => catalog[label] ?? label)
        .sort((a, b) => b.length - a.length)[0],
      icon: createElement("svg", { "aria-hidden": true }),
      iconOnly: true,
    }));
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    const change = vi.fn();
    try {
      await act(async () =>
        root.render(
          createElement(SegmentedControl, {
            compact: true,
            options,
            value: "0",
            onValueChange: change,
            label: "Effort",
          }),
        ),
      );
      const cells = [...node.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      expect(cells).toHaveLength(labels.length);
      for (const [index, cell] of cells.entries()) {
        expect(cell.textContent).toBe("");
        expect(cell.getAttribute("aria-label")).toBe(options[index].label);
      }
      for (const [index, key, next] of [
        [0, "ArrowRight", "1"],
        [1, "ArrowLeft", "0"],
        [0, "End", String(labels.length - 1)],
        [labels.length - 1, "Home", "0"],
        [labels.length - 1, "ArrowRight", "0"],
      ] as const) {
        await act(async () =>
          cells[index].dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          ),
        );
        expect(change).toHaveBeenLastCalledWith(next);
        expect(document.activeElement).toBe(cells[Number(next)]);
      }
    } finally {
      await act(async () => root.unmount());
      node.remove();
    }
  },
);

it("names an abbreviated option by its full label", () => {
  const markup = renderToStaticMarkup(
    createElement(SegmentedControl, {
      label: "Fast",
      value: "",
      onValueChange: () => {},
      options: [
        {
          value: "",
          label: "Standard",
          tooltip: "Bycoda defaults (Standard)",
          ariaLabel: "Bycoda defaults (Standard)",
        },
        { value: "false", label: "Standard" },
      ],
    }),
  );
  expect(markup).toContain('aria-label="Bycoda defaults (Standard)"');
  expect(markup).toContain('aria-label="Standard"');
});

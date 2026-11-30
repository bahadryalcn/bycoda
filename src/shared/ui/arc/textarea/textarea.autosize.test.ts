// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Textarea } from "./textarea";

const LINE = 20;
let container: HTMLDivElement;
let root: Root;
let heightWrites: string[];

/** Stands in for layout: one row per text line, never shorter than the box's own height. */
function installLayout(field: HTMLTextAreaElement) {
  const content = () => field.value.split("\n").length * LINE;
  const box = () => parseFloat(field.style.height) || 0;
  Object.defineProperty(field, "clientHeight", { get: () => box() || content() });
  Object.defineProperty(field, "scrollHeight", { get: () => Math.max(content(), box()) });
  const style = field.style;
  const recorded = new Proxy(style, {
    get: (target, key) => {
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set: (target, key, value) => {
      if (key === "height") heightWrites.push(value);
      return Reflect.set(target, key, value);
    },
  });
  Object.defineProperty(field, "style", { get: () => recorded });
}

async function show(value: string, props: { maxRows?: number; minRows?: number } = {}) {
  await act(async () =>
    root.render(
      createElement(Textarea, { label: "Note", autosize: true, value, onChange() {}, ...props }),
    ),
  );
  return container.querySelector("textarea")!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  heightWrites = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("writes no height while typing at the end of a line that still fits", async () => {
  installLayout(await show("a"));
  await show("ab\n");
  expect(heightWrites.at(-1)).toBe("40px");
  heightWrites = [];
  for (const value of ["ab\nc", "ab\ncd", "ab\ncde"]) await show(value);
  expect(heightWrites).toEqual([]);
});

it("grows when appended text needs another line", async () => {
  installLayout(await show("a"));
  await show("a\nb");
  await show("a\nb\nc");
  expect(heightWrites.at(-1)).toBe("60px");
});

it("shrinks when a longer value with fewer lines replaces several lines", async () => {
  installLayout(await show("a"));
  await show("a\nb\nc");
  expect(heightWrites.at(-1)).toBe("60px");
  await show("one line that is longer than before");
  expect(heightWrites.at(-1)).toBe("20px");
});

it("writes no height while appending to a field already at its cap", async () => {
  const field = await show("a", { maxRows: 2 });
  installLayout(field);
  field.style.maxHeight = "40px";
  await show("a\nb\nc", { maxRows: 2 });
  expect(heightWrites.at(-1)).toBe("40px");
  expect(field.style.overflowY).toBe("auto");
  heightWrites = [];
  await show("a\nb\nc\nd", { maxRows: 2 });
  expect(heightWrites).toEqual([]);
});

it("measures again when the row bounds change together with appended text", async () => {
  installLayout(await show("a", { minRows: 1 }));
  await show("ab", { minRows: 1 });
  heightWrites = [];
  await show("abc", { minRows: 3 });
  expect(heightWrites).toContain("auto");
});

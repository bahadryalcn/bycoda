// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { AppearancePreviewLayout } from "./AppearancePreviewLayout";

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);

afterEach(() => act(() => root.render(null)));

it("keeps controls first in reading order and docks the preview in its own slot", () => {
  act(() =>
    root.render(
      createElement(AppearancePreviewLayout, {
        preview: createElement("figure", { id: "sample" }),
        previewWidth: "wide",
        children: createElement("section", { id: "controls" }),
      }),
    ),
  );
  const layout = container.firstElementChild!;
  expect(layout.getAttribute("data-preview-width")).toBe("wide");
  const [controls, dock] = Array.from(layout.children);
  expect(controls!.querySelector("#controls")).not.toBeNull();
  expect(dock!.hasAttribute("data-appearance-preview-dock")).toBe(true);
  expect(dock!.querySelector("#sample")).not.toBeNull();
});

it("defaults to the balanced dock width", () => {
  act(() => root.render(createElement(AppearancePreviewLayout, { preview: null, children: null })));
  expect(container.firstElementChild!.getAttribute("data-preview-width")).toBe("balanced");
});

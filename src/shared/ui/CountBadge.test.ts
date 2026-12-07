// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CountBadge } from "./CountBadge";

function render(count: number, tone?: "accent" | "warning" | "danger", max?: number) {
  const element = document.createElement("div");
  element.innerHTML = renderToStaticMarkup(createElement(CountBadge, { count, tone, max }));
  return element.firstElementChild;
}

describe("CountBadge", () => {
  it.each([0, -1, NaN])("hides count %s", (count) => {
    expect(render(count)).toBeNull();
  });

  it("shows a single digit or the count up to the cap", () => {
    expect(render(1)?.hasAttribute("data-single-digit")).toBe(true);
    expect(render(38)?.textContent).toBe("38");
    expect(render(99)?.textContent).toBe("99");
    expect(render(120)?.textContent).toBe("99+");
    expect(render(38, undefined, 9)?.textContent).toBe("9+");
  });

  it("applies the requested tone and stays decorative", () => {
    expect(render(1)?.getAttribute("data-count-badge-tone")).toBe("neutral");
    expect(render(1, "accent")?.getAttribute("data-count-badge-tone")).toBe("accent");
    expect(render(1, "warning")?.getAttribute("data-count-badge-tone")).toBe("warning");
    expect(render(1, "danger")?.getAttribute("data-count-badge-tone")).toBe("danger");
    expect(render(120)?.getAttribute("aria-hidden")).toBe("true");
  });
});

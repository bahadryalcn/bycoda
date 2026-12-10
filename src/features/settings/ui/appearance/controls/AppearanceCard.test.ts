// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AppearanceCard, type AppearanceCardProps } from "./AppearanceCard";

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);

function render(props: Partial<AppearanceCardProps> = {}) {
  act(() =>
    root.render(
      createElement(AppearanceCard, {
        preview: createElement("img", { alt: "", src: "data:," }),
        title: "Night horizon",
        onSelect: () => {},
        ...props,
      }),
    ),
  );
}

afterEach(() => act(() => root.render(null)));

it("makes the preview and title one primary button and keeps the menu as its sibling", () => {
  const onSelect = vi.fn();
  render({
    onSelect,
    subtitle: "By Ada",
    menu: createElement("button", { type: "button", "aria-label": "More actions" }),
  });
  const buttons = Array.from(container.querySelectorAll("button"));
  expect(buttons).toHaveLength(2);
  const [primary, menu] = buttons;
  expect(primary!.querySelector("button")).toBeNull();
  expect(primary!.contains(container.querySelector("img"))).toBe(true);
  expect(primary!.textContent).toBe("Night horizonBy Ada");
  expect(menu!.getAttribute("aria-label")).toBe("More actions");
  expect(primary!.contains(menu!)).toBe(false);
  expect(menu!.parentElement!.parentElement).toBe(primary!.parentElement);
  expect(container.firstElementChild!.hasAttribute("data-has-menu")).toBe(true);

  act(() => primary!.click());
  expect(onSelect).toHaveBeenCalledOnce();
});

it("paints selection on the card and marks the primary button current", () => {
  render({ selected: true, as: "li", aspectRatio: "2/1" });
  const card = container.firstElementChild!;
  expect(card.tagName).toBe("LI");
  expect(card.hasAttribute("data-selected")).toBe(true);
  expect(card.hasAttribute("data-action-host")).toBe(true);
  expect(card.getAttribute("data-aspect")).toBe("2/1");
  expect(card.hasAttribute("data-has-menu")).toBe(false);
  expect(container.querySelector("button")!.getAttribute("aria-current")).toBe("true");
});

it("keeps the badge static inside the preview and renders footer actions outside the button", () => {
  render({
    badge: createElement("span", null, "Public"),
    badgePlacement: "start",
    footer: createElement("button", { type: "button" }, "Apply"),
  });
  const primary = container.querySelector("button")!;
  const badge = primary.querySelector("[data-placement]")!;
  expect(badge.getAttribute("data-placement")).toBe("start");
  expect(badge.textContent).toBe("Public");
  expect(badge.querySelector("button")).toBeNull();
  const footer = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Apply",
  )!;
  expect(primary.contains(footer)).toBe(false);
});

it("blocks selection while disabled", () => {
  const onSelect = vi.fn();
  render({ onSelect, disabled: true, disabledReason: "Busy" });
  const primary = container.querySelector("button")!;
  expect(primary.getAttribute("aria-disabled")).toBe("true");
  act(() => primary.click());
  expect(onSelect).not.toHaveBeenCalled();
});

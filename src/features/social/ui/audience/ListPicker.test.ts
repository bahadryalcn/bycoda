// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialList } from "../../model/audience";
import { ListPicker, type ListPickerProps } from "./ListPicker";
import {
  SEGMENT_LIST,
  STATIC_LIST,
  bodyText,
  clickMenuItem,
  menuItem,
  mountHost,
  type MountedHost,
} from "./audienceTestKit";

let host: MountedHost;

beforeEach(() => {
  host = mountHost();
});

afterEach(() => {
  host.unmount();
});

const commenters = {
  id: "lc",
  name: "Commenters",
  kind: "static",
  projectIds: [],
  system: "commenters",
  createdAt: 1,
} as SocialList;

function renderPicker(overrides: Partial<ListPickerProps> = {}) {
  const props: ListPickerProps = {
    lists: [STATIC_LIST, commenters, SEGMENT_LIST],
    selectedId: null,
    onSelect: vi.fn(),
    onNewList: vi.fn(),
    onNewSmartList: vi.fn(),
    ...overrides,
  };
  host.render(createElement(ListPicker, props));
  return props;
}

function openMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!trigger) throw new Error("No list picker trigger");
  act(() => trigger.click());
  return trigger;
}

describe("ListPicker", () => {
  it("groups static lists and smart lists under their own headings and selects on click", () => {
    const props = renderPicker();
    openMenu();
    expect(bodyText()).toContain("Lists");
    expect(bodyText()).toContain("Smart lists");
    expect(menuItem("Buyers")).toBeTruthy();
    expect(menuItem("Commenters")).toBeTruthy();
    expect(menuItem("Turkish")).toBeTruthy();

    clickMenuItem("Turkish");
    expect(props.onSelect).toHaveBeenCalledWith("s1");
  });

  it("shows the translated Commenters name and marks it automatic", () => {
    renderPicker({
      lists: [{ ...commenters, name: "stored-name" }, SEGMENT_LIST],
      selectedId: "lc",
    });
    const trigger = openMenu();
    expect(trigger.textContent).toContain("Commenters");
    expect(trigger.textContent).not.toContain("stored-name");
    expect(trigger.hasAttribute("data-tooltip-owner")).toBe(true);
    expect(bodyText()).toContain("Automatic");
  });

  it("returns to All people and opens New list or New smart list from the menu", () => {
    const props = renderPicker({ selectedId: "l1" });
    openMenu();
    clickMenuItem("All people");
    expect(props.onSelect).toHaveBeenCalledWith(null);

    openMenu();
    clickMenuItem("New list…");
    expect(props.onNewList).toHaveBeenCalledTimes(1);

    openMenu();
    clickMenuItem("New smart list…");
    expect(props.onNewSmartList).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectMultiSelect, useProjectMultiSelect } from "./ProjectMultiSelect";
import * as privacy from "../../group-lock/model/roomPrivacyProjection";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  saveProjectGroups,
} from "../model/projectGroups";

vi.mock("./RemoveProjectDialog", () => ({
  RemoveProjectDialog: ({
    paths,
    onConfirm,
    onCancel,
    confirmDisabled,
  }: {
    paths: string[];
    onConfirm: () => void | Promise<void>;
    onCancel: () => void;
    confirmDisabled: boolean;
  }) =>
    createElement(
      "div",
      { role: "dialog" },
      paths.join(","),
      createElement(
        "button",
        {
          disabled: confirmDisabled,
          onClick: () => {
            void Promise.resolve(onConfirm()).catch(() => {});
          },
        },
        "Confirm deletion",
      ),
      createElement("button", { onClick: onCancel }, "Cancel deletion"),
    ),
}));
let root: Root;
let container: HTMLDivElement;
const remove = vi.fn();
const move = vi.fn();

it("owns the submitted new-group draft until the privacy mutation finishes", async () => {
  const original = privacy.withRoomPrivacyMutation;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mutation = vi
    .spyOn(privacy, "withRoomPrivacyMutation")
    .mockImplementationOnce(async (mutate, id) => {
      await pending;
      return original(mutate, id);
    });
  try {
    render();
    click("/a");
    action("Move to group");
    click("New group…");
    const input = document.querySelector<HTMLInputElement>("#project-selection-group-name")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Owned draft",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(input.disabled).toBe(true);
    expect(button("Cancel").getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      input
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("Owned draft");
    await act(async () => {
      release();
      await pending;
    });
    await vi.waitFor(() =>
      expect(document.querySelector("#project-selection-group-name")).toBeNull(),
    );
    expect(loadProjectGroups().filter((group) => group.name === "Owned draft")).toHaveLength(1);
  } finally {
    release();
    mutation.mockRestore();
  }
});
it("does not file projects in a visible workspace by its name", async () => {
  const workspace = {
    id: "shop",
    name: "Shop",
    collapsed: false,
    workspaceFile: "/s/shop.code-workspace",
    workspaceFolders: [],
  };
  saveProjectGroups([workspace]);
  act(() =>
    root.render(
      createElement(ProjectMultiSelect, {
        paths: ["/a", "/b", "/c"],
        groups: [workspace],
        busy: () => false,
        canMove: () => true,
        onMove: move,
        onRemove: remove,
        children: createElement(Rows),
      }),
    ),
  );
  click("/a");
  action("Move to group");
  click("New group…");
  const input = document.querySelector<HTMLInputElement>("#project-selection-group-name")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "shop");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(loadProjectGroups()).toEqual([workspace]);
  expect(loadProjectGroupAssignments()).toEqual({});
});
function Rows() {
  const selection = useProjectMultiSelect()!;
  return createElement(
    "div",
    null,
    ["/a", "/b", "/c"].map((path) =>
      createElement(
        "button",
        {
          key: path,
          "aria-pressed": selection.selected.has(path),
          onClick: (event) => selection.toggle(path, event.shiftKey),
          onContextMenu: (event) => {
            event.preventDefault();
            selection.openActions(event.currentTarget);
          },
        },
        path,
      ),
    ),
  );
}
function render(paths = ["/a", "/b", "/c"], working = false) {
  act(() =>
    root.render(
      createElement(ProjectMultiSelect, {
        paths,
        groups: [],
        busy: () => working,
        canMove: () => true,
        onMove: move,
        onRemove: remove,
        children: createElement(Rows),
      }),
    ),
  );
}
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent === label || element.getAttribute("aria-label") === label,
  )!;
const click = (label: string) => act(() => button(label).click());
const context = () =>
  act(() => button("/b").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
const action = (label: string) => {
  context();
  click(label);
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  remove.mockReset();
  move.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("selects a range, moves all selected projects and clears selection from its context menu", () => {
  render();
  click("/a");
  act(() => button("/c").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
  expect(
    ["/a", "/b", "/c"].every((path) => button(path).getAttribute("aria-pressed") === "true"),
  ).toBe(true);
  action("Move down");
  expect([...move.mock.calls[0][0]]).toEqual(["/a", "/b", "/c"]);
  action("Clear selection");
  expect(
    ["/a", "/b", "/c"].every((path) => button(path).getAttribute("aria-pressed") === "false"),
  ).toBe(true);
});

it("requires deletion confirmation and invalidates it if a selected project becomes unavailable or busy", async () => {
  render();
  click("/a");
  click("/b");
  action("Delete selected");
  expect(remove).not.toHaveBeenCalled();
  render(["/b", "/c"]);
  expect(button("Confirm deletion").disabled).toBe(true);
  click("Cancel deletion");
  action("Delete selected");
  render(["/b", "/c"], true);
  expect(button("Confirm deletion").disabled).toBe(true);
  click("Cancel deletion");
  context();
  expect(button("Delete selected").disabled).toBe(true);
  act(() =>
    document
      .querySelector('[role="menu"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  render(["/b", "/c"]);
  action("Delete selected");
  await act(async () => button("Confirm deletion").click());
  expect(remove).toHaveBeenCalledWith(["/b"]);
});

it("retains only failed or unprocessed projects after partial bulk deletion", async () => {
  let fail!: (reason: unknown) => void;
  remove.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
  );
  render();
  click("/a");
  click("/b");
  action("Delete selected");
  await act(async () => button("Confirm deletion").click());
  render(["/b", "/c"]);
  await act(async () => fail(new Error("Failed deleting /b")));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("/b");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("/a");
  expect(button("Confirm deletion").disabled).toBe(false);
  await act(async () => button("Confirm deletion").click());
  expect(remove).toHaveBeenLastCalledWith(["/b"]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("creates one group for the selection and rejects a hidden destination with the same name", async () => {
  render();
  click("/a");
  click("/b");
  context();
  click("Move to group");
  click("New group…");
  const setName = (value: string) =>
    act(() => {
      const input = document.querySelector<HTMLInputElement>("#project-selection-group-name")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  setName("Team");
  await act(async () => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  const group = loadProjectGroups()[0];
  expect(group.name).toBe("Team");
  expect(loadProjectGroupAssignments()).toEqual({
    "/a": group.id,
    "/b": group.id,
  });
  saveProjectGroups([{ id: "secret", name: "Secret", collapsed: false }, group]);
  context();
  click("Move to group");
  click("New group…");
  setName("Secret");
  await act(async () => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  expect(loadProjectGroupAssignments()["/a"]).toBe(group.id);
  // Regression for #1164: the clash is named on the field and is not reported as a save failure.
  const field = document.querySelector("#project-selection-group-name")!;
  expect(field.getAttribute("aria-invalid")).toBe("true");
  // The alert's text content carries more than the sentence alone, so match the sentence.
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "A group with this name already exists",
  );
  expect(document.body.textContent).not.toContain("Could not save project changes");
  expect(loadProjectGroups().map((item) => item.name)).toEqual(["Secret", "Team"]);
  expect(loadProjectGroupAssignments()).toEqual({
    "/a": group.id,
    "/b": group.id,
  });
  // Editing the name clears the clash; the message then leaves through its exit animation.
  setName("Team 2");
  expect(
    document.querySelector("#project-selection-group-name")!.getAttribute("aria-invalid"),
  ).not.toBe("true");
});

it("renders no toolbar or inline form before or during selection", () => {
  render();
  expect(container.querySelector('[role="toolbar"]')).toBeNull();
  expect(container.querySelector("form")).toBeNull();
  click("/a");
  expect(container.querySelector('[role="toolbar"]')).toBeNull();
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector("select")).toBeNull();
});

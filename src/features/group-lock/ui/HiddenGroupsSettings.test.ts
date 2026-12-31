// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import { saveProjectGroups, saveProjectGroupAssignments } from "../../projects/model/projectGroups";
import {
  getGroupLockView,
  authorizeHiddenGroups,
  hideGroup,
  isProjectLocked,
  setAutoLockMinutes,
  setLockPassword,
} from "../model/groupLock";
import { GroupLockSettings, type GroupLockControls } from "./GroupLockSettings";

const writes = vi.hoisted(() => ({
  relock: vi.fn(),
  lockable: null as null | ((id: string) => Promise<boolean>),
  restore: null as null | ((id: string, temporary: boolean) => Promise<boolean>),
}));
vi.mock("../model/groupLock", async (original) => {
  const model = await original<typeof import("../model/groupLock")>();
  return {
    ...model,
    setRelockOnLaunch: writes.relock,
    makeGroupLockable: (id: string) =>
      writes.lockable ? writes.lockable(id) : model.makeGroupLockable(id),
    restoreHiddenGroup: (id: string, temporary: boolean) =>
      writes.restore ? writes.restore(id, temporary) : model.restoreHiddenGroup(id, temporary),
  };
});

const controls: GroupLockControls = {
  Group: ({ id, title, description, children }) =>
    createElement("section", { id }, title, description, children),
  Row: ({ id, label, description, children, feedback, dependsOn, disabled }) =>
    createElement(
      "div",
      {
        id,
        "data-dependent": dependsOn !== undefined ? "true" : undefined,
        "data-disabled": disabled ? "true" : undefined,
      },
      label,
      description,
      createElement("div", { className: "settings-row-control" }, children),
      feedback ? createElement("div", { className: "settings-row-feedback" }, feedback) : null,
    ),
  Toggle: ({ label, on, onChange, disabled }) =>
    createElement("button", {
      disabled,
      onClick: () => onChange(!on),
      "aria-label": label,
    }),
  Select: ({ label, value, disabled }) =>
    createElement("select", { "aria-label": label, "data-value": value, disabled }),
};
let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  writes.relock.mockReset().mockResolvedValue(true);
  writes.lockable = null;
  writes.restore = null;
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  saveProjectGroups([{ id: "secret", name: "My secret project group", collapsed: false }]);
  saveProjectGroupAssignments({ [pathKey("/private")]: "secret" });
  await hideGroup("secret");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
    item.querySelector('[aria-hidden="true"]')
      ? [...item.querySelectorAll("span")].some(
          (span) => !span.closest('[aria-hidden="true"]') && span.textContent === label,
        )
      : item.textContent === label,
  )!;

it("keeps a filter clearable after a restore and forgets it when names are concealed", async () => {
  const groups = Array.from({ length: 6 }, (_, i) => ({
    id: `hidden-${i}`,
    name: `${i < 2 ? "Match" : "Other"} ${i}`,
    collapsed: false,
  }));
  saveProjectGroups(groups);
  for (const group of groups) await hideGroup(group.id);
  await setLockPassword("correct-password");
  await authorizeHiddenGroups("correct-password");
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  const input = () => container.querySelector<HTMLInputElement>("#hidden-project-groups input");
  const search = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        text,
      );
      input()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
  search("Match");
  await act(async () => button("Make visible").click());
  expect(input()?.value).toBe("Match");
  expect(container.textContent).toContain("Showing 1 of 5 groups");
  search("");
  expect(
    container.querySelectorAll('#hidden-project-groups [aria-label^="Make visible:"]'),
  ).toHaveLength(5);
  await act(async () => {
    await hideGroup(groups[0].id);
    await authorizeHiddenGroups("correct-password");
  });
  search("Other");
  act(() => button("Conceal group names").click());
  expect(input()).toBeNull();
  expect(container.textContent).not.toContain("Other");
  await act(async () => {
    await authorizeHiddenGroups("correct-password");
  });
  expect(input()?.value).toBe("");
});

it("restores temporarily and permanently through Settings without the rail icon", async () => {
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  expect(container.querySelector("#hidden-project-groups")?.textContent).toContain(
    "My secret project group",
  );
  expect(container.querySelector("#group-lock-groups")?.textContent).not.toContain(
    "My secret project group",
  );
  await act(async () => {
    button("Show temporarily").click();
    await Promise.resolve();
  });
  expect(isProjectLocked("/private")).toBe(false);
  expect(button("Hide again")).toBeDefined();
  await act(async () => {
    button("Hide again").click();
    await Promise.resolve();
  });
  expect(isProjectLocked("/private")).toBe(true);
  await act(async () => {
    button("Make visible").click();
    await Promise.resolve();
  });
  expect(isProjectLocked("/private")).toBe(false);
  expect(container.querySelector("#hidden-project-groups")?.textContent).toContain(
    "No hidden groups",
  );
});

it("names every row action by its group and explains why other rows are disabled during a write", async () => {
  saveProjectGroups([
    { id: "secret", name: "My secret project group", collapsed: false },
    { id: "other", name: "Other private group", collapsed: false },
  ]);
  saveProjectGroupAssignments({ [pathKey("/private")]: "secret", [pathKey("/other")]: "other" });
  await hideGroup("other");
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  const named = (label: string) =>
    container.querySelector<HTMLButtonElement>(`#hidden-project-groups [aria-label="${label}"]`)!;
  for (const name of ["My secret project group", "Other private group"]) {
    expect(named(`Show temporarily: ${name}`)).not.toBeNull();
    expect(named(`Make visible: ${name}`)).not.toBeNull();
  }
  let finish!: (saved: boolean) => void;
  writes.restore = () =>
    new Promise<boolean>((resolve) => {
      finish = resolve;
    });
  await act(async () => named("Show temporarily: My secret project group").click());
  for (const label of [
    "Show temporarily: Other private group",
    "Make visible: Other private group",
    "Make visible: My secret project group",
  ]) {
    const action = named(label);
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(action.getAttribute("aria-description")).toBe(
      "Wait for the current visibility change to finish.",
    );
  }
  await act(async () => finish(true));
  expect(named("Make visible: Other private group").hasAttribute("aria-disabled")).toBe(false);
});

it("conceals hidden names everywhere in Settings until the password dialog succeeds", async () => {
  await setLockPassword("correct-password");
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  expect(container.textContent).not.toContain("My secret project group");
  act(() => button("Manage hidden groups…").click());
  const field = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  field.value = "correct-password";
  await act(async () => {
    field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(getGroupLockView().hiddenGroupsAuthorized).toBe(true));
  });
  expect(container.textContent).toContain("My secret project group");
  expect(isProjectLocked("/private")).toBe(true);
  act(() => button("Conceal group names").click());
  expect(container.textContent).not.toContain("My secret project group");
});

it("shows complete long management identity only after hidden-group authorization", async () => {
  const name = `Araştırma ekibi مرحبا 📁 ${"unbroken-group-identity-".repeat(18)}`;
  saveProjectGroups([{ id: "secret", name, collapsed: false }]);
  await setLockPassword("correct-password");
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  expect(container.textContent).not.toContain(name);
  await act(async () => button("Manage hidden groups…").click());
  const field = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  field.value = "correct-password";
  await act(async () => {
    field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(getGroupLockView().hiddenGroupsAuthorized).toBe(true));
  });
  const identity = [...container.querySelectorAll("#hidden-project-groups p")].find(
    (text) => text.textContent === name,
  )!;
  expect(identity.getAttribute("data-wrap")).toBe("anywhere");
  expect(identity.hasAttribute("data-truncate")).toBe(false);
  await act(async () => button("Conceal group names").click());
  expect(container.textContent).not.toContain(name);
});

it("disables only the preference with a pending write and retains local retry feedback", async () => {
  await setLockPassword("correct-password");
  let finish!: (saved: boolean) => void;
  writes.relock.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  const relock = container.querySelector<HTMLButtonElement>('[aria-label="Lock on startup"]')!;
  const together = container.querySelector<HTMLButtonElement>(
    '[aria-label="Unlock groups together"]',
  )!;
  const idle = container.querySelector<HTMLButtonElement>('[aria-label="Lock when idle"]')!;
  await act(async () => relock.click());
  expect(relock.disabled).toBe(true);
  expect(together.disabled).toBe(false);
  expect(idle.disabled).toBe(false);
  await act(async () => relock.click());
  expect(writes.relock).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(
      container
        .querySelector("#group-lock-startup .settings-row-control")
        ?.textContent?.includes("Saving…"),
    ).toBe(true),
  );
  expect(
    container.querySelector("#group-lock-startup .settings-row-feedback")?.textContent ?? "",
  ).not.toContain("Saving…");
  await act(async () => finish(false));
  expect(relock.disabled).toBe(false);
  expect(container.textContent).toContain("Applied in this window, but not saved.");
  expect(button("Retry")).toBeDefined();
});

it("turns idle locking on with a time and brings the chosen time back", async () => {
  await setLockPassword("correct-password");
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  const idle = () => container.querySelector<HTMLButtonElement>('[aria-label="Lock when idle"]')!;
  const time = () =>
    container
      .querySelector('[aria-label="Auto-lock after inactivity"]')
      ?.getAttribute("data-value");
  expect(time()).toBeUndefined();
  await act(async () => idle().click());
  await vi.waitFor(() => expect(time()).toBe("15"));
  await act(async () => void setAutoLockMinutes(30));
  await vi.waitFor(() => expect(time()).toBe("30"));
  await act(async () => idle().click());
  await vi.waitFor(() => expect(time()).toBeUndefined());
  await act(async () => idle().click());
  await vi.waitFor(() => expect(time()).toBe("30"));
});

it("renders Saving inline beside group protection toggle without dependsOn indent", async () => {
  saveProjectGroups([
    { id: "secret", name: "My secret project group", collapsed: false },
    { id: "firisbe", name: "Firisbe", collapsed: false },
  ]);
  await setLockPassword("correct-password");
  let finishLockable!: (saved: boolean) => void;
  writes.lockable = () =>
    new Promise<boolean>((resolve) => {
      finishLockable = resolve;
    });
  await act(async () => root.render(createElement(GroupLockSettings, { controls })));
  expect(container.querySelector("#group-lock-startup")?.hasAttribute("data-dependent")).toBe(
    false,
  );
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Firisbe is lockable"]')!;
  await act(async () => toggle.click());
  await vi.waitFor(() =>
    expect(container.querySelector(".privacy-group-toggle")?.textContent?.includes("Saving…")).toBe(
      true,
    ),
  );
  expect(container.querySelector(".privacy-save-feedback")).toBeNull();
  await act(async () => finishLockable(true));
});

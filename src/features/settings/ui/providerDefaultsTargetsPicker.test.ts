// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DefaultsTarget } from "../model/providerDefaultsDraft";

vi.mock("../../connections/public/connections", () => ({
  useRemoteMachines: () => ({ machines: [{ environmentId: "env-1", name: "Office PC" }] }),
}));
import { defaultsTargetOptions, ProviderDefaultsScopeRow } from "./providerDefaultsTargetsPicker";

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    "bycoda.projectGroups",
    JSON.stringify([{ id: "wallet", name: "Wallet", collapsed: false }]),
  );
});
afterEach(() => {
  act(() => root.render(null));
  vi.unstubAllGlobals();
});

const recents = [{ path: "C:/work/alpha", openedAt: 1 }];
const segment = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (node) => node.textContent === label,
  )!;
const dialog = () =>
  document.querySelector('[role="dialog"][aria-label="Choose groups or projects"]');
const option = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
    node.textContent?.includes(text),
  )!;

async function render(targets: DefaultsTarget[], onTargetsChange = vi.fn()) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () =>
    root.render(createElement(ProviderDefaultsScopeRow, { targets, recents, onTargetsChange })),
  );
  return onTargetsChange;
}

it("lists groups and projects in their own sections and names a remote project's machine", () => {
  const options = defaultsTargetOptions(
    undefined,
    [...recents, { path: "remote://env-1/home/me/api", openedAt: 2 }],
    [{ id: "wallet", name: "Wallet", collapsed: false }],
    { "c:/work/alpha": "wallet" },
    (id) => (id === "env-1" ? "Office PC" : undefined),
  );
  expect(options.map((entry) => [entry.group, entry.value])).toEqual([
    ["Groups", "group:wallet"],
    ["Projects", "project:C:/work/alpha"],
    ["Projects", "project:remote://env-1/home/me/api"],
  ]);
  expect(options[2]!.meta).toBe("Office PC");
  expect(String(options[2]!.meta)).not.toContain("remote://");
});

it("shows a workspace under its group and a project under its workspace", () => {
  const options = defaultsTargetOptions(
    undefined,
    [],
    [
      {
        id: "shop",
        name: "Shop",
        collapsed: false,
        workspaceFile: "G:/shop/shop.code-workspace",
      },
      { id: "other", name: "Other", collapsed: false },
      { id: "team", name: "Team", collapsed: false },
    ],
    { "g:/shop": "team", "g:/shop/api": "shop", "g:/tools": "team" },
    () => undefined,
  );
  expect(options.filter((entry) => entry.value.startsWith("group:")).map((o) => o.title)).toEqual([
    "Other",
    "Team",
    "Team / Shop",
  ]);
  expect(options[0]!.group).toBe("Groups and workspaces");
  expect(options.find((entry) => entry.value === "project:g:/shop/api")!.meta).toBe("Team / Shop");
  expect(options.find((entry) => entry.value === "project:g:/tools")!.meta).toBe("Team");
});

it("adds a group and a project to the selection without closing the list", async () => {
  const onTargetsChange = await render([{ kind: "global" }]);
  await act(async () => segment("Groups and projects").click());
  expect(dialog()).not.toBeNull();
  await act(async () => option("Wallet").click());
  expect(onTargetsChange).toHaveBeenLastCalledWith([{ kind: "group", id: "wallet" }]);
  expect(dialog()).not.toBeNull();
});

it("returns to All projects when the list closes without a pick", async () => {
  const onTargetsChange = await render([{ kind: "global" }]);
  await act(async () => segment("Groups and projects").click());
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(dialog()).toBeNull();
  expect(segment("All projects").getAttribute("aria-checked")).toBe("true");
  expect(onTargetsChange).not.toHaveBeenCalled();
});

it("summarizes several targets and switches back to All projects", async () => {
  const onTargetsChange = await render([
    { kind: "group", id: "wallet" },
    { kind: "project", path: "C:/work/alpha" },
  ]);
  expect(segment("Groups and projects").getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("1 group, 1 project");
  await act(async () => segment("All projects").click());
  expect(onTargetsChange).toHaveBeenLastCalledWith([{ kind: "global" }]);
});

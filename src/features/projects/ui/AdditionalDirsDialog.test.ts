// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AdditionalDirsDialog } from "./AdditionalDirsDialog";
import { hideGroup, restoreHiddenGroup } from "../../group-lock/model/groupLock";
import { loadAdditionalDirs, saveAdditionalDirs } from "../model/additionalDirs";
import { saveProjectGroups } from "../model/projectGroups";

const leaf = "long-folder-name".repeat(12);
const folder = "/work/çok-uzun-proje-👩🏽‍💻/مساحة-العمل/" + leaf;
// A second folder with the same name is what makes the dialog print full paths.
const sibling = "/other/" + leaf;
const mocks = vi.hoisted(() => ({
  recents: [] as { path: string; openedAt: number }[],
  assignments: {} as Record<string, string>,
}));
vi.mock("../model/recents", async (original) => ({
  ...(await original<typeof import("../model/recents")>()),
  useRecents: () => mocks.recents,
}));
vi.mock("../model/projectGroups", async (original) => ({
  ...(await original<typeof import("../model/projectGroups")>()),
  useProjectGroupAssignments: () => mocks.assignments,
}));
vi.mock("../../../shared/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));

it("retains a permission on rejected revocation and exposes the full folder identity", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  expect(saveAdditionalDirs("/work/main", [folder, sibling])).toBe(true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let write: ReturnType<typeof vi.spyOn> | undefined;
  try {
    await act(async () =>
      root.render(
        createElement(AdditionalDirsDialog, {
          project: "/work/main",
          name: "Main",
          onClose: () => {},
        }),
      ),
    );
    const input = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(input.checked).toBe(true);
    expect(host.textContent).toContain(folder);
    const exactPath = [...host.querySelectorAll("span")].find(
      (node) => node.textContent === folder,
    );
    expect(exactPath?.getAttribute("data-wrap")).toBe("anywhere");
    write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    await act(async () => input.click());
    expect(input.checked).toBe(true);
    expect(loadAdditionalDirs("/work/main")).toEqual([folder, sibling]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save project changes",
    );
  } finally {
    write?.mockRestore();
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("does not offer a project of the group that a hidden group protects as well", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const paths = ["/work/main", "/work/open", "/work/secret"];
  mocks.recents = paths.map((path) => ({ path, openedAt: 1 }));
  mocks.assignments = Object.fromEntries(paths.map((path) => [path, "team"]));
  const known = { roots: [], members: ["/work/secret"], parents: [] };
  saveProjectGroups([{ id: "hidden", name: "Hidden", collapsed: false, elsewhere: { h: known } }]);
  await hideGroup("hidden");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(AdditionalDirsDialog, {
          project: "/work/main",
          name: "Main",
          onClose: () => {},
        }),
      ),
    );
    expect(host.textContent).toContain("open");
    expect(host.textContent).not.toContain("secret");
  } finally {
    await act(async () => root.unmount());
    await restoreHiddenGroup("hidden");
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

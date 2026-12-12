// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SearchableProjectPicker } from "./SearchableProjectPicker";
import { invoke } from "@tauri-apps/api/core";
import { useMachineReasons } from "../../connections/public/machineAvailability";

const machinesMock = vi.hoisted(() => ({
  machines: [] as { id: string; name: string; environmentId: string; endpoint: string }[],
}));
vi.mock("../../connections/public/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/connections")>()),
  useRemoteMachines: () => ({ machines: machinesMock.machines }),
}));
vi.mock("../../connections/public/machineAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/machineAvailability")>()),
  useMachineReasons: vi.fn(() => []),
}));
vi.mock("../hooks/useTabGroupLogos", () => ({ useTabGroupLogos: () => ({}) }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => null),
}));
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens the active project's context menu and restores search focus after nested interaction", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onProjectContextMenu = vi.fn();
  const render = (projectMenuActive: boolean) =>
    act(async () =>
      root.render(
        createElement(SearchableProjectPicker, {
          cwd: "/repo",
          recents: [{ path: "/repo", openedAt: 1 }],
          onSelectProject: vi.fn(),
          onProjectContextMenu,
          projectMenuActive,
        }),
      ),
    );
  await render(false);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
  );
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
  await act(async () =>
    search.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(onProjectContextMenu).toHaveBeenCalledWith(
    "/repo",
    expect.any(Number),
    expect.any(Number),
    search,
  );
  await render(true);
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(document.querySelector('[role="dialog"][aria-label="Project picker"]')).not.toBeNull();
  const elsewhere = document.createElement("button");
  document.body.append(elsewhere);
  elsewhere.focus();
  await render(false);
  expect(document.activeElement).toBe(search);
  elsewhere.remove();
});

it("lists every computer's projects in groups, this computer first, with readable paths", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  machinesMock.machines = ["studio", "laptop"].map((name) => ({
    id: `machine-${name}`,
    name,
    environmentId: `env-${name}`,
    endpoint: `http://${name}.invalid`,
  }));
  vi.mocked(useMachineReasons).mockImplementation((environments) =>
    environments.map((id) => (id === "env-laptop" ? "offline" : "")),
  );
  const onSelectProject = vi.fn();
  // The order the rail saved: the connected computers' projects come first.
  const recents = [
    "remote://env-laptop/srv/blog",
    "remote://env-studio/srv/shop",
    "remote://env-studio/srv/docs",
    "C:/work/app",
  ].map((path, index) => ({ path, openedAt: 10 - index }));
  await act(async () =>
    root.render(
      createElement(SearchableProjectPicker, {
        cwd: "remote://env-studio/srv/shop",
        recents,
        needsMachine: true,
        onSelectProject,
      }),
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
  );
  const listbox = document.querySelector('[role="listbox"]')!;
  const groups = () =>
    [...listbox.querySelectorAll('[role="group"]')].map((group) => [
      listbox.ownerDocument.getElementById(group.getAttribute("aria-labelledby")!)?.textContent,
      ...[...group.querySelectorAll('[role="option"]')].map((option) => option.textContent),
    ]);
  expect(groups().map(([heading]) => heading)).toEqual([
    "Current project",
    "This computer",
    "studio",
    "laptop · Offline",
  ]);
  expect(groups()[1]![1]).toContain("C:/work");
  expect(listbox.textContent).not.toContain("remote://");
  const option = (name: string) =>
    [...listbox.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(name),
    )!;
  expect(option("blog").getAttribute("aria-disabled")).toBe("true");
  await act(async () => option("blog").click());
  expect(onSelectProject).not.toHaveBeenCalled();
  // Search covers every computer, by its name too.
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      "studio",
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(2);
  await act(async () => option("docs").click());
  expect(onSelectProject).toHaveBeenCalledExactlyOnceWith("remote://env-studio/srv/docs");
});

it("keeps broad search results windowed and selects an offscreen project by path", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(32);
  const onSelectProject = vi.fn();
  const recents = Array.from({ length: 100 }, (_, index) => ({
    path: `/projects/${index < 60 ? "team" : "other"}/repo-${index}`,
    openedAt: 100 - index,
  }));
  vi.mocked(invoke).mockClear();
  const checkedLogos = () =>
    vi.mocked(invoke).mock.calls.filter(([command]) => command === "detect_project_logo");
  await act(async () =>
    root.render(
      createElement(SearchableProjectPicker, { cwd: recents[0]!.path, recents, onSelectProject }),
    ),
  );
  expect(checkedLogos()).toEqual([["detect_project_logo", { project: recents[0]!.path }]]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
  );
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, text);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const options = () => document.querySelectorAll<HTMLElement>('[role="option"]');
  expect(options().length).toBeLessThan(40);
  expect(options()[0]?.getAttribute("aria-setsize")).toBe("100");
  expect(checkedLogos().length).toBeLessThan(40);
  await type("/team/");
  expect(options().length).toBeLessThan(40);
  expect(options()[0]?.getAttribute("aria-setsize")).toBe("60");
  await type("OTHER/REPO-99");
  expect(options()).toHaveLength(1);
  expect(options()[0]!.textContent).toContain("repo-99");
  await act(async () =>
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(onSelectProject).toHaveBeenCalledExactlyOnceWith(recents[99]!.path);
});

it("follows the frosted popover surface, a fixed clamped width across scrolling, and a single monogram icon even with emoji titles", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 1280);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(36);
  const recents = [
    { path: "/projects/short/app", openedAt: 2 },
    { path: "/projects/deeply/nested/organization/workspace/very-long-repo-name", openedAt: 1 },
  ];
  localStorage.setItem(
    "bycoda:tab-group:labels",
    JSON.stringify({ "/projects/short/app": "📘 wallet-api-docs" }),
  );
  await act(async () =>
    root.render(
      createElement(SearchableProjectPicker, {
        cwd: recents[0]!.path,
        recents,
        onSelectProject: vi.fn(),
      }),
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
  );
  const dialog = document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Project picker"]',
  )!;
  const frame = dialog.parentElement!;
  expect(frame.querySelector(".popover-backdrop")).not.toBeNull();
  expect(frame.querySelector(".popover-solid")).toBeNull();
  expect(frame.style.width).toBe("420px");
  const firstRow = dialog.querySelector<HTMLElement>('[role="option"]')!;
  // Only one SVG monogram badge is rendered; the emoji stays intact in the project title.
  expect(firstRow.querySelectorAll("svg[data-project-monogram]")).toHaveLength(1);
  expect(firstRow.textContent).toContain("📘 wallet-api-docs");
});

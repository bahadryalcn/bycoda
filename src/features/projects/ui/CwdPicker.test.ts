// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CwdPicker } from "./CwdPicker";
vi.mock("../../../shared/ui/Popover", async () => ({
  ...(await vi.importActual<typeof import("../../../shared/ui/Popover")>(
    "../../../shared/ui/Popover",
  )),
  Popover: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));
it("names a project on another machine by its folder there", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(CwdPicker, {
          cwd: "remote://shop-host/home/me/repo",
          recents: [],
          onCwdChange: vi.fn(),
        }),
      ),
    );
    const trigger = host.querySelector('[aria-haspopup="menu"]')!;
    expect(trigger.getAttribute("aria-label")).toBe("Project ~/repo");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("searches beyond the recent preview by path, chooses the filtered keyboard target, and retains new-terminal action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onCwdChange = vi.fn(),
    onNewTerminal = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(CwdPicker, {
          cwd: "/work/current",
          recents: Array.from({ length: 8 }, (_, i) => ({
            path: `/work/project${i}`,
            lastOpened: i,
          })),
          onCwdChange,
          onNewTerminal,
        }),
      ),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click());
    const search = host.querySelector<HTMLInputElement>('[aria-label="Search projects"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "project7",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("project7");
    expect(host.textContent).not.toContain("project0");
    await act(async () =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(onCwdChange).toHaveBeenCalledWith("/work/project7");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click());
    expect(host.querySelector<HTMLInputElement>('[aria-label="Search projects"]')?.value).toBe("");
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>("button")]
        .find((node) => node.textContent?.includes("New terminal"))!
        .click(),
    );
    expect(onNewTerminal).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  { cwd: "/work/current", offered: true },
  { cwd: "~", offered: false },
])("offers No project in $cwd: $offered", async ({ cwd, offered }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSelectNoProject = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(CwdPicker, {
          cwd,
          recents: [{ path: "/work/shop", openedAt: 1 }],
          onCwdChange: () => {},
          onSelectNoProject,
        }),
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    await act(async () => trigger.click());
    const row = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node !== trigger && node.textContent?.includes("No project"),
    );
    expect(!!row).toBe(offered);
    if (row) await act(async () => row.click());
    expect(onSelectNoProject).toHaveBeenCalledTimes(offered ? 1 : 0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("shows the folder name in compact mode while keeping the full path accessible", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(CwdPicker, {
          cwd: "/work/my_projects/monocode",
          recents: [],
          compact: true,
          onCwdChange: vi.fn(),
        }),
      ),
    );
    const trigger = host.querySelector('[aria-haspopup="menu"]')!;
    expect(trigger.textContent).toBe("monocode");
    expect(trigger.getAttribute("aria-label")).toBe("Project /work/my_projects/monocode");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

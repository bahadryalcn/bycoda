// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderPicker } from "./FolderPicker";
import { openFolderPicker } from "./openFolderPicker";

const fs = vi.hoisted(() => ({
  homeDir: vi.fn(),
  listDir: vi.fn(),
  listWindowsDrives: vi.fn(),
  statFiles: vi.fn(),
  createPath: vi.fn(),
  openPathWithDefaultApp: vi.fn(),
  pickNativeFolders: vi.fn(),
}));
vi.mock("../../../platform/tauri/fs", () => fs);
// These scenarios use Windows drives and paths on every CI runner.
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  IS_MAC: false,
  IS_WIN: true,
  IS_LINUX: false,
}));
vi.mock("../../../shared/ui/Modal", () => ({
  Modal: ({ children, onClose }: { children: React.ReactNode; onClose: () => void }) =>
    createElement(
      "div",
      null,
      createElement("button", { onClick: onClose, "aria-label": "Close" }, "Close"),
      children,
    ),
}));

let container: HTMLDivElement;
let root: Root;
const onPick = vi.fn();
const onClose = vi.fn();
const folders = [
  {
    name: "Projects",
    path: "C:/Users/me/Projects",
    isDir: true,
    ignored: false,
  },
  { name: "Notes", path: "C:/Users/me/Notes", isDir: true, ignored: true },
  {
    name: "file.txt",
    path: "C:/Users/me/file.txt",
    isDir: false,
    ignored: false,
  },
];

it("shows Windows drives directly and navigates to the selected drive", async () => {
  await act(async () =>
    root.render(createElement(FolderPicker, { title: "Open", multiple: false, onPick, onClose })),
  );
  const drive = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === "G:/",
  )!;
  expect(drive).toBeTruthy();
  await act(async () => drive.click());
  expect(fs.listDir).toHaveBeenCalledWith("G:/");
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  fs.homeDir.mockResolvedValue("C:/Users/me");
  fs.listWindowsDrives.mockResolvedValue(["C:/", "G:/"]);
  fs.statFiles.mockResolvedValue([
    { path: "C:/", isDir: true },
    { path: "G:/", isDir: true },
  ]);
  fs.listDir.mockImplementation(async (path) => (path === "C:/Users/me" ? folders : []));
  fs.createPath.mockResolvedValue("C:/Users/me/New project");
  fs.openPathWithDefaultApp.mockResolvedValue(undefined);
  fs.pickNativeFolders.mockResolvedValue([]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function render(multiple = false) {
  await act(async () => {
    root.render(
      createElement(FolderPicker, {
        title: "Open projects",
        multiple,
        onPick,
        onClose,
      }),
    );
  });
}
function button(label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === label,
  )!;
}
function option(label: string) {
  return [...container.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === label,
  )!;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function key(key: string, extra: KeyboardEventInit = {}) {
  await act(async () =>
    container
      .querySelector('[role="listbox"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, ...extra })),
  );
}
function type(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("project folder browser", () => {
  it("keeps hover from changing the keyboard target or scrolling the list", async () => {
    await render();
    const list = container.querySelector('[role="listbox"]')!;
    const target = list.getAttribute("aria-activedescendant");
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView);
    scroll.mockClear();
    const notes = option("Notes");
    await act(async () => {
      notes.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(list.getAttribute("aria-activedescendant")).toBe(target);
    expect(scroll).not.toHaveBeenCalled();
    await key("ArrowDown");
    expect(list.getAttribute("aria-activedescendant")).toBe("folder-picker-1");
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    await key("Enter");
    expect(fs.listDir).toHaveBeenLastCalledWith("C:/Users/me/Notes");
  });

  it("filters growing folder lists without losing selected paths and opens the filtered keyboard target", async () => {
    // The filter field appears once the listing is long enough to need it.
    const many = Array.from({ length: 14 }, (_, index) => ({
      name: `Extra ${index}`,
      path: `C:/Users/me/Extra ${index}`,
      isDir: true,
      ignored: false,
    }));
    fs.listDir.mockImplementation(async (path) =>
      path === "C:/Users/me" ? [...folders, ...many] : [],
    );
    await render(true);
    await act(async () =>
      option("Projects").querySelector<HTMLElement>("[data-folder-toggle]")!.click(),
    );
    type("Search folders", "note");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(container.querySelector('[role="option"]')?.textContent).toContain("Notes");
    await key("Enter");
    expect(fs.listDir).toHaveBeenLastCalledWith("C:/Users/me/Notes");
    // The query resets in the new folder; its short listing needs no filter field again.
    expect(container.querySelector('[aria-label="Search folders"]')).toBeNull();
    await click("Add (1)");
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me/Projects"]);
  });
  it("lists folders including ignored ones, navigates with keys and adds the current directory", async () => {
    await render();
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(container.textContent).not.toContain("file.txt");
    await key("Enter");
    expect(fs.listDir).toHaveBeenLastCalledWith("C:/Users/me/Projects");
    await key("Backspace");
    expect(fs.listDir).toHaveBeenLastCalledWith("C:/Users/me");
    await key("Enter", { ctrlKey: true });
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me"]);
    const list = container.querySelector('[role="listbox"]')!;
    const descriptionId = list.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    const description = document.getElementById(descriptionId!);
    expect(
      [...description!.querySelectorAll('[role="listitem"]')].map((node) => node.textContent),
    ).toEqual(["↑ ↓ Navigate", "Enter Open folder", "Backspace Parent folder", "Esc Close"]);
    expect(description?.classList.contains("sr-only")).toBe(true);
    expect(list.hasAttribute("aria-description")).toBe(false);
  });

  it("opens the current folder itself in the file manager", async () => {
    await render();
    const reveal = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
      item.textContent?.startsWith("Open in"),
    )!;
    await act(async () => reveal.click());
    expect(fs.openPathWithDefaultApp).toHaveBeenCalledWith("C:/Users/me");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("creates a named folder, enters it and allows adding it", async () => {
    await render();
    await click("New folder");
    type("New folder name", "New project");
    await act(async () =>
      container
        .querySelector('[aria-label="New folder name"]')!
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(fs.createPath).toHaveBeenCalledWith("C:/Users/me", "New project", true);
    await click("Add");
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me/New project"]);
  });

  it("preserves multiple selected folders across navigation", async () => {
    await render(true);
    await key(" ");
    await key("ArrowDown");
    await key(" ");
    await key("Enter");
    await click("Add (2)");
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me/Projects", "C:/Users/me/Notes"]);
  });

  it("opens a clicked folder without selecting it in a multi-select list", async () => {
    await render(true);
    await act(async () => option("Projects").click());
    expect(fs.listDir).toHaveBeenLastCalledWith("C:/Users/me/Projects");
    expect(button("Add")).toBeTruthy();
    expect(container.querySelector('[aria-label="Selected"]')).toBeNull();
  });

  it("lists chosen folders below the list and removes them there", async () => {
    await render(true);
    await act(async () =>
      option("Projects").querySelector<HTMLElement>("[data-folder-toggle]")!.click(),
    );
    await act(async () =>
      option("Notes").querySelector<HTMLElement>("[data-folder-toggle]")!.click(),
    );
    expect(option("Projects").getAttribute("aria-selected")).toBe("true");
    const tray = container.querySelector('[aria-label="Selected"]')!;
    expect([...tray.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "Projects",
      "Notes",
    ]);
    await act(async () =>
      tray.querySelector<HTMLButtonElement>('[aria-label="Remove Projects"]')!.click(),
    );
    expect(option("Projects").getAttribute("aria-selected")).toBe("false");
    await click("Clear selection");
    expect(container.querySelector('[aria-label="Selected"]')).toBeNull();
    await click("Add");
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me"]);
  });

  const isBlocked = (el: HTMLElement) =>
    (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";

  it("prevents adding a directory whose listing failed and supports recovery", async () => {
    fs.listDir.mockRejectedValueOnce(new Error("Access denied"));
    await render();
    expect(isBlocked(button("Add"))).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Access denied");
    await click("Try again");
    expect(isBlocked(button("Add"))).toBe(false);
  });

  it("retries failed home discovery instead of refreshing an unknown directory", async () => {
    fs.homeDir.mockRejectedValueOnce(new Error("Home unavailable"));
    await render();
    expect(isBlocked(button("Add"))).toBe(true);
    expect(fs.listDir).not.toHaveBeenCalled();
    await click("Try again");
    expect(fs.homeDir).toHaveBeenCalledTimes(2);
    expect(fs.listDir).toHaveBeenCalledWith("C:/Users/me");
    expect(button("Add").disabled).toBe(false);
  });

  it("reports creation errors and rejects nested folder names", async () => {
    await render();
    await click("New folder");
    type("New folder name", "../escape");
    await act(async () =>
      container
        .querySelector('[aria-label="New folder name"]')!
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(fs.createPath).not.toHaveBeenCalled();
    type("New folder name", "Existing");
    fs.createPath.mockRejectedValueOnce(new Error("Already exists"));
    await act(async () =>
      container
        .querySelector('[aria-label="New folder name"]')!
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Already exists");
    expect(onPick).not.toHaveBeenCalled();
    expect(button("Try again")).toBeUndefined();
    expect(container.querySelector<HTMLInputElement>('[aria-label="New folder name"]')?.value).toBe(
      "Existing",
    );
  });

  it("keeps the system picker available for drives and network folders", async () => {
    fs.pickNativeFolders.mockResolvedValueOnce(["D:/Work"]);
    await render(true);
    await click("Browse…");
    expect(fs.pickNativeFolders).toHaveBeenCalledWith("Open projects", true);
    expect(onPick).toHaveBeenCalledWith(["D:/Work"]);
  });

  it("ignores a stale directory response after navigating elsewhere", async () => {
    let resolveOld!: (items: typeof folders) => void;
    fs.listDir.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    await render();
    type("Folder path", "D:/Work");
    await act(async () =>
      container
        .querySelector('[aria-label="Folder path"]')!
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await act(async () => resolveOld(folders));
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);
    await click("Add");
    expect(onPick).toHaveBeenCalledWith(["D:/Work"]);
  });

  // A path typed into the field but not submitted with Enter must never be replaced by the folder
  // that happens to be listed (the home folder on first open): Add takes what the user typed.
  it("adds the typed path, not the listed folder, when Add is used without pressing Enter", async () => {
    await render();
    type("Folder path", "C:/Users/me/Projects");
    await click("Add");
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me/Projects"]);
  });

  it("adds the typed path on Mod+Enter and expands a leading ~", async () => {
    await render();
    type("Folder path", "~/Projects");
    await act(async () =>
      container
        .querySelector('[aria-label="Folder path"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "Enter", ctrlKey: true }),
        ),
    );
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me/Projects"]);
  });

  it("opens a typed path that cannot be listed for review instead of adding any folder", async () => {
    await render();
    fs.listDir.mockImplementation(async (path) => {
      if (path === "C:/Users/me/Missing") throw new Error("No such folder");
      return path === "C:/Users/me" ? folders : [];
    });
    type("Folder path", "C:/Users/me/Missing");
    await click("Add");
    expect(onPick).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("No such folder");
    expect(isBlocked(button("Add"))).toBe(true);
  });

  it("keeps the chosen folders when a typed path is added", async () => {
    await render(true);
    await act(async () =>
      option("Notes").querySelector<HTMLElement>("[data-folder-toggle]")!.click(),
    );
    type("Folder path", "C:/Users/me/Projects");
    await click("Add (1)");
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me/Notes", "C:/Users/me/Projects"]);
  });

  it("adds the listed folder when the typed text only repeats it", async () => {
    await render();
    type("Folder path", "C:/Users/me/");
    fs.listDir.mockClear();
    await click("Add");
    expect(fs.listDir).not.toHaveBeenCalled();
    expect(onPick).toHaveBeenCalledWith(["C:/Users/me"]);
  });

  it("cleans up an imperative picker and resolves cancellation", async () => {
    let result!: Promise<string[]>;
    const before = document.body.children.length;
    await act(async () => {
      result = openFolderPicker({ title: "Add folders", multiple: true });
    });
    const closeButtons = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Close"]')];
    const close = closeButtons[closeButtons.length - 1]!;
    await act(async () => close.click());
    expect(await result).toEqual([]);
    expect(document.body.children.length).toBe(before);
  });

  it("keeps the previous listing visible while the next one loads", async () => {
    await render();
    let resolveNext!: (items: typeof folders) => void;
    fs.listDir.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNext = resolve;
        }),
    );
    await act(async () => option("Notes").click());
    const list = container.querySelector('[role="listbox"]')!;
    expect(list.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(list.textContent).not.toContain("Loading folders");
    // The status line waits a short delay before it shows (LoadingText), so poll for it.
    await vi.waitFor(() => expect(container.textContent).toContain("Loading folders"));
    await act(async () => resolveNext([]));
    expect(list.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(container.textContent).toContain("No subfolders");
  });

  it("keeps folder options free of nested interactive controls", async () => {
    await render(true);
    const items = [...container.querySelectorAll('[role="option"]')];
    expect(items).toHaveLength(2);
    for (const item of items) expect(item.querySelector("button, input")).toBeNull();
  });

  it("mounts only a window of a long folder listing", async () => {
    // happy-dom has no layout: give the list a viewport and each row a height so the window measures.
    const sized = (element: HTMLElement) => (element.getAttribute("role") === "listbox" ? 320 : 32);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return sized(this);
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return sized(this);
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return new DOMRect(0, 0, 280, sized(this));
    });
    fs.listDir.mockImplementation(async (path) =>
      path === "C:/Users/me"
        ? Array.from({ length: 500 }, (_, index) => ({
            name: `Folder ${index}`,
            path: `C:/Users/me/Folder ${index}`,
            isDir: true,
            ignored: false,
          }))
        : [],
    );
    await render();
    const items = container.querySelectorAll('[role="option"]');
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThan(500);
    expect(items[0]?.getAttribute("aria-setsize")).toBe("500");
  });
});

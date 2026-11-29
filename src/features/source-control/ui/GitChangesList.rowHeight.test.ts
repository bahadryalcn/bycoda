// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitChangedFile } from "../../../platform/tauri/fs";
import { ChangeList } from "./GitChangesList";

let container: HTMLDivElement;
let root: Root;
let notify: Array<() => void>;

beforeEach(() => {
  notify = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notify.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["list", ["0.5rem"]],
  ["tree", ["calc(0.5rem + 0 * 0.75rem)", "20px"]],
] as const)(
  "preserves the original root-font scaling of %s row indentation",
  async (view, expected) => {
    const file = {
      path: "/repo/src/a.ts",
      relative: "src/a.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      staged: false,
      unstaged: true,
    } as GitChangedFile;
    await act(async () =>
      root.render(
        createElement(
          "ul",
          null,
          createElement(ChangeList, {
            files: [file],
            view,
            kind: "unstaged",
            busy: null,
            onOpenFile: vi.fn(),
            onAction: vi.fn(),
            onFolderAction: vi.fn(),
          }),
        ),
      ),
    );
    const insets = [...container.querySelectorAll<HTMLElement>('[role="row"]')]
      .map((row) => row.style.getPropertyValue("--control-padding-start"))
      .filter(Boolean);
    expect(insets).toEqual(expected);
  },
);

const manyFiles = (count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      ({
        path: `/repo/file-${index}.ts`,
        relative: `file-${index}.ts`,
        status: "modified",
        additions: 1,
        deletions: 0,
        staged: false,
        unstaged: true,
      }) as GitChangedFile,
  );

/** Mounts the list inside a scroll container between two sibling sections. */
async function mountScrolled(files: GitChangedFile[]) {
  container.style.overflowY = "auto";
  const before = document.createElement("section");
  const after = document.createElement("section");
  const list = document.createElement("ul");
  container.append(before, list, after);
  const listRoot = createRoot(list);
  await act(async () =>
    listRoot.render(
      createElement(ChangeList, {
        files,
        view: "list",
        kind: "unstaged",
        busy: null,
        onOpenFile: vi.fn(),
        onAction: vi.fn(),
        onFolderAction: vi.fn(),
      }),
    ),
  );
  return { before, after, list, unmount: () => act(async () => listRoot.unmount()) };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

it("probes the row height on mount and density changes, not on a plain resize or modality", async () => {
  const appended = vi.spyOn(HTMLElement.prototype, "appendChild");
  const probes = () =>
    appended.mock.calls.filter(
      ([node]) =>
        node instanceof HTMLElement && node.style.cssText.includes("--ui-control-height-compact"),
    ).length;
  const mounted = await mountScrolled(manyFiles(100));
  const atMount = probes();
  expect(atMount).toBeGreaterThan(0);

  act(() => notify.forEach((callback) => callback()));
  expect(probes()).toBe(atMount);

  // Pointer and keyboard input flip this root attribute constantly; it never sizes a row.
  await act(async () => {
    document.documentElement.dataset.inputModality = "keyboard";
    await settle();
  });
  expect(probes()).toBe(atMount);

  await act(async () => {
    document.documentElement.dataset.controlDensity = "comfortable";
    await settle();
  });
  expect(probes()).toBeGreaterThan(atMount);
  delete document.documentElement.dataset.controlDensity;
  delete document.documentElement.dataset.inputModality;
  await mounted.unmount();
});

it("measures nothing while every row is rendered", async () => {
  const appended = vi.spyOn(HTMLElement.prototype, "appendChild");
  const observed = vi.spyOn(MutationObserver.prototype, "observe");
  const mounted = await mountScrolled(manyFiles(3));
  expect(notify).toEqual([]);
  expect(observed).not.toHaveBeenCalled();
  expect(
    appended.mock.calls.some(
      ([node]) =>
        node instanceof HTMLElement && node.style.cssText.includes("--ui-control-height-compact"),
    ),
  ).toBe(false);
  await mounted.unmount();
});

it("observes only what can move a virtualized list inside its scroll container", async () => {
  const observed: Element[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(element: Element) {
        observed.push(element);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  // A pane beside the scroll container cannot move the list inside it.
  const beside = document.createElement("aside");
  document.body.prepend(beside);
  const mounted = await mountScrolled(manyFiles(100));
  expect(observed).toContain(mounted.before);
  expect(observed).toContain(mounted.list);
  expect(observed).not.toContain(mounted.after);
  expect(observed).not.toContain(beside);
  expect(observed).not.toContain(document.body);
  await mounted.unmount();
  beside.remove();
});

it("keeps path range selection and focused-row keyboard admission through the list root", async () => {
  const files = ["a.ts", "b.ts", "c.ts"].map(
    (name) =>
      ({
        path: `/repo/${name}`,
        relative: name,
        status: "modified",
        additions: 1,
        deletions: 0,
        staged: false,
        unstaged: true,
      }) as GitChangedFile,
  );
  const onOpenFile = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        "ul",
        null,
        createElement(ChangeList, {
          files,
          view: "list",
          kind: "unstaged",
          busy: null,
          onOpenFile,
          onAction: vi.fn(),
          onFolderAction: vi.fn(),
        }),
      ),
    ),
  );
  const list = container.querySelector('[role="grid"]')!;
  const a = list.querySelector<HTMLButtonElement>('[data-git-file="/repo/a.ts"]')!;
  await act(async () => a.click());
  await act(async () =>
    a.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  const selected = () =>
    [...list.querySelectorAll<HTMLElement>('[role="row"][aria-selected="true"]')].map(
      (row) => row.querySelector<HTMLElement>("[data-git-file]")!.dataset.gitFile,
    );
  expect(selected()).toEqual(["/repo/a.ts", "/repo/b.ts"]);
  const b = list.querySelector<HTMLButtonElement>('[data-git-file="/repo/b.ts"]')!;
  expect(document.activeElement).toBe(b);
  await act(async () =>
    b.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(selected()).toEqual(files.map((f) => f.path));
  await act(async () =>
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(selected()).toEqual(["/repo/b.ts"]);
  onOpenFile.mockClear();
  await act(async () =>
    b.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  expect(onOpenFile).toHaveBeenCalledWith("/repo/b.ts", "unstaged", true);
});

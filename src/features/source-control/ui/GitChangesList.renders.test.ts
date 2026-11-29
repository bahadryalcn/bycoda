// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitChangedFile } from "../../../platform/tauri/fs";

const renders = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("../../files/public/FileTypeIcon", () => ({
  FileTypeIcon: ({ name }: { name: string }) => {
    renders.names.push(name);
    return null;
  },
}));

import { ChangeList } from "./GitChangesList";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  renders.names = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const file = (relative: string, additions = 1): GitChangedFile => ({
  path: `/repo/${relative}`,
  relative,
  status: "modified",
  additions,
  deletions: 0,
  staged: false,
  unstaged: true,
});

const render = (files: GitChangedFile[], view: "list" | "tree") =>
  act(async () =>
    root.render(
      createElement(
        "ul",
        null,
        // Fresh callbacks on every render, as the panel passes them.
        createElement(ChangeList, {
          files,
          view,
          kind: "unstaged",
          busy: null,
          onOpenFile: vi.fn(),
          onAction: vi.fn(),
          onSelectionAction: vi.fn(),
          onFolderAction: vi.fn(),
        }),
      ),
    ),
  );

// The selection context carried the selected paths, so every click re-rendered every row.
it("re-renders only the rows whose selection changed on a click", async () => {
  const files = Array.from({ length: 20 }, (_, index) => file(`file-${index}.ts`));
  await render(files, "list");
  const click = (path: string) =>
    act(async () =>
      container.querySelector<HTMLButtonElement>(`[data-git-file="${path}"]`)!.click(),
    );

  renders.names = [];
  await click("/repo/file-0.ts");
  expect(renders.names).toEqual(["file-0.ts"]);

  renders.names = [];
  await click("/repo/file-1.ts");
  expect([...renders.names].sort()).toEqual(["file-0.ts", "file-1.ts"]);
  const selected = [...container.querySelectorAll('[role="row"][aria-selected="true"]')].map(
    (row) => row.getAttribute("data-git-row"),
  );
  expect(selected).toEqual(["/repo/file-1.ts"]);
});

// Folder rows took the panel's fresh callbacks and every new tree's folder objects.
it("keeps folder and file rows when the panel re-renders or one file changes", async () => {
  const a = file("src/a.ts");
  const b = file("src/b.ts");
  await render([a, b], "tree");
  expect(renders.names).toContain("src");

  renders.names = [];
  await render([a, b], "tree");
  expect(renders.names).toEqual([]);

  await render([a, file("src/b.ts", 5)], "tree");
  expect(renders.names).toEqual(["b.ts"]);
});

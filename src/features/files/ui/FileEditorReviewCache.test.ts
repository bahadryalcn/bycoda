// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import type * as TauriCore from "@tauri-apps/api/core";
import { Storage } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Fs from "../../../platform/tauri/fs";
import { FileEditor } from "./FileEditor";

const bridge = vi.hoisted(() => ({
  invoke: (_command: string, _args?: Record<string, unknown>): unknown => undefined,
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof TauriCore>()),
  invoke: async (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args),
}));
// This window has no `.git` watcher; the cache keeps diffs only for a watched checkout.
vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof Fs>()),
  isGitWatched: () => true,
}));

const CWD = "/repo";
const PATH = `${CWD}/notes.txt`;

describe("reopening a review tab", () => {
  let root: Root;
  let container: HTMLDivElement;
  let calls: string[];
  let indexOid: string;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Storage();
    storage.setItem("bycoda.diffLayout", "split");
    storage.setItem("bycoda.formatOnSave", "0");
    vi.stubGlobal("localStorage", storage);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    calls = [];
    indexOid = "i1";
    bridge.invoke = (command) => {
      calls.push(command);
      if (command === "read_text_file") return { text: "one\ntwo\n", mtimeMs: 100 };
      if (command === "stat_files") return [{ path: PATH, mtimeMs: 100, isDir: false }];
      if (command === "git_diff_files")
        return { files: [{ relative: "notes.txt", staged: false, unstaged: true, indexOid }] };
      if (command === "git_file_diff")
        return {
          original: indexOid === "i1" ? "one\n" : "zero\n",
          current: "one\ntwo\n",
          binary: false,
          tooLarge: false,
          originalOid: indexOid,
          worktreeMtimeMs: 100,
        };
      return undefined;
    };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  /** Opens the review and records every editor built inside the container. */
  async function open() {
    const built: string[] = [];
    const seen = new Set<HTMLElement>();
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          for (const editor of [node, ...node.querySelectorAll<HTMLElement>(".cm-editor")])
            if (editor.classList.contains("cm-editor") && !seen.has(editor) && seen.add(editor))
              built.push(editor.closest(".cm-mergeView") ? "merge" : "plain");
        }
    });
    observer.observe(container, { childList: true, subtree: true });
    await act(async () =>
      root.render(
        createElement(FileEditor, {
          path: PATH,
          cwd: CWD,
          active: true,
          showDiff: true,
          changeKind: "unstaged",
          onDirtyChange: () => {},
        }),
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector(".cm-merge-b")).not.toBeNull();
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    observer.disconnect();
    return built;
  }
  const before = () =>
    EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-merge-a")!)!;

  it("shows the kept diff at once, checks it against Git, and reads it again once Git changed", async () => {
    expect(await open()).toEqual(["merge", "merge"]);
    expect(calls.filter((name) => name === "git_file_diff")).toHaveLength(1);
    await act(async () => root.render(null));

    calls = [];
    const built = await open();
    // Built straight into the pair, once, from the kept diff; the listing confirmed its blob.
    expect(built).toEqual(["merge", "merge"]);
    expect(calls).toContain("git_diff_files");
    expect(calls).not.toContain("git_file_diff");
    expect(before().state.doc.toString()).toBe("one\n");
    await act(async () => root.render(null));

    // The index moved while the tab was away: the listing names another blob.
    indexOid = "i2";
    calls = [];
    await open();
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(before().state.doc.toString()).toBe("zero\n");
    });
    expect(calls).toContain("git_file_diff");
  });
});

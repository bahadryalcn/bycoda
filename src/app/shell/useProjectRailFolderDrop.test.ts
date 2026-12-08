// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_PROJECT_PATH_EVENT } from "../../features/projects/model/contributeFlow";
import { resolveDroppedProjectFolders, useProjectRailFolderDrop } from "./useProjectRailFolderDrop";

const nativeDrop = {
  handler: null as
    | ((event: {
        payload:
          | { type: "enter" | "over"; position: { x: number; y: number }; paths?: string[] }
          | { type: "leave" }
          | { type: "drop"; position: { x: number; y: number }; paths: string[] };
      }) => void)
    | null,
};

const isLocalDirectoryMock = vi.fn(async (_path: string) => false);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: NonNullable<typeof nativeDrop.handler>) => {
      nativeDrop.handler = handler;
      return () => {
        nativeDrop.handler = null;
      };
    },
  }),
}));
vi.mock("../../platform/tauri/fs", () => ({
  isLocalDirectory: (path: string) => isLocalDirectoryMock(path),
}));

describe("resolveDroppedProjectFolders", () => {
  it("keeps unique valid local project folders and ignores files, drive roots and relative paths", async () => {
    const dirs = new Set(["G:/work/app", "G:/", "G:/work/web"]);
    const result = await resolveDroppedProjectFolders(
      [
        "G:/work/app",
        "g:\\work\\app\\",
        "G:/work/readme.md",
        "G:/",
        "relative/path",
        "G:/work/web",
      ],
      async (path) => dirs.has(path.replace(/\\/g, "/").replace(/\/$/, "") || path),
    );
    expect(result.folders).toEqual(["G:/work/app", "G:/work/web"]);
    expect(result.hadIgnored).toBe(true);
  });
});

describe("useProjectRailFolderDrop", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    nativeDrop.handler = null;
    isLocalDirectoryMock.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  function Harness() {
    const ref = useRef<HTMLElement | null>(null);
    useProjectRailFolderDrop({ railRef: ref, enabled: true });
    return createElement("nav", { ref, "data-side-pane": "rail" }, "rail");
  }

  it("opens dropped folders over the rail via OPEN_PROJECT_PATH_EVENT", async () => {
    await act(async () => root.render(createElement(Harness)));
    const rail = host.querySelector<HTMLElement>('[data-side-pane="rail"]')!;
    const elementFromPoint = vi.spyOn(document, "elementFromPoint").mockReturnValue(rail);
    isLocalDirectoryMock.mockImplementation(async (path) => path === "G:/work/demo");
    const opened = vi.fn();
    window.addEventListener(OPEN_PROJECT_PATH_EVENT, opened);
    try {
      await act(async () => {
        nativeDrop.handler?.({
          payload: {
            type: "drop",
            position: { x: 20, y: 20 },
            paths: ["G:/work/demo", "G:/work/file.txt"],
          },
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(opened).toHaveBeenCalledTimes(1);
      expect((opened.mock.calls[0][0] as CustomEvent<{ paths: string[] }>).detail).toEqual({
        paths: ["G:/work/demo"],
      });
    } finally {
      window.removeEventListener(OPEN_PROJECT_PATH_EVENT, opened);
      elementFromPoint.mockRestore();
    }
  });
});

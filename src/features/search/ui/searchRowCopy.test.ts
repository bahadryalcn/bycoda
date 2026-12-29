// @vitest-environment happy-dom
import { convertFileSrc } from "@tauri-apps/api/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { projectKey } from "../../../shared/lib/paths";
import { saveTabGroupLogo } from "../../workspace/model/tabGroups";
import { rowCopy } from "./searchRowCopy";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
  invoke: vi.fn(async () => null),
}));

const localPath = "C:/workspace/project";
const remotePath = "remote://machine/home/project";
const icon = (path: string) =>
  rowCopy({ id: path, kind: "project", name: "project", path, score: 1, positions: [] }, "", {})
    .icon;

it("loads only a configured logo and uses a folder for project directory paths", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const logo = "C:/AppData/bycoda/project-logos/custom.png";
  try {
    await act(async () => root.render(icon(localPath)));
    expect(container.querySelector("img")).toBeNull();
    await act(async () => root.render(icon(remotePath)));
    expect(container.querySelector("img")).toBeNull();
    expect(convertFileSrc).not.toHaveBeenCalled();

    saveTabGroupLogo(projectKey(localPath), logo);
    await act(async () => root.render(icon(localPath)));
    expect(convertFileSrc).toHaveBeenCalledWith(logo);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("custom.png");
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("highlights separated message tokens at Host positions through terminalText", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const copy = rowCopy(
      {
        id: "message:s1:b1",
        kind: "message",
        sessionId: "s1",
        cwd: localPath,
        harness: "claude",
        title: "Search",
        updatedAt: 1,
        blockId: "b1",
        role: "assistant",
        preview: "\u001b[31malpha\u001b[0m middle beta",
        positions: [5, 6, 7, 8, 9, 22, 23, 24, 25],
        score: 16,
      },
      "alpha beta",
      {},
    );
    await act(async () => root.render(copy.preview));
    const matches = [...container.querySelectorAll("[data-match]")].map((node) => node.textContent);
    expect(matches).toEqual(["alpha", "beta"]);
    expect(container.textContent).toBe("alpha middle beta");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

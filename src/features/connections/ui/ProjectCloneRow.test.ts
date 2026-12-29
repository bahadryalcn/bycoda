// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cancelProjectClone,
  dismissProjectClone,
  retryProjectClone,
  useProjectClones,
  type ProjectClone,
} from "../model/projectClones";
import { ProjectCloneRail, ProjectCloneRow, ProjectCloneStrip } from "./ProjectCloneRow";

vi.mock("../model/projectClones", () => ({
  cancelProjectClone: vi.fn(async () => {}),
  retryProjectClone: vi.fn(),
  dismissProjectClone: vi.fn(),
  useProjectClones: vi.fn(),
  useProjectCloneFor: (id: string) => useProjectClones().find((row) => row.sessionId === id),
}));

const clone: ProjectClone = {
  id: "job",
  sessionId: "draft",
  name: "app",
  target: { label: "Office" },
  state: "running",
  phase: "Receiving objects",
  percent: 38,
  receivedBytes: 81 * 1024 ** 2,
  bytesPerSecond: 13 * 1024 ** 2,
};

let root: Root;
let container: HTMLElement;
let editor: HTMLTextAreaElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  editor = document.createElement("textarea");
  document.body.append(editor, container);
  editor.focus();
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  editor.remove();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.includes(name))!;

it("renders progress only under a visible draft, preserves editor focus and transfers to the rail", async () => {
  vi.mocked(useProjectClones).mockReturnValue([clone]);
  const render = (visible: boolean) =>
    act(async () =>
      root.render([
        createElement(ProjectCloneRail, { key: "rail" }),
        visible &&
          createElement(ProjectCloneStrip, {
            key: "strip",
            sessionId: "draft",
            onReturnFocus: () => editor.focus(),
          }),
      ]),
    );
  await render(true);
  expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
  expect(container.textContent).toContain("Cloning app on Office");
  expect(container.textContent).toContain("38% · 81 MB · 13 MB/s");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(document.activeElement).toBe(editor);
  button("Cancel").focus();
  await act(async () => button("Cancel").click());
  expect(cancelProjectClone).toHaveBeenCalledWith("job");
  expect(document.activeElement).toBe(editor);
  await render(false);
  expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
  expect(document.activeElement).toBe(editor);
});

it("shows recovery for repository access and keeps technical details behind Details", async () => {
  const failed: ProjectClone = {
    ...clone,
    state: "failed",
    error: { code: "access", message: "Permission denied (publickey)" },
  };
  await act(async () => root.render(createElement(ProjectCloneRow, { clone: failed })));
  expect(container.textContent).toContain("SSH and HTTPS");
  expect(container.textContent).toContain("The selected computer");
  expect(document.body.textContent).not.toContain("Permission denied");
  await act(async () => button("Details").click());
  expect(document.body.textContent).toContain("Permission denied");
  await act(async () => button("Retry").click());
  await act(async () => button("Dismiss").click());
  expect(retryProjectClone).toHaveBeenCalledWith("job");
  expect(dismissProjectClone).toHaveBeenCalledWith("job");
});

it("gives actionable dismiss-and-reopen recovery instructions in both strip and rail placements", async () => {
  const failed: ProjectClone = {
    ...clone,
    state: "failed",
    error: { code: "exists", message: "/work/app already exists" },
  };
  for (const compact of [false, true]) {
    await act(async () => root.render(createElement(ProjectCloneRow, { clone: failed, compact })));
    expect(container.textContent).toContain(
      "The destination folder already exists. Dismiss this row and add the project again to choose another folder or use Locate folder.",
    );
    expect(container.textContent).not.toContain("/work/app");
    expect(button("Dismiss")).toBeDefined();
  }
  await act(async () => button("Details").click());
  expect(document.body.textContent).toContain("/work/app");
});

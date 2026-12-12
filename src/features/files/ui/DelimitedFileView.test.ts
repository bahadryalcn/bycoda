// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DelimitedFileView } from "./DelimitedFileView";

vi.mock("./DocumentView", () => ({ DocumentView: () => "table" }));
vi.mock("./FileEditor", () => ({
  FileEditor: () => {
    throw new Promise<never>(() => {});
  },
}));

it("keeps the table switcher usable while the source editor loads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () =>
      root.render(
        createElement(DelimitedFileView, {
          path: "/repo/table.csv",
          cwd: "/repo",
          active: true,
          onDirtyChange: vi.fn(),
        }),
      ),
    );
    const choose = (label: string) =>
      act(async () => {
        [...node.querySelectorAll("button")]
          .find((button) => button.textContent === label)!
          .click();
      });
    await choose("Source");
    expect(node.querySelector("[data-loading-card]")?.textContent).toContain("Loading");
    await choose("Preview");
    expect(node.textContent).toContain("table");
    expect(node.querySelector("[data-loading-card]")?.closest(".hidden")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

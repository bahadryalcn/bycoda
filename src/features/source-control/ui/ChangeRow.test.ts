// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChangeRow } from "./ChangeRow";

vi.mock("../../files/public/FileTypeIcon", () => ({ FileTypeIcon: () => null }));
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["audio.ts", "routes/clientTp.ts", "utils/clientTp.ts", "routes/getAudioByCaptchaId.ts"])(
  "keeps consistent file typography and secondary paths for %s",
  async (relative) => {
    await act(async () =>
      root.render(
        createElement(ChangeRow, {
          file: {
            path: `/repo/${relative}`,
            relative,
            status: "modified",
            additions: 1,
            deletions: 0,
            staged: false,
            unstaged: true,
          },
          kind: "unstaged",
          selected: false,
          busy: false,
          onOpenFile: vi.fn(),
          onAction: vi.fn(),
        }),
      ),
    );
    const name = host.querySelector("[data-git-file] [data-truncate]")!;
    expect(name.getAttribute("data-size")).toBe("secondary");
    expect(name.getAttribute("data-tone")).toBe("inherit");
    expect(name.getAttribute("data-weight")).toBe("medium");
    if (relative.includes("/")) {
      const path = name.nextElementSibling!;
      expect(path.getAttribute("data-weight")).toBe("regular");
      expect(path.querySelector('[data-size="caption"][data-tone="muted"]')).not.toBeNull();
    }
  },
);

it("renders the inline busy indicator inside the fixed-width yield cell without extra gridcells", async () => {
  const renderRow = (busy: boolean) =>
    act(async () =>
      root.render(
        createElement(ChangeRow, {
          file: {
            path: "/repo/a.ts",
            relative: "a.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            staged: false,
            unstaged: true,
          },
          kind: "unstaged",
          selected: false,
          busy,
          onOpenFile: vi.fn(),
          onAction: vi.fn(),
        }),
      ),
    );
  await renderRow(false);
  const idleCells = host.querySelectorAll('[role="gridcell"]').length;
  await renderRow(true);
  expect(host.querySelectorAll('[role="gridcell"]').length).toBe(idleCells);
  const yieldCell = host.querySelector("[data-action-yield]")!;
  expect(yieldCell.querySelector('[role="status"]')?.textContent).toBe("Working");
});

it.each(["staged", "unstaged"] as const)(
  "opens deleted %s entries as diffs while keeping physical-file actions disabled",
  async (kind) => {
    const onOpenFile = vi.fn();
    const onOpenInEditor = vi.fn();
    const props: ComponentProps<typeof ChangeRow> = {
      file: {
        path: "/repo/deleted.ts",
        relative: "deleted.ts",
        status: "deleted",
        additions: 0,
        deletions: 4,
        staged: true,
        unstaged: true,
      },
      kind,
      selected: false,
      busy: false,
      onOpenFile,
      onOpenInEditor,
      onAction: vi.fn(),
    };
    await act(async () => root.render(createElement(ChangeRow, props)));
    const row = host.querySelector<HTMLButtonElement>("[data-git-file]")!;
    await act(async () => row.click());
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(props.file.path, kind);
    await act(async () => row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(onOpenFile).toHaveBeenLastCalledWith(props.file.path, kind, true);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Actions for deleted.ts"]')!.click(),
    );
    const physicalOpen = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].filter((item) => item.textContent?.startsWith("Open in "));
    expect(physicalOpen.length).toBeGreaterThan(0);
    expect(
      physicalOpen.every((item) => item.disabled || item.getAttribute("aria-disabled") === "true"),
    ).toBe(true);
    expect(onOpenInEditor).not.toHaveBeenCalled();
  },
);

// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { read, utils, write } from "xlsx";
import SheetViewer from "./SheetViewer";
import {
  getDomainLanguagePreference,
  setDomainLanguagePreference,
  setLanguagePreference,
} from "../../../shared/i18n";
import { DocumentProblemError } from "../model/documentViewer";
import { loadSpreadsheet } from "../model/spreadsheetClient";
vi.mock("../model/spreadsheetClient", () => ({ loadSpreadsheet: vi.fn() }));
vi.mock("./documentZoom", () => ({
  useAnchoredZoom: () => ({ zoom: 1, reset: vi.fn() }),
}));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(loadSpreadsheet).mockResolvedValue({
    omittedSheets: 0,
    sheets: ["One", "Two"].map((name) => ({
      name,
      columns: ["A", "B"],
      rowCount: 100_000,
      totalRows: 100_000,
      totalColumns: 2,
      cells: { "0:0": "hello", "99999:1": "last" },
      truncated: false,
      budgetLimited: false,
    })),
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
describe("spreadsheet keyboard accessibility", () => {
  it("uses roving tabs and links the selected tab to its panel", async () => {
    await act(async () => root.render(createElement(SheetViewer, { bytes: new Uint8Array([1]) })));
    let tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect([...tabs].map((tab) => tab.tabIndex)).toEqual([0, -1]);
    tabs[0].focus();
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    tabs = host.querySelectorAll('[role="tab"]');
    expect(document.activeElement).toBe(tabs[1]);
    expect([...tabs].map((tab) => tab.tabIndex)).toEqual([-1, 0]);
    expect(host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(
      tabs[1].id,
    );
  });
  it("keeps active cells mounted and exposes their row/column context across virtual jumps", async () => {
    await act(async () => root.render(createElement(SheetViewer, { bytes: new Uint8Array([1]) })));
    const grid = host.querySelector<HTMLElement>('[role="grid"]')!;
    expect(grid.getAttribute("aria-readonly")).toBe("true");
    await act(async () => {
      grid.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "End",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    const cell = document.getElementById(grid.getAttribute("aria-activedescendant")!);
    expect(cell?.getAttribute("aria-label")).toBe("B100000: last");
    expect(cell?.getAttribute("aria-colindex")).toBe("3");
    expect(cell?.parentElement?.getAttribute("aria-rowindex")).toBe("100001");
    expect(host.querySelectorAll('[role="gridcell"]').length).toBeLessThan(100);
  });
});

it("words a typed load failure in the technical language and rewords it when that changes", async () => {
  vi.mocked(loadSpreadsheet).mockRejectedValueOnce(
    new DocumentProblemError({ reason: "timeout", ms: 15_000 }),
  );
  const previous = getDomainLanguagePreference("technical");
  try {
    await setDomainLanguagePreference("technical", "en");
    await act(async () => root.render(createElement(SheetViewer, { bytes: new Uint8Array([3]) })));
    const alert = () => host.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alert()).toContain("Couldn’t read this spreadsheet");
    expect(alert()).toContain("Preview took longer than 15s. Open it in the default app instead.");
    await act(async () => {
      await setDomainLanguagePreference("technical", "tr");
    });
    expect(alert()).not.toContain("Open it in the default app");
    expect(alert()).toContain("varsayılan uygulamada açın");
  } finally {
    await act(async () => {
      await setDomainLanguagePreference("technical", previous);
    });
  }
});

it("updates preview limit counts with locale while preserving technical cells and indices", async () => {
  vi.mocked(loadSpreadsheet).mockResolvedValueOnce({
    omittedSheets: 0,
    sheets: [
      {
        name: "Sheet",
        columns: ["A"],
        rowCount: 1234,
        totalRows: 5678,
        totalColumns: 1,
        cells: { "0:0": "1234.56" },
        truncated: true,
        budgetLimited: false,
      },
    ],
  });
  try {
    await act(async () => root.render(createElement(SheetViewer, { bytes: new Uint8Array([2]) })));
    expect(host.textContent).toContain("1,234");
    expect(host.textContent).toContain("5,678");
    await act(async () => {
      await setLanguagePreference("tr");
    });
    expect(host.textContent).toContain("1.234");
    expect(host.textContent).toContain("5.678");
    expect(host.querySelector('[role="gridcell"]')?.getAttribute("aria-label")).toBe("A1: 1234.56");
    expect(host.querySelector('[role="rowheader"]')?.textContent).toBe("1");
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
  }
});

it("preserves selected sheet, extra dimensions, and concurrent edits across a deferred save and second save", async () => {
  const wb = utils.book_new();
  utils.book_append_sheet(wb, utils.aoa_to_sheet([["s1a", "s1b"]]), "One");
  utils.book_append_sheet(wb, utils.aoa_to_sheet([["initial", "orig"]]), "Two");
  const initialBytes = new Uint8Array(write(wb, { type: "array", bookType: "xlsx" }));
  vi.mocked(loadSpreadsheet)
    .mockReset()
    .mockResolvedValue({
      omittedSheets: 0,
      sheets: [
        {
          name: "One",
          columns: ["A", "B"],
          rowCount: 1,
          totalRows: 1,
          totalColumns: 2,
          cells: { "0:0": "s1a", "0:1": "s1b" },
          truncated: false,
          budgetLimited: false,
        },
        {
          name: "Two",
          columns: ["A", "B"],
          rowCount: 1,
          totalRows: 1,
          totalColumns: 2,
          cells: { "0:0": "initial", "0:1": "orig" },
          truncated: false,
          budgetLimited: false,
        },
      ],
    });

  const writes: Uint8Array[] = [];
  let releaseFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    releaseFirstWrite = resolve;
  });

  function Wrapper() {
    const [bytes, setBytes] = useState<Uint8Array>(initialBytes);
    const [loadId] = useState(1);
    return createElement(SheetViewer, {
      bytes,
      loadId,
      path: "book.xlsx",
      onSaveBytes: async (nextBytes: Uint8Array) => {
        writes.push(nextBytes);
        if (writes.length === 1) await firstWrite;
        setBytes(nextBytes);
      },
    });
  }

  const editCell = async (cellIndex: number, nextValue: string) => {
    const cell = host.querySelectorAll<HTMLElement>('[role="gridcell"]')[cellIndex];
    expect(cell).toBeTruthy();
    await act(async () => {
      cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const input = host.querySelector<HTMLInputElement>("input");
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, nextValue);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  };

  await act(async () => root.render(createElement(Wrapper)));
  expect(loadSpreadsheet).toHaveBeenCalledTimes(1);

  // Switch to sheet "Two" and add an extra row.
  const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  await act(async () => {
    tabs[1].click();
  });
  expect(
    host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].getAttribute("aria-selected"),
  ).toBe("true");
  const addRowButton = [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Row",
  )!;
  await act(async () => {
    addRowButton.click();
  });
  expect(host.querySelectorAll('[role="rowheader"]').length).toBe(2);

  // Edit A1 on sheet Two and start saving (deferred).
  await editCell(0, "first");
  const saveButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Save"]')!;
  expect(saveButton().disabled).toBe(false);
  act(() => {
    saveButton().click();
  });

  // While the first write is still in flight, edit the SAME cell A1 and another cell B1.
  await editCell(0, "second");
  await editCell(1, "extra");

  // Resolve the deferred first write.
  await act(async () => {
    releaseFirstWrite();
    await firstWrite;
  });

  // Selection, extra row, concurrent edits, and dirty state must all survive without reloading.
  expect(loadSpreadsheet).toHaveBeenCalledTimes(1);
  expect(
    host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].getAttribute("aria-selected"),
  ).toBe("true");
  expect(host.querySelectorAll('[role="rowheader"]').length).toBe(2);
  expect(host.querySelectorAll('[role="gridcell"]')[0]?.getAttribute("aria-label")).toBe(
    "A1: second",
  );
  expect(host.querySelectorAll('[role="gridcell"]')[1]?.getAttribute("aria-label")).toBe(
    "B1: extra",
  );
  expect(host.textContent).toContain("Unsaved changes");
  expect(saveButton().disabled).toBe(false);

  // Second save commits the newer edits cleanly.
  await act(async () => {
    saveButton().click();
  });
  expect(writes).toHaveLength(2);
  expect(host.textContent).not.toContain("Unsaved changes");
  expect(
    host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].getAttribute("aria-selected"),
  ).toBe("true");
  expect(host.querySelectorAll('[role="rowheader"]').length).toBe(2);
  const secondBook = read(writes[1], { type: "array" });
  expect(secondBook.Sheets.Two.A1?.v).toBe("second");
  expect(secondBook.Sheets.Two.B1?.v).toBe("extra");
});

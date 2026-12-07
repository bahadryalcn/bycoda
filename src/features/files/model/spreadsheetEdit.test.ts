import { describe, expect, it } from "vitest";
import { utils, write } from "xlsx";
import { parseSpreadsheet } from "./spreadsheet";
import { applySpreadsheetEdits } from "./spreadsheetEdit";

function sampleXlsx(): Uint8Array {
  const wb = utils.book_new();
  const ws = utils.aoa_to_sheet([
    ["Item", "Price"],
    ["Apple", 10],
  ]);
  utils.book_append_sheet(wb, ws, "Sheet1");
  const out = write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer | Uint8Array;
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

describe("applySpreadsheetEdits", () => {
  it("updates existing cells and appends new rows in an xlsx workbook", () => {
    const initial = sampleXlsx();
    const updated = applySpreadsheetEdits(
      initial,
      {
        0: {
          "1:1": "25",
          "2:0": "Banana",
          "2:1": "15.5",
        },
      },
      { path: "budget.xlsx" },
    );

    const parsed = parseSpreadsheet(updated);
    expect(parsed.sheets).toHaveLength(1);
    expect(parsed.sheets[0].cells["0:0"]).toBe("Item");
    expect(parsed.sheets[0].cells["1:1"]).toBe("25");
    expect(parsed.sheets[0].cells["2:0"]).toBe("Banana");
    expect(parsed.sheets[0].cells["2:1"]).toBe("15.5");
  });

  it("clears a cell when set to an empty string", () => {
    const initial = sampleXlsx();
    const updated = applySpreadsheetEdits(initial, { 0: { "1:0": "" } }, { path: "budget.xlsx" });
    const parsed = parseSpreadsheet(updated);
    expect(parsed.sheets[0].cells["1:0"]).toBeUndefined();
  });
});

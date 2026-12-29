import { read, utils, write, type BookType, type CellObject } from "xlsx";

export type SheetCellEdits = Record<number, Record<string, string>>;

function bookTypeFor(format?: "csv" | "tsv", path?: string): BookType {
  if (format === "csv") return "csv";
  if (format === "tsv") return "txt";
  const lower = (path ?? "").toLowerCase();
  if (lower.endsWith(".xls")) return "biff8";
  if (lower.endsWith(".ods")) return "ods";
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".tsv")) return "txt";
  return "xlsx";
}

function cellObjectFromInput(value: string, bookType: BookType): CellObject {
  const trimmed = value.trim();
  if (trimmed.startsWith("=") && trimmed.length > 1) {
    if (bookType === "csv" || bookType === "txt") {
      return { t: "s", v: value };
    }
    const formula = trimmed.slice(1);
    if (bookType === "ods") {
      // SheetJS ODS skips type "z" cells and turns numeric undefined into #NUM!;
      // string type with omitted value emits table:formula without a bogus literal cache.
      return { t: "s", f: formula };
    }
    if (bookType === "biff8") {
      // SheetJS CE cannot compile formula strings to BIFF8 RPN (`cell.bf`); writing a string
      // cell would silently turn the formula into plain text, and omitting `v` would blank it.
      throw new Error(
        "Legacy .xls files cannot save formula edits without losing formula semantics; convert to .xlsx to edit formulas.",
      );
    }
    // XLSX: emit <f> without a bogus cached <v> or numeric #NUM! error cache.
    return { t: "z", f: formula };
  }
  if (trimmed === "TRUE" || trimmed === "FALSE") {
    return { t: "b", v: trimmed === "TRUE" };
  }
  if (trimmed !== "" && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return { t: "n", v: num };
  }
  return { t: "s", v: value };
}

/**
 * Applies sparse cell edits (sheetIndex -> "row:col" -> value) to an existing
 * workbook buffer and serializes it back to bytes, preserving untouched sheets.
 */
export function applySpreadsheetEdits(
  bytes: Uint8Array,
  edits: SheetCellEdits,
  options?: { format?: "csv" | "tsv"; path?: string },
): Uint8Array {
  const bookType = bookTypeFor(options?.format, options?.path);
  const workbook =
    options?.format === "csv" || options?.format === "tsv"
      ? read(new TextDecoder().decode(bytes), {
          type: "string",
          FS: options.format === "tsv" ? "\t" : ",",
        })
      : read(bytes, { type: "array", cellFormula: true, cellStyles: true });

  for (const [sheetKey, sheetEdits] of Object.entries(edits)) {
    const index = Number(sheetKey);
    const sheetName = workbook.SheetNames[index];
    if (!sheetName) continue;
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const currentRange = sheet["!ref"]
      ? utils.decode_range(sheet["!ref"])
      : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    let maxRow = currentRange.e.r;
    let maxCol = currentRange.e.c;

    for (const [coord, rawValue] of Object.entries(sheetEdits)) {
      const [rStr, cStr] = coord.split(":");
      const r = Number(rStr);
      const c = Number(cStr);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) continue;
      const address = utils.encode_cell({ r, c });
      if (rawValue === "") {
        delete sheet[address];
      } else {
        sheet[address] = cellObjectFromInput(rawValue, bookType);
      }
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
    }

    sheet["!ref"] = utils.encode_range({
      s: { r: Math.min(currentRange.s.r, 0), c: Math.min(currentRange.s.c, 0) },
      e: { r: maxRow, c: maxCol },
    });
  }

  const out = write(workbook, {
    type: "array",
    bookType,
    FS: options?.format === "tsv" ? "\t" : undefined,
  }) as ArrayBuffer | Uint8Array;
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

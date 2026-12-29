// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { utils, write } from "xlsx";
import { createUdfArchiveFromXml } from "../model/udfDocument";
import { MediaVisibilityContext } from "../model/mediaVisibility";
import { DocumentView } from "./DocumentView";

const fsMock = vi.hoisted(() => ({
  readBinaryFile: vi.fn(),
  writeBinaryFile: vi.fn(),
  prepareLocalFile: vi.fn(),
  readRemoteFileVersion: vi.fn(),
}));
const sheetMock = vi.hoisted(() => ({ loadSpreadsheet: vi.fn() }));
const docxMock = vi.hoisted(() => ({ loadDocx: vi.fn() }));
const watchMock = vi.hoisted(() => ({ listener: null as null | (() => void) }));

vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  ...fsMock,
}));
vi.mock("../model/spreadsheetClient", () => sheetMock);
vi.mock("../model/docxClient", () => docxMock);
vi.mock("./documentZoom", () => ({ useAnchoredZoom: () => ({ zoom: 1, reset: vi.fn() }) }));
vi.mock("../model/fileWatch", () => ({
  watchFile: (_path: string, onChange: () => void) => {
    watchMock.listener = onChange;
    return () => {
      watchMock.listener = null;
    };
  },
}));

const CONFLICT = "This file changed on disk since you opened it. Your draft was kept.";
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
  Element.prototype.scrollTo ??= () => {};
  for (const mock of [...Object.values(fsMock), sheetMock.loadSpreadsheet, docxMock.loadDocx])
    mock.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (path: string) =>
  act(async () =>
    root.render(
      createElement(
        MediaVisibilityContext.Provider,
        { value: true },
        createElement(DocumentView, { path, cwd: "/repo", visible: true }),
      ),
    ),
  );
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const usable = (label: string) => {
  const found = button(label);
  // A disabled button with a reason stays focusable, so it only sets `aria-disabled`.
  return !!found && !found.disabled && found.getAttribute("aria-disabled") !== "true";
};
const click = (label: string) => act(async () => button(label)!.click());

function udf(text: string): Uint8Array {
  return createUdfArchiveFromXml(
    `<?xml version="1.0" encoding="UTF-8" ?><template format_id="1.8"><content><![CDATA[${text}\n]]></content><elements resolver="hvl-default"><paragraph Alignment="0"><content startOffset="0" length="${text.length + 1}" /></paragraph></elements></template>`,
  );
}

async function openUnlockedUdf(path: string): Promise<HTMLElement> {
  await show(path);
  await vi.waitFor(() => expect(usable("Unlock UDF")).toBe(true));
  await click("Unlock UDF");
  return vi.waitFor(() => {
    const page = container.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]');
    if (!page) throw new Error("The UDF editor is not open yet");
    return page;
  });
}

async function type(page: HTMLElement, text: string) {
  page.querySelector("p")!.textContent = text;
  await act(async () => {
    page.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("offers no editing for Word files", async () => {
  fsMock.readBinaryFile.mockResolvedValue(new Uint8Array([1]));
  docxMock.loadDocx.mockResolvedValue("<p>Word text</p>");
  await show("/repo/report.docx");
  await vi.waitFor(() => expect(container.textContent).toContain("Word text"));
  expect(button("Unlock Word")).toBeNull();
  expect(button("Save")).toBeNull();
  expect(container.querySelector('[contenteditable="true"]')).toBeNull();
});

it("keeps UDF text typed while a save is still running (#2160)", async () => {
  let disk = udf("Initial");
  let finishWrite!: () => void;
  fsMock.readBinaryFile.mockImplementation(async () => disk);
  fsMock.writeBinaryFile.mockImplementation((_path: string, next: Uint8Array) => {
    disk = next;
    return new Promise<void>((done) => {
      finishWrite = done;
    });
  });
  const page = await openUnlockedUdf("/repo/petition.udf");
  await type(page, "First edit");
  await click("Save");
  await vi.waitFor(() => expect(fsMock.writeBinaryFile).toHaveBeenCalledOnce());
  await type(page, "First edit and more");

  // The watcher sees our own bytes before the write reports back.
  const reads = fsMock.readBinaryFile.mock.calls.length;
  await act(async () => watchMock.listener?.());
  await vi.waitFor(() => expect(fsMock.readBinaryFile.mock.calls.length).toBeGreaterThan(reads));
  await act(async () => finishWrite());

  expect(page.isConnected).toBe(true);
  expect(page.textContent).toContain("First edit and more");
  expect(page.getAttribute("contenteditable")).toBe("true");
  expect(usable("Save")).toBe(true);
  expect(container.textContent).not.toContain(CONFLICT);
});

it("keeps a sheet draft and writes nothing when the file changed on disk (#2160)", async () => {
  const workbook = (value: string) => {
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet([[value]]), "Sheet1");
    return new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  };
  let disk = workbook("Original");
  fsMock.readBinaryFile.mockImplementation(async () => disk);
  sheetMock.loadSpreadsheet.mockResolvedValue({
    omittedSheets: 0,
    sheets: [
      {
        name: "Sheet1",
        columns: ["A"],
        rowCount: 1,
        totalRows: 1,
        totalColumns: 1,
        cells: { "0:0": "Original" },
        truncated: false,
        budgetLimited: false,
      },
    ],
  });
  await show("/repo/budget.xlsx");
  await vi.waitFor(() => expect(container.querySelector('[role="gridcell"]')).not.toBeNull());
  await act(async () => {
    container
      .querySelector('[role="gridcell"]')!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  const input = container.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  disk = workbook("External");
  await click("Save");

  await vi.waitFor(() => expect(container.textContent).toContain(CONFLICT));
  expect(fsMock.writeBinaryFile).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Draft");
  expect(usable("Save")).toBe(true);
});

it("keeps the draft when a remote file changes during the upload (#2160)", async () => {
  fsMock.prepareLocalFile.mockResolvedValue("/tmp/cached.udf");
  fsMock.readBinaryFile.mockResolvedValue(udf("Remote"));
  fsMock.readRemoteFileVersion.mockResolvedValue("v1:100");
  fsMock.writeBinaryFile.mockRejectedValue(new Error("FILE_CHANGED: The file changed on disk."));
  const page = await openUnlockedUdf("remote://machine/repo/petition.udf");
  await type(page, "Remote draft");
  await click("Save");

  await vi.waitFor(() => expect(container.textContent).toContain(CONFLICT));
  expect(fsMock.writeBinaryFile).toHaveBeenCalledWith(
    "remote://machine/repo/petition.udf",
    expect.any(Uint8Array),
    expect.objectContaining({ baseVersion: "v1:100" }),
  );
  expect(page.textContent).toContain("Remote draft");
});

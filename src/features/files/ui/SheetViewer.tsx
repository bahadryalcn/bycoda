import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { TabList, Tab, Tabs } from "../../../shared/ui/Tabs";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Plus, Save } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/technical";
import { errorText } from "../../../shared/lib/errors";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { documentProblemParts } from "../model/documentProblemText";
import { columnLabel, documentProblem, type DocumentProblem } from "../model/documentViewer";
import { loadSpreadsheet } from "../model/spreadsheetClient";
import { applySpreadsheetEdits, type SheetCellEdits } from "../model/spreadsheetEdit";
import type { SparseSheet, Spreadsheet } from "../model/spreadsheet";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { DocumentMessage } from "./DocumentMessage";
import { SheetGridView } from "./SheetGridView";

type State =
  | { status: "loading" }
  | { status: "ready"; book: Spreadsheet }
  | { status: "error"; problem: DocumentProblem };
type SourceState = { source: object; state: State };

type VersionedCellEdit = { value: string; version: number };
type VersionedSheetEdits = Record<number, Record<string, VersionedCellEdit>>;

const EMPTY_EDITS: VersionedSheetEdits = {};

function toPlainEdits(edits: VersionedSheetEdits): SheetCellEdits {
  const plain: SheetCellEdits = {};
  for (const [sheetKey, cells] of Object.entries(edits)) {
    const entries = Object.entries(cells);
    if (entries.length === 0) continue;
    const sheetMap: Record<string, string> = {};
    for (const [coord, entry] of entries) {
      sheetMap[coord] = entry.value;
    }
    plain[Number(sheetKey)] = sheetMap;
  }
  return plain;
}

function pruneCommittedEdits(
  edits: VersionedSheetEdits,
  committedVersion: number,
): VersionedSheetEdits {
  const remaining: VersionedSheetEdits = {};
  for (const [sheetKey, cells] of Object.entries(edits)) {
    const nextCells: Record<string, VersionedCellEdit> = {};
    let hasAny = false;
    for (const [coord, entry] of Object.entries(cells)) {
      if (entry.version > committedVersion) {
        nextCells[coord] = entry;
        hasAny = true;
      }
    }
    if (hasAny) remaining[Number(sheetKey)] = nextCells;
  }
  return remaining;
}

function commitSnapshotToBook(book: Spreadsheet, snapshot: SheetCellEdits): Spreadsheet {
  let changed = false;
  const nextSheets = book.sheets.map((sheet, index) => {
    const edits = snapshot[index];
    if (!edits || Object.keys(edits).length === 0) return sheet;
    changed = true;
    const nextCells = { ...sheet.cells };
    let rowCount = sheet.rowCount;
    let colCount = sheet.columns.length;
    for (const [coord, value] of Object.entries(edits)) {
      const [rStr, cStr] = coord.split(":");
      const r = Number(rStr);
      const c = Number(cStr);
      if (value === "") {
        delete nextCells[coord];
      } else {
        nextCells[coord] = value;
      }
      if (Number.isInteger(r) && r + 1 > rowCount) rowCount = r + 1;
      if (Number.isInteger(c) && c + 1 > colCount) colCount = c + 1;
    }
    const columns =
      colCount === sheet.columns.length
        ? sheet.columns
        : Array.from({ length: colCount }, (_, c) => columnLabel(c));
    return {
      ...sheet,
      rowCount,
      totalRows: Math.max(sheet.totalRows, rowCount),
      totalColumns: Math.max(sheet.totalColumns, colCount),
      columns,
      cells: nextCells,
    };
  });
  return changed ? { ...book, sheets: nextSheets } : book;
}

export default function SheetViewer({
  bytes,
  loadId,
  path,
  format,
  fitContent = false,
  onSaveBytes,
}: {
  bytes: Uint8Array;
  /** Changes only on external file loads/reloads; self-saves keep the same loadId. */
  loadId?: number;
  path?: string;
  format?: "csv" | "tsv";
  fitContent?: boolean;
  onSaveBytes?: (nextBytes: Uint8Array) => Promise<boolean | void>;
}) {
  useLocale();
  // Separate external file/load identity from self-committed save bytes so saving
  // never flashes loading, resets sheet selection/dimensions, or drops concurrent edits.
  const [sourceToken, setSourceToken] = useState(() => ({
    source: {},
    bytes,
    loadId,
    format,
  }));
  const [committedBytes, setCommittedBytes] = useState<Uint8Array | null>(null);
  const isNewLoad =
    sourceToken.format !== format ||
    sourceToken.loadId !== loadId ||
    (loadId === undefined && sourceToken.bytes !== bytes && bytes !== committedBytes);
  if (isNewLoad) {
    setSourceToken({ source: {}, bytes, loadId, format });
    setCommittedBytes(null);
  }
  const source = sourceToken.source;

  const [loaded, setLoaded] = useState<SourceState | null>(null);
  const [chosen, setChosen] = useState<{ source: object; index: number } | null>(null);
  const [editsState, setEditsState] = useState<{
    source: object;
    edits: VersionedSheetEdits;
  } | null>(null);
  const [extraDimsState, setExtraDimsState] = useState<{
    source: object;
    dims: Record<number, { rows: number; cols: number }>;
  } | null>(null);
  const [savingState, setSavingState] = useState<{ source: object; saving: boolean } | null>(null);
  const [saveErrorState, setSaveErrorState] = useState<{ source: object; message: string } | null>(
    null,
  );
  const state: State = loaded && loaded.source === source ? loaded.state : { status: "loading" };
  const active = chosen && chosen.source === source ? chosen.index : 0;
  const edits = editsState && editsState.source === source ? editsState.edits : EMPTY_EDITS;
  const extraDims = extraDimsState && extraDimsState.source === source ? extraDimsState.dims : {};
  const saving = savingState && savingState.source === source ? savingState.saving : false;
  const saveError =
    saveErrorState && saveErrorState.source === source ? saveErrorState.message : null;
  const setActive = (index: number) => setChosen({ source, index });
  const id = useId();
  const editable = Boolean(onSaveBytes && !fitContent);
  const dirty = Object.values(edits).some((sheet) => Object.keys(sheet).length > 0);

  const sourceRef = useRef(source);
  const editsRef = useRef(edits);
  const bookRef = useRef<Spreadsheet | null>(null);
  const editSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const committedBytesRef = useRef<Uint8Array>(bytes);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs latest source, workbook, and edits refs for async save completion checks
  useEffect(() => {
    sourceRef.current = source;
    editsRef.current = edits;
    bookRef.current = state.status === "ready" ? state.book : null;
  }, [source, edits, state]);

  const handleSave = useCallback(async () => {
    if (!onSaveBytes || !dirty || saving) return;
    const saveSource = source;
    const snapshotVersion = editSeqRef.current;
    const snapshotEdits = toPlainEdits(editsRef.current);
    const saveSeq = ++saveSeqRef.current;
    setSavingState({ source: saveSource, saving: true });
    setSaveErrorState(null);
    try {
      const nextBytes = applySpreadsheetEdits(committedBytesRef.current, snapshotEdits, {
        format,
        path,
      });
      const saved = await onSaveBytes(nextBytes);
      if (saved === false || saveSeq !== saveSeqRef.current || sourceRef.current !== saveSource)
        return;
      committedBytesRef.current = nextBytes;
      setCommittedBytes(nextBytes);
      const prevBook = bookRef.current;
      const nextBook = prevBook ? commitSnapshotToBook(prevBook, snapshotEdits) : null;
      if (nextBook) {
        bookRef.current = nextBook;
        setLoaded((current) =>
          current && current.source === saveSource && current.state.status === "ready"
            ? { source: saveSource, state: { status: "ready", book: nextBook } }
            : current,
        );
        // Keep the user's visible extra row/column count intact when committed cells expand baseSheet.
        setExtraDimsState((prevDims) => {
          if (!prevDims || prevDims.source !== saveSource || !prevBook) return prevDims;
          const nextDims: Record<number, { rows: number; cols: number }> = {};
          for (const [key, dim] of Object.entries(prevDims.dims)) {
            const idx = Number(key);
            const prevSheet = prevBook.sheets[idx];
            const nextSheet = nextBook.sheets[idx];
            if (!prevSheet || !nextSheet) {
              nextDims[idx] = dim;
              continue;
            }
            nextDims[idx] = {
              rows: Math.max(0, dim.rows - (nextSheet.rowCount - prevSheet.rowCount)),
              cols: Math.max(0, dim.cols - (nextSheet.columns.length - prevSheet.columns.length)),
            };
          }
          return { source: saveSource, dims: nextDims };
        });
      }
      setEditsState((prev) => {
        if (!prev || prev.source !== saveSource) return prev;
        return {
          source: saveSource,
          edits: pruneCommittedEdits(prev.edits, snapshotVersion),
        };
      });
    } catch (error) {
      if (saveSeq === saveSeqRef.current && sourceRef.current === saveSource) {
        setSaveErrorState({
          source: saveSource,
          message: errorText(error),
        });
      }
    } finally {
      if (saveSeq === saveSeqRef.current && sourceRef.current === saveSource) {
        setSavingState({ source: saveSource, saving: false });
      }
    }
  }, [dirty, format, onSaveBytes, path, saving, source]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- binds window Ctrl/Cmd+S shortcut while editing a spreadsheet
  useEffect(() => {
    if (!editable || !dirty) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, dirty, handleSave]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads spreadsheet workbook bytes on external file loads
  useEffect(() => {
    const controller = new AbortController();
    const initialBytes = sourceToken.bytes;
    committedBytesRef.current = initialBytes;
    saveSeqRef.current += 1;
    editSeqRef.current = 0;
    loadSpreadsheet(initialBytes, controller.signal, undefined, undefined, format).then(
      (book) => {
        if (!controller.signal.aborted) setLoaded({ source, state: { status: "ready", book } });
      },
      (cause) => {
        if (!controller.signal.aborted)
          setLoaded({
            source,
            state: { status: "error", problem: documentProblem(cause) },
          });
      },
    );
    return () => controller.abort();
  }, [sourceToken, format, source]);

  if (state.status === "loading") {
    return <SurfaceLoading label={t("Reading spreadsheet…")} />;
  }
  if (state.status === "error") {
    return (
      <DocumentMessage
        title={t("Couldn’t read this spreadsheet")}
        error
        detail={documentProblemParts(state.problem).detail}
      >
        {documentProblemParts(state.problem).reason}
      </DocumentMessage>
    );
  }
  const names = state.book.sheets.map((sheet) => sheet.name);
  if (names.length === 0) {
    return <DocumentMessage title={t("This workbook has no sheets")} />;
  }
  const sheetIndex = Math.min(active, names.length - 1);
  const baseSheet = state.book.sheets[sheetIndex];
  const sheetEdits = edits[sheetIndex];
  const extra = extraDims[sheetIndex] ?? { rows: 0, cols: 0 };
  const rowCount = Math.max(
    baseSheet.rowCount + extra.rows,
    editable && baseSheet.rowCount === 0 ? 1 : 0,
  );
  const colCount = Math.max(
    baseSheet.columns.length + extra.cols,
    editable && baseSheet.columns.length === 0 ? 1 : 0,
  );
  const columns =
    colCount === baseSheet.columns.length
      ? baseSheet.columns
      : Array.from({ length: colCount }, (_, c) => columnLabel(c));
  const plainSheetEdits = sheetEdits
    ? Object.fromEntries(Object.entries(sheetEdits).map(([coord, entry]) => [coord, entry.value]))
    : undefined;
  const activeGrid: SparseSheet =
    !plainSheetEdits && rowCount === baseSheet.rowCount && colCount === baseSheet.columns.length
      ? baseSheet
      : {
          ...baseSheet,
          rowCount,
          columns,
          cells: plainSheetEdits ? { ...baseSheet.cells, ...plainSheetEdits } : baseSheet.cells,
        };

  const handleCellChange = (row: number, column: number, value: string) => {
    const version = ++editSeqRef.current;
    setEditsState((prev) => {
      const base = prev && prev.source === source ? prev.edits : {};
      return {
        source,
        edits: {
          ...base,
          [sheetIndex]: {
            ...base[sheetIndex],
            [`${row}:${column}`]: { value, version },
          },
        },
      };
    });
  };

  return (
    <div className={`flex min-h-0 flex-col ${fitContent ? "" : "h-full"}`}>
      {editable ? (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "flex min-h-(--ui-control-height-compact) shrink-0 flex-wrap items-center gap-1 px-2.5 py-1",
          )}
        >
          <Button
            size="sm"
            variant="ghost"
            startIcon={<Plus className="icon-sm" strokeWidth={1.5} />}
            tooltip={t("Add row")}
            onClick={() =>
              setExtraDimsState((prev) => {
                const base = prev && prev.source === source ? prev.dims : {};
                return {
                  source,
                  dims: {
                    ...base,
                    [sheetIndex]: {
                      rows: (base[sheetIndex]?.rows ?? 0) + 1,
                      cols: base[sheetIndex]?.cols ?? 0,
                    },
                  },
                };
              })
            }
          >
            {t("Row")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            startIcon={<Plus className="icon-sm" strokeWidth={1.5} />}
            tooltip={t("Add column")}
            onClick={() =>
              setExtraDimsState((prev) => {
                const base = prev && prev.source === source ? prev.dims : {};
                return {
                  source,
                  dims: {
                    ...base,
                    [sheetIndex]: {
                      rows: base[sheetIndex]?.rows ?? 0,
                      cols: (base[sheetIndex]?.cols ?? 0) + 1,
                    },
                  },
                };
              })
            }
          >
            {t("Column")}
          </Button>
          <Text size="caption" tone="muted" className="ms-2 hidden sm:inline">
            {t("Double-click a cell to edit")}
          </Text>
          <span className="flex-1" />
          {dirty ? (
            <Text size="caption" tone="muted" className="me-1">
              {t("Unsaved changes")}
            </Text>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            tone={dirty ? "accent" : "neutral"}
            iconOnly
            label={t("Save")}
            tooltip={t("Save")}
            shortcut="Mod+S"
            disabled={!dirty || saving}
            disabledReason={saving ? t("Saving…") : t("No unsaved changes")}
            loading={saving}
            onClick={() => void handleSave()}
          >
            <Save className="icon-sm" strokeWidth={1.5} />
          </Button>
        </div>
      ) : null}
      {saveError ? (
        <InlineError inset="row" className="shrink-0" details={saveError}>
          {t("Save failed")}
        </InlineError>
      ) : null}
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={names.length > 1 ? `${id}-tab-${active}` : undefined}
        aria-label={names.length === 1 ? names[0] : undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
        <SheetGridView
          key={active}
          grid={activeGrid}
          fitContent={fitContent}
          editable={editable}
          onCellChange={editable ? handleCellChange : undefined}
        />
      </div>
      {state.book.omittedSheets > 0 ? (
        <InlineMessage tone="info" inset="row">
          {t("Only the first 100 sheets are previewed.")}
        </InlineMessage>
      ) : null}
      {names.length > 1 ? (
        <Tabs
          value={String(active)}
          onValueChange={(v) => setActive(Number(v))}
          id={id}
          panels="shared"
        >
          <TabList
            label={t("Workbook sheets")}
            scroll="auto"
            inset="sm"
            className="min-h-(--ui-control-height-compact) shrink-0 border-t border-(--ui-pane-border) text-ui-caption"
          >
            {names.map((name, index) => (
              <Tab key={name} value={String(index)} className="shrink-0">
                {name}
              </Tab>
            ))}
          </TabList>
        </Tabs>
      ) : null}
    </div>
  );
}

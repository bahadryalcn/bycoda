import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { TabList, Tab, Tabs } from "../../../shared/ui/Tabs";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Plus, Save } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/technical";
import { errorText } from "../../../shared/lib/errors";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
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

const EMPTY_EDITS: SheetCellEdits = {};

export default function SheetViewer({
  bytes,
  path,
  format,
  fitContent = false,
  onSaveBytes,
}: {
  bytes: Uint8Array;
  path?: string;
  format?: "csv" | "tsv";
  fitContent?: boolean;
  onSaveBytes?: (nextBytes: Uint8Array) => Promise<void>;
}) {
  useLocale();
  // State belongs to the bytes/format it was produced from, so a new source starts
  // from loading and the first sheet without a reset effect.
  const source = useMemo(() => ({}), [bytes, format]);
  const [loaded, setLoaded] = useState<SourceState | null>(null);
  const [chosen, setChosen] = useState<{ source: object; index: number } | null>(null);
  const [editsState, setEditsState] = useState<{ source: object; edits: SheetCellEdits } | null>(
    null,
  );
  const [extraDimsState, setExtraDimsState] = useState<{
    source: object;
    dims: Record<number, { rows: number; cols: number }>;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveErrorState, setSaveErrorState] = useState<{ source: object; message: string } | null>(
    null,
  );
  const state: State = loaded && loaded.source === source ? loaded.state : { status: "loading" };
  const active = chosen && chosen.source === source ? chosen.index : 0;
  const edits = editsState && editsState.source === source ? editsState.edits : EMPTY_EDITS;
  const extraDims = extraDimsState && extraDimsState.source === source ? extraDimsState.dims : {};
  const saveError =
    saveErrorState && saveErrorState.source === source ? saveErrorState.message : null;
  const setActive = (index: number) => setChosen({ source, index });
  const id = useId();
  const editable = Boolean(onSaveBytes && !fitContent);
  const dirty = Object.values(edits).some((sheet) => Object.keys(sheet).length > 0);

  const handleSave = useCallback(async () => {
    if (!onSaveBytes || !dirty || saving) return;
    setSaving(true);
    setSaveErrorState(null);
    try {
      const nextBytes = applySpreadsheetEdits(bytes, edits, { format, path });
      await onSaveBytes(nextBytes);
      setEditsState({ source, edits: {} });
    } catch (error) {
      setSaveErrorState({
        source,
        message: errorText(error),
      });
    } finally {
      setSaving(false);
    }
  }, [bytes, dirty, edits, format, onSaveBytes, path, saving, source]);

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

  useEffect(() => {
    const controller = new AbortController();
    loadSpreadsheet(bytes, controller.signal, undefined, undefined, format).then(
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
  }, [bytes, format, source]);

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
  const activeGrid: SparseSheet =
    !sheetEdits && rowCount === baseSheet.rowCount && colCount === baseSheet.columns.length
      ? baseSheet
      : {
          ...baseSheet,
          rowCount,
          columns,
          cells: sheetEdits ? { ...baseSheet.cells, ...sheetEdits } : baseSheet.cells,
        };

  const handleCellChange = (row: number, column: number, value: string) => {
    setEditsState((prev) => {
      const base = prev && prev.source === source ? prev.edits : {};
      return {
        source,
        edits: {
          ...base,
          [sheetIndex]: {
            ...base[sheetIndex],
            [`${row}:${column}`]: value,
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

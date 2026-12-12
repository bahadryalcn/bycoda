import { errorText } from "../../../shared/lib/errors";
import { selectAll } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { t, useLocale } from "../../../shared/i18n/technical";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { copyAsyncWithFeedback } from "./clipboard";
import { createEditorContextMenuItem } from "./editorContextMenuItem";
import { ContextMenu, type ContextMenuItem } from "../../../shared/ui/ContextMenu";
import {
  Copy,
  CornerDownRight,
  CursorMagicSelection,
  MessageSquarePlus,
  Save,
  Search,
  SquarePlus,
  Undo2,
  WandSparkles,
} from "../../../shared/ui/icons";
import { usePlatform } from "../../../shared/ui/shortcut";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import { editorCodeSelection, formatEditorSelectionCitation } from "../model/editorSelection";
import { requestAddToChat } from "../../sessions/public/quoteDraft";
import {
  sharedRedo,
  sharedRedoDepth,
  sharedUndo,
  sharedUndoDepth,
} from "../editor/editorSharedHistory";

export type EditorContextTarget = {
  x: number;
  y: number;
  view: EditorView;
  isCurrent: () => boolean;
  format?: () => void;
  save?: () => void;
};

export function EditorContextMenu({
  target,
  path,
  onClose,
  onError,
}: {
  target: EditorContextTarget;
  path: string;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  useLocale();
  const platform = usePlatform(),
    copyFeedback = useCopyFeedback({ resetKeys: [path] });
  const findShortcut = useKeybindingShortcut("Editor: Find");
  const item = createEditorContextMenuItem(platform);
  const { view } = target;
  const writable = () =>
    target.isCurrent() && !view.state.readOnly && view.state.facet(EditorView.editable);
  const selection = editorCodeSelection(view.state, path);
  const hasSelection = view.state.selection.ranges.some((range) => !range.empty);
  const items: ContextMenuItem[] = [
    item(
      "undo",
      t("Undo"),
      !writable() || sharedUndoDepth(view) === 0,
      "Mod+Z",
      <Undo2 className="icon-sm" strokeWidth={1.5} />,
    ),
    item(
      "redo",
      t("Redo"),
      !writable() || sharedRedoDepth(view) === 0,
      "Mod+Shift+Z",
      <Undo2 className="icon-sm -scale-x-100" strokeWidth={1.5} />,
    ),
    { kind: "sep" },
    item(
      "cut",
      t("Cut"),
      !writable() || !hasSelection,
      "Mod+X",
      <CornerDownRight className="icon-sm" strokeWidth={1.5} />,
    ),
    item("copy", t("Copy"), !hasSelection, "Mod+C", <Copy className="icon-sm" strokeWidth={1.5} />),
    item(
      "paste",
      t("Paste"),
      !writable(),
      "Mod+V",
      <SquarePlus className="icon-sm" strokeWidth={1.5} />,
    ),
    item(
      "select",
      t("Select all"),
      false,
      "Mod+A",
      <CursorMagicSelection className="icon-sm" strokeWidth={1.5} />,
    ),
    { kind: "sep" },
    item(
      "find",
      t("Find"),
      false,
      findShortcut ?? undefined,
      <Search className="icon-sm" strokeWidth={1.5} />,
    ),
    ...(target.format
      ? [
          item(
            "format",
            t("Format document"),
            !writable(),
            "Alt+Shift+F",
            <WandSparkles className="icon-sm" strokeWidth={1.5} />,
          ),
        ]
      : []),
    ...(target.save
      ? [
          item(
            "save",
            t("Save"),
            !writable(),
            "Mod+S",
            <Save className="icon-sm" strokeWidth={1.5} />,
          ),
        ]
      : []),
    ...(selection
      ? [
          { kind: "sep" } as ContextMenuItem,
          item(
            "chat",
            t("Add to chat"),
            false,
            "Mod+L",
            <MessageSquarePlus className="icon-sm" strokeWidth={1.5} />,
          ),
        ]
      : []),
  ];
  const pick = async (id: string) => {
    if (!target.isCurrent()) return;
    view.focus();
    if (id === "undo" && writable()) sharedUndo(view);
    if (id === "redo" && writable()) sharedRedo(view);
    if (id === "select") selectAll(view);
    if (id === "find") openSearchPanel(view);
    if (id === "format" && writable()) target.format?.();
    if (id === "save" && writable()) target.save?.();
    if (id === "chat" && selection)
      requestAddToChat(formatEditorSelectionCitation(selection), "plain");
    if (id === "copy" || id === "cut" || id === "paste") {
      const { doc, selection: ranges } = view.state;
      const stillCurrent = () =>
        writable() && view.state.doc === doc && view.state.selection.eq(ranges);
      try {
        if (id === "paste") {
          const text = await navigator.clipboard.readText();
          if (stillCurrent())
            view.dispatch(view.state.replaceSelection(text), {
              userEvent: "input.paste",
              scrollIntoView: true,
            });
        } else {
          const text = ranges.ranges
            .map((range) => view.state.sliceDoc(range.from, range.to))
            .join(view.state.lineBreak);
          const { copied, error } = await copyAsyncWithFeedback(copyFeedback.copyAsync, () =>
            navigator.clipboard.writeText(text),
          );
          if (!copied) throw error ?? new Error(t("Could not copy. Try again."));
          if (id === "cut" && stillCurrent())
            view.dispatch(view.state.replaceSelection(""), {
              userEvent: "delete.cut",
              scrollIntoView: true,
            });
        }
      } catch (error) {
        if (target.isCurrent()) onError(errorText(error));
      }
    }
  };
  return (
    <ContextMenu
      x={target.x}
      y={target.y}
      items={items}
      ariaLabel={t("Editor actions")}
      onClose={onClose}
      onPick={(id) => {
        onClose();
        void pick(id);
      }}
    />
  );
}

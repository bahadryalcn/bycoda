import { surfaceAttributes } from "../../../shared/ui/Surface";
import { LiveText } from "../../../shared/ui/LiveText";
import { Button } from "../../../shared/ui/Button";
import { Portal } from "../../../shared/ui/Portal";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { useT } from "../../../shared/i18n";
import {
  useCallback,
  memo,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ChevronDown, ChevronUp, RefreshCw, Search, X } from "../../../shared/ui/icons";
import type { Block } from "../model/session";
import {
  findTranscriptOccurrences,
  type TranscriptNavigate,
  type TranscriptOccurrence,
} from "../model/transcriptFind";
import { peekTranscriptJump, subscribeTranscriptJump } from "../model/transcriptJump";
import { keybindingPressed } from "../../settings/public/settings";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import type { ExpandingButtonGroupItem } from "../../../shared/ui/ButtonGroup";
import { useTranscriptFindHistory } from "./useTranscriptFindHistory";

type Props = {
  blocks: Block[];
  visible: boolean;
  focused: boolean;
  onNavigate: TranscriptNavigate;
  historyPage?: string;
  historyLoading?: boolean;
  historyLoadError?: string;
  retryHistory?: () => void;
  loadHistory?: (signal: AbortSignal) => Promise<number | void> | void;
  loadBlock?: (id: string, revision: number) => Promise<void> | void;
  /** Lets a jump from cross-session search open this find with its query. */
  sessionId?: string;
  side?: "left" | "right";
  /** Mount the action in the pane header while keeping search state with the transcript. */
  triggerContainer?: HTMLElement | null;
  /** Tells the owner when results depend on live text, so it can feed every frame. */
  onSearchingChange?: (searching: boolean) => void;
  /** Let the pane compose this action into its shared toolbar. */
  onTriggerChange?: (item: ExpandingButtonGroupItem | null) => void;
};

export const TranscriptFind = memo(function TranscriptFind({
  blocks,
  visible,
  focused,
  onNavigate,
  historyPage,
  historyLoading = false,
  historyLoadError,
  retryHistory,
  loadHistory,
  loadBlock,
  sessionId,
  side = "right",
  triggerContainer,
  onSearchingChange,
  onTriggerChange,
}: Props) {
  const t = useT();
  const findShortcut = useKeybindingShortcut("Editor: Find");
  const findLabel = t("Find in conversation");
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<TranscriptOccurrence | null>(null);
  const searching = visible && open && query.trim() !== "";
  const preview =
    searching && historyPage === undefined
      ? blocks.find((block) => block.remoteContent)
      : undefined;
  let cursor = searching ? historyPage : undefined;
  let read = loadHistory;
  if (preview?.remoteContent) {
    const { id, remoteContent } = preview;
    cursor = `block:${id}:${remoteContent.revision}`;
    read = loadBlock && (() => loadBlock(id, remoteContent.revision));
  }
  const history = useTranscriptFindHistory(cursor, read, historyLoading);
  const incomplete = cursor !== undefined || historyLoading || !!historyLoadError;
  const matches = searching ? findTranscriptOccurrences(blocks, query) : [];
  const active = Math.max(
    0,
    matches.findIndex(
      (match) => match.blockId === selection?.blockId && match.occurrence === selection.occurrence,
    ),
  );
  useEffect(() => {
    onSearchingChange?.(searching);
    return () => onSearchingChange?.(false);
  }, [searching, onSearchingChange]);
  const selected = matches.length ? matches[active] : undefined;
  const selectedId = selected?.blockId ?? null;
  const occurrence = selected?.occurrence;
  const jump = useSyncExternalStore(
    subscribeTranscriptJump,
    () => peekTranscriptJump(sessionId ?? ""),
    () => null,
  );
  const [adoptedJump, setAdoptedJump] = useState(0);

  const bar = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const openFind = useCallback(() => {
    if (!bar.current) opener.current = document.activeElement;
    setOpen(true);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }, []);
  useEffect(() => {
    if (!onTriggerChange) return;
    onTriggerChange(
      visible
        ? {
            id: "find-conversation",
            label: findLabel,
            shortcut: findShortcut,
            icon: <Search className="icon-sm" strokeWidth={1.5} />,
            onSelect: openFind,
            render: (renderTrigger) =>
              renderTrigger({
                "aria-expanded": open,
                onSelect: openFind,
              }),
          }
        : null,
    );
    return () => onTriggerChange(null);
  }, [onTriggerChange, visible, findLabel, findShortcut, open, openFind]);
  const closeFind = () => {
    // Return the keyboard to where Find was opened, unless the reader already moved it elsewhere.
    if (bar.current?.contains(document.activeElement) && opener.current instanceof HTMLElement)
      opener.current.focus({ preventScroll: true });
    opener.current = null;
    setOpen(false);
    onNavigate(null);
  };
  const canStep = (direction: number) =>
    matches.length > 0 && (!incomplete || !!matches[active + direction]);
  const step = (direction: number) => {
    if (!canStep(direction)) return;
    setSelection(matches[(active + direction + matches.length) % matches.length]);
  };

  // A result opened from the cross-session search arrives as a jump carrying
  // its query: show it here, on the matching block, so next/previous work.
  // A query this find would not match is left to the jump's own highlight.
  const jumpMatch =
    jump?.query && visible && adoptedJump !== jump.token
      ? findTranscriptOccurrences(blocks, jump.query).find(
          (match) => match.blockId === jump.blockId,
        )
      : undefined;
  if (jumpMatch && jump?.query) {
    setAdoptedJump(jump.token);
    setQuery(jump.query);
    setOpen(true);
    setSelection(jumpMatch);
  } else if (
    selected &&
    (selection?.blockId !== selectedId || selection.occurrence !== occurrence)
  ) {
    // Preserve the initial hit too when earlier pages shift its position in the list.
    setSelection(selected);
  }

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reveal the selected range after its transcript rows can mount
  useEffect(() => {
    if (!open || !visible) return;
    const frame = requestAnimationFrame(() => onNavigate(selectedId, query, occurrence));
    return () => cancelAnimationFrame(frame);
  }, [open, visible, selectedId, query, onNavigate, occurrence]);

  const onFindKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (!open && !event.metaKey && !event.ctrlKey && !event.altKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".cm-editor, .bycoda-terminal, [role='dialog'], [data-app-search]")) return;
    const mod = event.metaKey || event.ctrlKey;
    const defaultFind = mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f";
    if (keybindingPressed("Editor: Find", event, defaultFind)) {
      event.preventDefault();
      event.stopPropagation();
      openFind();
    } else if (defaultFind) {
      event.preventDefault();
      event.stopPropagation();
    } else if (
      open &&
      (event.key === "F3" || (mod && !event.altKey && event.key.toLowerCase() === "g"))
    ) {
      event.preventDefault();
      event.stopPropagation();
      step(event.shiftKey ? -1 : 1);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
    }
  });
  useEffect(() => {
    if (!visible || !focused) return;
    const onKey = (event: KeyboardEvent) => onFindKey(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [visible, focused]);

  if (!visible) return null;

  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      motion="none"
      iconOnly
      label={t("Find in conversation")}
      shortcut={findShortcut}
      aria-expanded={open}
      data-no-drag
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={openFind}
    >
      <Search className="icon-sm" strokeWidth={1.5} />
    </Button>
  );
  // Pane-hosted portal into the title bar's trigger slot, not an overlay.
  const headerTrigger =
    !onTriggerChange && triggerContainer ? (
      <Portal target={triggerContainer}>{trigger}</Portal>
    ) : null;

  if (!open) {
    if (onTriggerChange || triggerContainer !== undefined) return headerTrigger;
    return (
      <div
        className={`pointer-events-none absolute top-2 z-(--layer-pane-sheet) ${side === "left" ? "start-3" : "end-3"}`}
      >
        <div className="pointer-events-auto">{trigger}</div>
      </div>
    );
  }

  let countLabel = "";
  let retry: (() => void) | undefined;
  if (searching) {
    if (historyLoadError || history.failed) {
      retry = historyLoadError ? retryHistory : read && history.retry;
    }
    if (matches.length)
      countLabel = t("{p0} of {p1}", {
        p0: active + 1,
        p1: incomplete ? `${matches.length}+` : matches.length,
      });
    else if (historyLoadError || history.failed) countLabel = t("Search failed");
    else if (incomplete) countLabel = t("Searching…");
    else countLabel = t("No results");
  }
  const stepUnavailable = !searching
    ? t("Enter text to search for first.")
    : historyLoadError || history.failed
      ? t("Search failed")
      : incomplete
        ? t("Searching…")
        : t("No results");

  return (
    <>
      {headerTrigger}
      {/* The bar sits on the transcript column's edge (max-w-3xl, same end inset as the rows). */}
      <div className="pointer-events-none absolute inset-x-3 top-2 z-(--layer-pane-sheet) flex justify-center">
        <div
          className={`flex w-full max-w-3xl ${side === "left" ? "justify-start" : "justify-end pe-4"}`}
        >
          <div
            ref={bar}
            role="search"
            aria-label={t("Find in conversation")}
            {...surfaceAttributes(
              { variant: "floating", frame: "card", radius: "card", elevation: "floating" },
              "pointer-events-auto flex w-[min(360px,calc(100cqw-24px))] items-center gap-1 p-1",
            )}
          >
            <PopoverSearchHeader
              ref={input}
              label={t("Find in conversation")}
              value={query}
              autoFocus={false}
              divider={false}
              autoCorrect="off"
              autoCapitalize="off"
              onValueChange={(value) => {
                setQuery(value);
                setSelection(null);
              }}
              onSubmit={(event) => step("shiftKey" in event && event.shiftKey ? -1 : 1)}
              className="w-44"
              headerClassName="min-w-0 flex-1"
              trailing={
                <>
                  <LiveText
                    size="caption"
                    tone="secondary"
                    className="min-w-[10ch] shrink-0 whitespace-nowrap text-end tabular-nums"
                    text={countLabel}
                  />
                  {retry && (
                    <FindButton label={t("Retry")} onClick={retry}>
                      <RefreshCw className="icon-sm" strokeWidth={1.5} />
                    </FindButton>
                  )}
                  <FindButton
                    label={t("Previous match")}
                    shortcut="Shift+Enter / Shift+F3"
                    onClick={() => step(-1)}
                    disabledReason={canStep(-1) ? undefined : stepUnavailable}
                  >
                    <ChevronUp className="icon-sm" strokeWidth={1.5} />
                  </FindButton>
                  <FindButton
                    label={t("Next match")}
                    shortcut="Enter / F3"
                    onClick={() => step(1)}
                    disabledReason={canStep(1) ? undefined : stepUnavailable}
                  >
                    <ChevronDown className="icon-sm" strokeWidth={1.5} />
                  </FindButton>
                  <FindButton label={t("Close find")} shortcut="Esc" onClick={closeFind}>
                    <X className="icon-sm" strokeWidth={1.5} />
                  </FindButton>
                </>
              }
            />
          </div>
        </div>
      </div>
    </>
  );
});

function FindButton({
  label,
  shortcut,
  onClick,
  disabledReason,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabledReason?: string;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      iconOnly
      label={label}
      shortcut={shortcut}
      disabled={!!disabledReason}
      disabledReason={disabledReason}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

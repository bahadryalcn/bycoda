import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefCallback,
  type ReactNode,
  type RefObject,
  type FocusEvent,
} from "react";
import { defaultRangeExtractor, measureElement } from "@tanstack/react-virtual";
import { useCollectionVirtualizer } from "../../shared/hooks/useCollectionVirtualizer";
import { observeResize } from "../../shared/lib/observeResize";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { SessionListEntry } from "../../features/sessions/model/sessionFolders";
import type { FolderMoveTarget } from "../../features/sessions/model/sessionFolders";

export type FolderEntry = Extract<SessionListEntry, { kind: "folder" }>;

// Session cards include live status and actions; window them after roughly two viewports.
const SESSION_WINDOW_THRESHOLD = 20;
const INITIAL_WINDOW_ROWS = 16;

export function folderMoveTargetAt(
  x: number,
  y: number,
  list: HTMLElement | null,
): FolderMoveTarget | null {
  const el = document.elementFromPoint(x, y);
  if (!el || !list?.contains(el) || el.closest("[data-reminder-sessions], [data-settled-sessions]"))
    return null;
  if (el.closest('[data-session-section="reminders"], [data-session-section="settled"]'))
    return null;
  const folder = el.closest("[data-session-folder]") as HTMLElement | null;
  const ownerFolderId = (el.closest("[data-session-folder-owner]") as HTMLElement | null)?.dataset
    .sessionFolderOwner;
  if (ownerFolderId) return { kind: "into", id: ownerFolderId };
  if (el.closest('[data-session-section="pinned"]')) return { kind: "pinned" };
  const id = folder?.dataset.sessionFolder;
  if (folder && id) {
    const row = el.closest("[data-folder-row]");
    if (row && folder.contains(row) && row.closest("[data-session-folder]") === folder) {
      const rect = row.getBoundingClientRect();
      const at = rect.height > 0 ? (y - rect.top) / rect.height : 0.5;
      if (at < 0.28) return { kind: "beside", id, place: "before" };
      if (at > 0.72) return { kind: "beside", id, place: "after" };
    }
    return { kind: "into", id };
  }
  return el.closest("[data-pinned-sessions]") ? { kind: "pinned" } : { kind: "root" };
}
export type SessionListRow =
  | {
      kind: "folder";
      key: string;
      entry: FolderEntry;
      depth: number;
      groupSection?: "pinned";
      stripeAlt?: boolean;
    }
  | {
      kind: "group";
      key: string;
      entry:
        | Extract<SessionListEntry, { kind: "pinned" | "reminders" | "settled" }>
        | { kind: "working"; collapsed: boolean; sessions: SessionSummary[] }
        | { kind: "state"; collapsed: boolean; sessions: SessionSummary[] };
    }
  | {
      kind: "session";
      key: string;
      session: SessionSummary;
      section: "folder" | "pinned" | "working" | "reminders" | "settled" | "ungrouped";
      depth: number;
      folderId?: string;
      groupSection?: "pinned" | "working" | "reminders" | "settled";
      stripeAlt?: boolean;
      /** Opens a section that has no header row. */
      startsSection?: boolean;
    };
export type SessionListVirtualProps = {
  ref?: RefCallback<HTMLLIElement>;
  style?: CSSProperties;
  className?: string;
  "data-index"?: number;
  /** Draws the hairline above this row: it ends the Pinned block or opens the Settled shelf. */
  "data-section-break"?: "";
  /** Collapse key of the All sessions section this row heads. */
  "data-global-section"?: string;
  onFocusCapture?: () => void;
  onBlurCapture?: (event: FocusEvent<HTMLLIElement>) => void;
};

/**
 * `rowKey` names a session's row; a list that holds several computers' sessions keys by owner
 * and id, since two computers can use the same id.
 */
export function flattenSessionList(
  entries: readonly SessionListEntry[],
  expandCollapsed: boolean,
  rowKey: (session: SessionSummary) => string = (session) => `session:${session.id}`,
): SessionListRow[] {
  const rows: SessionListRow[] = [];
  let topFolderIndex = 0;
  let ungroupedSessionIndex = 0;
  const visitFolder = (
    entry: FolderEntry,
    depth: number,
    stripeAlt: boolean,
    groupSection?: "pinned",
  ) => {
    rows.push({
      kind: "folder",
      key: `folder:${entry.folder.id}`,
      entry,
      depth,
      groupSection,
      stripeAlt,
    });
    if (entry.folder.collapsed && !expandCollapsed) return;
    entry.folders.forEach((child, index) =>
      visitFolder(child, depth + 1, index % 2 === 1, groupSection),
    );
    entry.sessions.forEach((session, index) =>
      rows.push({
        kind: "session",
        key: rowKey(session),
        session,
        section: "folder",
        depth: depth + 1,
        folderId: entry.folder.id,
        groupSection,
        stripeAlt: index % 2 === 1,
      }),
    );
  };
  entries.forEach((entry) => {
    if (entry.kind === "folder") {
      visitFolder(entry, 0, topFolderIndex++ % 2 === 1);
      return;
    }
    if (entry.kind === "session") {
      rows.push({
        kind: "session",
        key: rowKey(entry.session),
        session: entry.session,
        section: "ungrouped",
        depth: 0,
        stripeAlt: ungroupedSessionIndex++ % 2 === 1,
      });
      return;
    }
    rows.push({ kind: "group", key: `group:${entry.kind}`, entry });
    if (entry.collapsed && !expandCollapsed) return;
    // Built-in groups (Pinned, Reminders, Settled) are not folders: their rows start flush.
    if (entry.kind === "pinned")
      entry.folders.forEach((folder, index) => visitFolder(folder, 0, index % 2 === 1, "pinned"));
    entry.sessions.forEach((session, index) =>
      rows.push({
        kind: "session",
        key: rowKey(session),
        session,
        section: entry.kind,
        depth: 0,
        groupSection: entry.kind,
        stripeAlt: index % 2 === 1,
      }),
    );
  });
  return rows;
}

const inPinnedBlock = (row: SessionListRow | { kind: "heading" }) =>
  row.kind === "group"
    ? row.entry.kind === "pinned"
    : (row.kind === "session" || row.kind === "folder") && row.groupSection === "pinned";

/** True for the first row after the Pinned block, status headers, headerless sections and shelves. */
export function startsSessionSection(
  rows: readonly (SessionListRow | { kind: "heading" })[],
  index: number,
): boolean {
  if (index === 0) return false;
  const row = rows[index];
  if (row.kind === "group" && row.entry.kind !== "pinned") return true;
  if (row.kind === "session" && row.startsSection) return true;
  return inPinnedBlock(rows[index - 1]) && !inPinnedBlock(row);
}

function observeListOffset(
  list: HTMLElement,
  root: HTMLElement,
  setOffset: (offset: number) => void,
) {
  const branches: HTMLElement[] = [];
  for (let node: HTMLElement | null = list; node && node !== root; node = node.parentElement)
    branches.push(node);
  let active = true;
  let queued = false;
  const measure = () => {
    if (queued || !active) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (active)
        setOffset(
          list.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop,
        );
    });
  };
  let preceding: Element[] = [];
  let stopSiblings: (() => void)[] = [];
  const trackSiblings = () => {
    const next: Element[] = [];
    for (const branch of branches)
      for (
        let sibling = branch.previousElementSibling;
        sibling;
        sibling = sibling.previousElementSibling
      )
        next.push(sibling);
    if (next.length === preceding.length && next.every((node, index) => node === preceding[index]))
      return;
    preceding = next;
    stopSiblings.forEach((stop) => stop());
    stopSiblings = next.map((node) => observeResize(node, measure));
    measure();
  };
  // Row churn lives inside the UL. Only changes among siblings of the UL or its ancestors
  // can change which elements precede it in the scroller.
  const mutations = new MutationObserver(trackSiblings);
  const stopParents = branches.map((branch) => {
    const parent = branch.parentElement!;
    mutations.observe(parent, { childList: true });
    let width: number | undefined;
    return observeResize(parent, (entry) => {
      if (width === entry.contentRect.width) return;
      width = entry.contentRect.width;
      measure();
    });
  });
  trackSiblings();
  if (!root.ownerDocument.defaultView?.ResizeObserver) measure();
  return () => {
    active = false;
    mutations.disconnect();
    stopSiblings.forEach((stop) => stop());
    stopParents.forEach((stop) => stop());
  };
}

type RenderedRow<Row> = {
  row: Row;
  renderRow: (row: Row, props: SessionListVirtualProps) => ReactNode;
  index: number;
  start: number;
  scrollMargin: number;
  enabled: boolean;
  sectionBreak: boolean;
  node: ReactNode;
};

/** Whether a row would render the same element: same row, renderer and position. */
function sameRenderedRow<Row>(a: RenderedRow<Row>, b: Omit<RenderedRow<Row>, "node">) {
  return (
    a.row === b.row &&
    a.renderRow === b.renderRow &&
    a.index === b.index &&
    a.start === b.start &&
    a.scrollMargin === b.scrollMargin &&
    a.enabled === b.enabled &&
    a.sectionBreak === b.sectionBreak
  );
}

/**
 * Outside the component on purpose: a cached row keeps its handlers, and a handler written inside
 * the component would keep that render's whole scope, with every session it listed.
 */
function rowFocusHandlers(
  key: string,
  setFocusedKey: (key: string | null) => void,
): Pick<SessionListVirtualProps, "onFocusCapture" | "onBlurCapture"> {
  return {
    onFocusCapture: () => setFocusedKey(key),
    onBlurCapture: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedKey(null);
    },
  };
}

export function SessionListWindow<Row extends SessionListRow | { kind: "heading"; key: string }>({
  rows,
  scrollRef,
  activeKey,
  activeRowKey,
  renderRow,
  inset = false,
}: {
  rows: readonly Row[];
  scrollRef: RefObject<HTMLDivElement | null>;
  activeKey: string | null;
  activeRowKey?: string | null;
  renderRow: (row: Row, props: SessionListVirtualProps) => ReactNode;
  /** A long list keeps the side inset of a short one. */
  inset?: boolean;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const renderedRowCache = useRef(new Map<string, RenderedRow<Row>>());
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const enabled = rows.length > SESSION_WINDOW_THRESHOLD;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- The ancestor scroll ref is attached after its children's layout effects on the first commit.
  useEffect(() => {
    setScrollElement(scrollRef.current);
  }, [scrollRef]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- track the window's offset in the existing sidebar scroller as its siblings resize
  useLayoutEffect(() => {
    const root = scrollElement;
    const list = listRef.current;
    if (!enabled || !root || !list) return;
    return observeListOffset(list, root, setScrollMargin);
  }, [enabled, scrollElement]);
  // oxlint-disable-next-line bycoda/compiler-owns-memo -- the restored scroll offset is a render-time DOM read; keep retained indexes stable between scroll events
  const rangeExtractor = useMemo(() => {
    const activeIndex =
      enabled && (activeRowKey != null || activeKey != null)
        ? rows.findIndex((row) =>
            activeRowKey != null
              ? row.key === activeRowKey
              : row.kind === "session" && row.session.id === activeKey,
          )
        : -1;
    const focusedIndex =
      enabled && focusedKey != null ? rows.findIndex((row) => row.key === focusedKey) : -1;
    return (range: Parameters<typeof defaultRangeExtractor>[0]) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          ...(activeIndex >= 0 ? [activeIndex] : []),
          ...(focusedIndex >= 0 ? [focusedIndex] : []),
        ]),
      ].sort((a, b) => a - b);
  }, [rows, enabled, activeKey, activeRowKey, focusedKey]);
  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this uncompiled scroll window must retain TanStack's measurement keys until the rows change
  const getItemKey = useMemo(() => (index: number) => rows[index].key, [rows]);
  const virtualizer = useCollectionVirtualizer({
    enabled,
    count: rows.length,
    getScrollElement: () => scrollElement,
    getItemKey,
    estimateSize: (index) => (rows[index].kind === "session" ? 56 : 42),
    measureElement: (element, entry, instance) => {
      const known = () => {
        const index = instance.indexFromElement(element);
        return (
          instance.itemSizeCache.get(instance.options.getItemKey(index)) ??
          instance.options.estimateSize(index)
        );
      };
      // Ref attachment runs during React's DOM writes. The observer delivers actual border boxes
      // together before paint, including when a previously measured row changes height.
      if (!entry && element.ownerDocument.defaultView?.ResizeObserver) return known();
      // Every row has content, so a zero box means the panel is hidden (another sidebar tab):
      // caching it would stack all rows at the top when the Sessions tab shows again.
      return measureElement(element, entry, instance) || known();
    },
    gap: 2,
    paddingStart: 6,
    paddingEnd: 40,
    scrollMargin,
    rangeExtractor,
  });
  let renderedRows: readonly { index: number; start: number }[] = enabled
    ? virtualizer.getVirtualItems()
    : rows.map((_, index) => ({ index, start: 0 }));
  if (enabled && !renderedRows.length) {
    // A restored or hidden sidebar can have a scroll offset before its viewport is measured.
    // The virtualizer already holds each row's estimated or measured start.
    const first = virtualizer.getVirtualItemForOffset(scrollElement?.scrollTop ?? 0);
    const startIndex = Math.min(first?.index ?? 0, rows.length - INITIAL_WINDOW_ROWS);
    renderedRows = rangeExtractor({
      startIndex,
      endIndex: startIndex + INITIAL_WINDOW_ROWS - 1,
      overscan: 0,
      count: rows.length,
    }).map((index) => virtualizer.measurementsCache[index]);
  }
  // Scrolling re-renders this window on every range change. A row whose inputs are unchanged
  // returns its previous element, so React skips it and only rows entering the range render.
  // The previous rows are read through the ref and never held in a variable: a cached row can keep
  // this scope, and each render would then keep the one before it, without end.
  const nextRows = new Map<string, RenderedRow<Row>>();
  const list = (
    <ul
      ref={listRef}
      data-session-list
      className="flex flex-col gap-0.5 p-1.5 pb-10"
      style={enabled ? { height: virtualizer.getTotalSize(), position: "relative" } : undefined}
    >
      {renderedRows.map((item) => {
        const row = rows[item.index];
        const sectionBreak = startsSessionSection(rows, item.index);
        const inputs = {
          row,
          renderRow,
          index: item.index,
          start: item.start,
          scrollMargin,
          enabled,
          sectionBreak,
        };
        const previous = renderedRowCache.current.get(row.key);
        if (previous && sameRenderedRow(previous, inputs)) {
          nextRows.set(row.key, previous);
          return previous.node;
        }
        const node = renderRow(row, {
          ref: enabled ? virtualizer.measureElement : undefined,
          "data-index": enabled ? item.index : undefined,
          "data-section-break": sectionBreak ? "" : undefined,
          className: enabled
            ? `absolute ${inset ? "inset-x-1.5" : "inset-x-0"} top-0 list-none`
            : sectionBreak
              ? "relative list-none"
              : undefined,
          style: enabled ? { transform: `translateY(${item.start - scrollMargin}px)` } : undefined,
          ...rowFocusHandlers(row.key, setFocusedKey),
        });
        nextRows.set(row.key, { ...inputs, node });
        return node;
      })}
    </ul>
  );
  renderedRowCache.current = nextRows;
  return list;
}

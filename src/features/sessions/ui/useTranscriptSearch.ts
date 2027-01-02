import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { shallowArrayEqual } from "../model/stableBlocks";
import {
  clearTranscriptHighlights,
  currentTranscriptRange,
  paintTranscriptHighlights,
  transcriptMutationNeedsRepaint,
  transcriptWordRanges,
} from "../model/transcriptHighlights";
import type { Block } from "../model/session";
import type { TranscriptNavigate } from "../model/transcriptFind";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { useStableValue } from "../../../shared/hooks/useStableValue";

type Options = {
  scroller: RefObject<HTMLDivElement | null>;
  visible: boolean;
  /** Parking drops the find state along with the scroller. */
  parked: boolean;
  busy: boolean;
  turns: Block[][];
  visibleTurns: Block[][];
  visibleTurnCount: number;
  openWork: Record<string, boolean>;
  setOpenWork: Dispatch<SetStateAction<Record<string, boolean>>>;
  prepareReveal: (blockId: string, query: string, occurrence: number) => boolean;
  findTurn: (blockId: string) => Block[] | undefined;
  onNavigateReady?: (navigate: TranscriptNavigate | null) => void;
};

/** A jump settles late: its lists lay out again once the reveal ends, and opened work unfolds for 350 ms. */
const ALIGN_MS = 500;
/** Keeps a match clear of the Find bar that floats over the transcript's top edge. */
const FIND_BAR_CLEARANCE = 64;
/** Input that means the reader, not Find, now decides what is in view. */
const READER_INPUT = ["wheel", "pointerdown", "touchstart", "keydown"] as const;

/** Opens the folded or shortened code block that hides the match. */
function openCodeAround(word: Range) {
  const shell = word.startContainer.parentElement?.closest<HTMLElement>(".markdown-code-shell");
  if (shell?.dataset.collapsed === "true")
    flushSync(() => shell.querySelector<HTMLButtonElement>(".markdown-code-toggle")?.click());
  if (shell?.dataset.clamped === "true")
    flushSync(() =>
      shell.querySelector<HTMLButtonElement>(".markdown-code-expand-bar button")?.click(),
    );
}

/** Brings the match into view inside every scroller between it and the transcript. */
function alignInnerScrollers(el: HTMLDivElement, word: Range) {
  for (
    let inner = word.startContainer.parentElement;
    inner && inner !== el;
    inner = inner.parentElement
  ) {
    const tall = inner.scrollHeight > inner.clientHeight + 1;
    const wide = inner.scrollWidth > inner.clientWidth + 1;
    if (!inner.clientHeight || (!tall && !wide)) continue;
    const style = getComputedStyle(inner);
    const box = inner.getBoundingClientRect();
    const match = word.getBoundingClientRect();
    if (
      tall &&
      /auto|scroll/.test(style.overflowY) &&
      (match.top < box.top || match.bottom > box.top + inner.clientHeight)
    )
      inner.scrollTop += match.top - box.top - inner.clientHeight / 3;
    if (
      wide &&
      /auto|scroll/.test(style.overflowX) &&
      (match.left < box.left || match.right > box.left + inner.clientWidth)
    )
      inner.scrollLeft += match.left - box.left - inner.clientWidth / 3;
  }
}

/** Scrolls the current result (or its turn) to just below the Find bar. */
function alignSearchTarget(el: HTMLDivElement, turnId: string, word: Range | null) {
  if (word) {
    openCodeAround(word);
    alignInnerScrollers(el, word);
  }
  const target =
    el.querySelector<HTMLElement>('[data-transcript-search-current="true"]') ??
    el.querySelector<HTMLElement>(`[data-transcript-turn="${CSS.escape(turnId)}"]`);
  if (!target) return;
  const wordRect = word?.getBoundingClientRect?.();
  const targetTop =
    wordRect && wordRect.height > 0 ? wordRect.top : target.getBoundingClientRect().top;
  const delta = targetTop - el.getBoundingClientRect().top - FIND_BAR_CLEARANCE;
  if (Math.abs(delta) > 2) el.scrollTop += delta;
}

/**
 * Find-in-conversation for the transcript: scrolls a result into view (opening
 * the folded work that holds it) and paints the matching words with the CSS
 * highlight API, keeping them current while the reply streams.
 */
export function useTranscriptSearch({
  scroller,
  visible,
  parked,
  busy,
  turns,
  visibleTurns,
  visibleTurnCount,
  openWork,
  setOpenWork,
  prepareReveal,
  findTurn,
  onNavigateReady,
}: Options) {
  const [searchCurrent, setSearchCurrent] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const searchOccurrence = useRef(0);
  const [wasParked, setWasParked] = useState(parked);
  if (wasParked !== parked) {
    setWasParked(parked);
    if (parked) {
      setSearchCurrent(null);
      setSearchQuery("");
    }
  }
  const highlightOwner = useRef(Symbol("transcript-search"));
  const background = useRef<{ query: string; matches: Range[] } | null>(null);
  // Streaming changes only the tail; explicit edits to older turns must still
  // refresh their cached find ranges even when the number of turns is unchanged.
  const searchHistory = useStableValue(
    searchQuery ? visibleTurns.slice(0, -1) : [],
    shallowArrayEqual,
  );
  const lastTurnId = turns[turns.length - 1]?.[0]?.id;

  const alignFrame = useRef(0);
  // The result still to bring into view: its text may mount, or its list settle, after the jump.
  const pendingTurn = useRef<string | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- discard the pending DOM alignment when this transcript unmounts
  useEffect(() => () => cancelAnimationFrame(alignFrame.current), []);
  const navigateToBlock: TranscriptNavigate = useStableCallback(
    (blockId: string | null, query = "", occurrence = 0) => {
      if (!blockId) {
        cancelAnimationFrame(alignFrame.current);
        pendingTurn.current = null;
        setSearchCurrent(null);
        setSearchQuery("");
        return true;
      }
      const turn = findTurn(blockId);
      if (!turn) return false;
      const turnId = turn[0].id;
      // Mount the target window and mark the match in one commit before reading its position.
      // Painting an intermediate old window stalls every jump.
      const found = flushSync(() => {
        if (!prepareReveal(blockId, query, occurrence)) return false;
        searchOccurrence.current = occurrence;
        setSearchCurrent(blockId);
        setSearchQuery(query);
        return true;
      });
      if (!found) return false;
      const el = scroller.current;
      if (!el) return false;
      // Work is unfolded only for a match it holds; a prompt or an answer is already in view.
      const shown = el.querySelector('[data-transcript-search-current="true"]');
      if (!openWork[turnId] && (!shown || shown.closest("[inert]")))
        flushSync(() =>
          setOpenWork((current) => (current[turnId] ? current : { ...current, [turnId]: true })),
        );
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
      let word: Range | null = null;
      const align = () => {
        // Walking a long reply is the expensive part: keep the range while its text is mounted.
        if (query && (!word?.startContainer.isConnected || word.collapsed)) {
          word = currentTranscriptRange(el, query, undefined, occurrence);
          if (visible && background.current?.query === query)
            paintTranscriptHighlights(highlightOwner.current, background.current.matches, word);
        }
        alignSearchTarget(el, turnId, word);
      };
      pendingTurn.current = turnId;
      align();
      cancelAnimationFrame(alignFrame.current);
      const started = monotonicNow();
      const settle = () => {
        if (pendingTurn.current !== turnId) return;
        align();
        if (elapsedSince(started) < ALIGN_MS) alignFrame.current = requestAnimationFrame(settle);
        else {
          alignFrame.current = 0;
          // Without a match yet, the text is still being rendered: the repaint below aligns it.
          if (!query || word) pendingTurn.current = null;
        }
      };
      alignFrame.current = requestAnimationFrame(settle);
      return true;
    },
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- expose this transcript's navigator to the find panel only while mounted
  useEffect(() => {
    onNavigateReady?.(navigateToBlock);
    return () => onNavigateReady?.(null);
  }, [navigateToBlock, onNavigateReady]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keep the document highlight registry in sync with mounted, changing transcript text
  useEffect(() => {
    const el = scroller.current;
    const owner = highlightOwner.current;
    if (!el || !visible || !searchQuery) {
      clearTranscriptHighlights(owner);
      return;
    }
    let frame = 0;
    let pending: MutationRecord[] = [];
    const content = el.querySelector("[data-transcript-content]");
    let tail: HTMLElement | null = null;
    let history: Range[] | undefined;
    const paint = (resetHistory = false) => {
      const nextTail = busy
        ? (content?.querySelector<HTMLElement>(".transcript-turn:last-child") ?? null)
        : null;
      if (nextTail !== tail) history = undefined;
      tail = nextTail;
      let result: ReturnType<typeof transcriptWordRanges>;
      const occurrence = searchOccurrence.current;
      if (tail) {
        if (resetHistory || !history) history = transcriptWordRanges(el, searchQuery, tail).matches;
        const live = transcriptWordRanges(tail, searchQuery, undefined, occurrence);
        result = {
          matches: [...history, ...live.matches],
          current: live.current ?? currentTranscriptRange(el, searchQuery, tail, occurrence),
        };
      } else {
        result = transcriptWordRanges(el, searchQuery, undefined, occurrence);
      }
      background.current = { query: searchQuery, matches: result.matches };
      paintTranscriptHighlights(owner, result.matches, result.current);
      if (pendingTurn.current && result.current && !alignFrame.current) {
        alignSearchTarget(el, pendingTurn.current, result.current);
        pendingTurn.current = null;
      }
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) pending.push(record);
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const changed = pending;
        pending = [];
        if (transcriptMutationNeedsRepaint(changed, searchQuery))
          paint(changed.some((record) => !tail?.contains(record.target)));
      });
    });
    // Folding, paging and rendering Markdown can change matching DOM without changing the query.
    // A streaming edit inside the same tail reuses the history ranges.
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    const readerTookOver = (event: Event) => {
      if (event.isTrusted) pendingTurn.current = null;
    };
    for (const type of READER_INPUT)
      el.ownerDocument.addEventListener(type, readerTookOver, { capture: true, passive: true });
    paint();
    return () => {
      observer.disconnect();
      for (const type of READER_INPUT)
        el.ownerDocument.removeEventListener(type, readerTookOver, { capture: true });
      if (frame) cancelAnimationFrame(frame);
      background.current = null;
      clearTranscriptHighlights(owner);
    };
  }, [scroller, visible, searchQuery, visibleTurnCount, searchHistory, lastTurnId, busy]);

  return { searchCurrent, searching: !!searchQuery };
}

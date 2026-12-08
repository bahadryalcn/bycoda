import type { TranscriptVirtualization } from "./transcriptVirtualization";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { innerScrollerTakes, useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import {
  firstTurnBelow,
  isNearBottom,
  NEAR_BOTTOM_PX,
  pinToBottom,
  READER_INPUT_MS,
  READER_MOTION_IDLE_FRAMES,
  READER_MOTION_MAX_MS,
  scrollClampedToBottom,
  syncTranscriptViewport,
  WHEEL_HOLD_MS,
} from "./transcriptScroll";
import { deferDuringResize, resizeGestureActive } from "../../../shared/lib/resizeGesture";
import { nextReadingHistory } from "./composerReading";
import { TranscriptRetentionContext } from "./TranscriptPool";
import { useTurnScrollAnchor } from "./useTurnScrollAnchor";
import { questionHeld, questionOffset } from "./transcriptQuestion";

type Options = {
  visible: boolean;
  /** The prompt that started the latest run. A steer joins that run, so it does not change this. */
  lastUserId: string | undefined;
  anchorTurn: boolean;
  /** The latest message's id when it is a steer: it adds to the run without moving the reader. */
  steerId?: string;
  /**
   * Runs between the "new prompt pins the end" step and the "tab opened" step
   * of the layout phase, so a prompt animation measures the freshly pinned rows.
   */
  onPromptChange?: (mounting: boolean, scroller: HTMLDivElement | null) => (() => void) | void;
  onJumpToBottomChange?: (show: boolean) => void;
  onJumpToBottomReady?: (jump: (() => void) | null) => void;
  /**
   * The reader is away from the end by their own scrolling, not because content
   * grew or the viewport resized. Latched: it only clears when following resumes.
   */
  onReadingChange?: (reading: boolean) => void;
  onScrollerChange?: (el: HTMLDivElement | null) => void;
  virtualization?: TranscriptVirtualization;
};

export type TranscriptFollow = ReturnType<typeof useTranscriptFollow>;

/**
 * Owns the transcript scroller and decides where it sits: following the end of
 * streamed output until the reader scrolls away, pinning on a new prompt or a
 * reopened tab, and reporting the jump-to-bottom state to the pane. The refs
 * are returned so paging and turn rendering cooperate with the same state.
 * A retained position is re-applied by `useTranscriptCheckpointRestore`.
 */
export function useTranscriptFollow({
  visible,
  lastUserId,
  anchorTurn,
  steerId,
  onPromptChange,
  onJumpToBottomChange,
  onJumpToBottomReady,
  onReadingChange,
  onScrollerChange,
  virtualization,
}: Options) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const scroller = useRef<HTMLDivElement>(null);
  const retention = useContext(TranscriptRetentionContext);
  const retained = retention?.read();
  const restoreCheckpoint = useRef(retained?.scrollTop !== undefined ? { ...retained } : undefined);
  const restoringCheckpoint = useRef(retained?.scrollTop !== undefined);
  const stickToBottom = useRef(retained?.bottomFollow ?? true);
  const showJumpRef = useRef(false);
  const readingRef = useRef(false);
  const distanceFromBottom = useRef(0);
  // Where the open question's top edge sat in the window at the last settled position.
  const questionTop = useRef<number | null>(null);
  const wheelHold = useRef(0);
  // Reader input that can scroll the transcript: a held pointer or touch
  // (scrollbar drag, swipe), or a recent key, wheel or released gesture. `upTop` is the
  // offset of an upward motion that input started, while it is still moving up.
  const readerInput = useRef({
    held: false,
    until: 0,
    upTop: -Infinity,
    idleFrames: 0,
    motionAt: 0,
    motionEl: null as HTMLElement | null,
  });
  const scrollGeometry = useRef<{
    el: HTMLElement;
    top: number;
    height: number;
    viewport: number;
  } | null>(null);
  const prependHeight = useRef<number | null>(null);
  const wasVisible = useRef(false);
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const checkpointUserId = useRef(lastUserId);
  // `null` until the first prompt is handled, so the first layout pass pins the end.
  const pinnedUserId = useRef<string | undefined | null>(null);
  const wasAnchored = useRef(anchorTurn);

  const setShowJump = useCallback(
    (show: boolean) => {
      if (showJumpRef.current === show) return;
      showJumpRef.current = show;
      // The Jump to latest pill floats over the pane's bottom edge; the styles leave room under the last row.
      scroller.current?.toggleAttribute("data-jump-pill", show);
      onJumpToBottomChange?.(show);
    },
    [onJumpToBottomChange],
  );

  // Reading mode follows the reader's intent (`stickToBottom`), latched with a
  // distance gate. It must not follow geometry: the composer resizing because of
  // it would otherwise move the scroll distance and toggle it back.
  const publishReading = useCallback(
    (el: HTMLElement, distance = el.scrollHeight - el.scrollTop - el.clientHeight) => {
      const next = nextReadingHistory(readingRef.current, {
        following: stickToBottom.current,
        distance,
      });
      if (next === readingRef.current) return;
      readingRef.current = next;
      onReadingChange?.(next);
    },
    [onReadingChange],
  );

  const rememberScroll = useCallback(
    (el: HTMLElement) => {
      const topOffset = el.scrollTop;
      const height = el.scrollHeight;
      const viewport = el.clientHeight;
      publishReading(el, height - topOffset - viewport);
      questionTop.current = questionOffset(el);
      scrollGeometry.current = { el, top: topOffset, height, viewport };
      if (!retention || restoringCheckpoint.current || !el.isConnected || !viewport) return;
      // Following the end restores by pinning to the bottom; skip the per-turn
      // layout reads on every streamed resize while that is all a restore needs.
      if (stickToBottom.current) {
        retention.update({ scrollTop: topOffset, bottomFollow: true });
        return;
      }
      const top = el.getBoundingClientRect().top;
      const anchor = firstTurnBelow(
        el.querySelectorAll<HTMLElement>("[data-transcript-turn]"),
        top,
      );
      // Only a row inside a virtualized turn is kept, so skip the per-row
      // layout reads entirely while no turn is virtualized.
      const candidate = el.querySelector('[data-transcript-virtualized-turn="true"]')
        ? virtualization?.firstVisibleRow(el)
        : undefined;
      const row = candidate?.closest('[data-transcript-virtualized-turn="true"]')
        ? candidate
        : undefined;
      retention.update({
        virtualAnchorBlockId: row?.dataset.transcriptVirtualBlockId,
        virtualAnchorOffset: row ? row.getBoundingClientRect().top - top : undefined,
        anchorId: anchor?.dataset.transcriptTurn,
        anchorOffset: anchor ? anchor.getBoundingClientRect().top - top : 0,
        scrollTop: topOffset,
        bottomFollow: stickToBottom.current,
      });
    },
    [publishReading, retention, virtualization],
  );

  const hasReaderInput = useStableCallback(() => {
    const input = readerInput.current;
    const now = performance.now();
    if (input.held || input.until > now) return true;
    // Use the live offset before or after the motion listener records this event.
    const el = scroller.current;
    return (
      el !== null &&
      el === input.motionEl &&
      input.upTop !== -Infinity &&
      now - input.motionAt < READER_MOTION_MAX_MS &&
      el.scrollTop <= input.upTop
    );
  });

  const syncPinned = useCallback(
    (el: HTMLElement) => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const previous = scrollGeometry.current;
      // Content growth and folding also queue scroll events. They must not
      // cancel following before ResizeObserver gets a chance to pin the end.
      // A stable layout moving upward also covers scrollbar/touch/keyboard
      // navigation, including movement inside the near-bottom margin.
      const scrolledUp =
        !!previous &&
        previous.el === el &&
        previous.height === el.scrollHeight &&
        previous.viewport === el.clientHeight &&
        el.scrollTop < previous.top;
      // Scrolling up inside the bottom margin is the reader leaving. Pinning
      // again here would snap each streamed chunk back down under the wheel.
      const layoutChanged =
        !!previous &&
        previous.el === el &&
        (previous.height !== el.scrollHeight || previous.viewport !== el.clientHeight);
      // A browser scroll event can report an earlier offset even in stable layout.
      // Leave the latest message only when a reader gesture explains the movement.
      if (stickToBottom.current && scrolledUp && !hasReaderInput()) {
        pinToBottom(el);
        distanceFromBottom.current = 0;
        rememberScroll(el);
        return;
      }
      // Scrolling down onto the end while a row below the transcript appears
      // arrives at the end, whether the scroll used the layout before or after.
      const reachedEnd =
        !stickToBottom.current &&
        !!previous &&
        previous.el === el &&
        layoutChanged &&
        el.scrollTop > previous.top &&
        distance < distanceFromBottom.current &&
        (distance < 1 || Math.abs(previous.height - previous.viewport - el.scrollTop) < 1);
      const clamped = !!previous && scrollClampedToBottom(el, previous.top);
      const leaving =
        scrolledUp || (!stickToBottom.current && distance > distanceFromBottom.current);
      const near = stickToBottom.current
        ? !scrolledUp
        : reachedEnd ||
          (!layoutChanged &&
            !clamped &&
            isNearBottom(el) &&
            !leaving &&
            !!previous &&
            el.scrollTop > previous.top);
      stickToBottom.current = near;
      if (reachedEnd) pinToBottom(el);
      distanceFromBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight;
      rememberScroll(el);
      setShowJump(!near);
    },
    [hasReaderInput, rememberScroll, setShowJump],
  );

  const jumpToBottom = useCallback(() => {
    wheelHold.current = 0;
    readerInput.current.until = 0;
    readerInput.current.upTop = -Infinity;
    stickToBottom.current = true;
    distanceFromBottom.current = 0;
    setShowJump(false);
    const el = scroller.current;
    syncTranscriptViewport(el);
    pinToBottom(el);
    if (el) rememberScroll(el);
  }, [rememberScroll, setShowJump]);

  const setScroller = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      setScrollerEl(el);
      lockOverscroll(el);
    },
    [lockOverscroll],
  );

  useEffect(() => {
    onJumpToBottomReady?.(jumpToBottom);
    return () => onJumpToBottomReady?.(null);
  }, [jumpToBottom, onJumpToBottomReady]);

  // A pooled transcript outlives its pane; tell each new owner where it stands.
  useEffect(() => {
    onJumpToBottomChange?.(showJumpRef.current);
  }, [onJumpToBottomChange]);
  useEffect(() => {
    onReadingChange?.(readingRef.current);
    return () => onReadingChange?.(false);
  }, [onReadingChange]);

  useLayoutEffect(() => {
    onScrollerChange?.(scrollerEl);
    return () => onScrollerChange?.(null);
  }, [onScrollerChange, scrollerEl]);

  useEffect(() => {
    const input = readerInput.current;
    if (!visible || !scrollerEl) {
      input.upTop = -Infinity;
      return;
    }
    syncPinned(scrollerEl);
    // An upward wheel, key or released drag can start an animated scroll that outlasts the
    // input window: Linux WebKit painted no frame for seconds, then reached the top in one.
    // The motion stays the reader's while it keeps moving up. It is bounded by painted
    // frames, not time, so a stalled page keeps it; an absolute cap, a hidden page, a scroll
    // that does not move up or any other input end it.
    let motionFrame: number | undefined;
    const endMotion = () => {
      input.upTop = -Infinity;
      if (motionFrame !== undefined) cancelAnimationFrame(motionFrame);
      motionFrame = undefined;
    };
    const watchMotion = () => {
      motionFrame = requestAnimationFrame(() => {
        motionFrame = undefined;
        if (++input.idleFrames >= READER_MOTION_IDLE_FRAMES || document.hidden) endMotion();
        else if (input.upTop !== -Infinity) watchMotion();
      });
    };
    // A reinstall (new callbacks) continues a motion already under way on this element.
    if (input.motionEl !== scrollerEl) input.upTop = -Infinity;
    else if (input.upTop !== -Infinity) watchMotion();
    const onScroll = () => {
      const top = scrollerEl.scrollTop;
      if (top < input.upTop && performance.now() - input.motionAt < READER_MOTION_MAX_MS) {
        input.upTop = top;
        input.idleFrames = 0;
      } else if (top !== input.upTop) endMotion();
      if (scrollerEl.isConnected && scrollerEl.clientHeight > 0) syncPinned(scrollerEl);
    };
    const onVisibility = () => {
      if (document.hidden) endMotion();
    };
    const recentInput = () => {
      input.until = performance.now() + READER_INPUT_MS;
    };
    const upwardMotion = () => {
      input.upTop = scrollerEl.scrollTop;
      input.motionEl = scrollerEl;
      input.motionAt = performance.now();
      input.idleFrames = 0;
      if (motionFrame === undefined) watchMotion();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest('input, textarea, [contenteditable="true"]') ||
          (target !== document.body && !scrollerEl.contains(target)))
      )
        return;
      if (
        ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
        (event.key === " " && event.shiftKey)
      ) {
        recentInput();
        upwardMotion();
      } else endMotion();
    };
    const holdInput = () => {
      input.held = true;
    };
    const releaseInput = () => {
      if (!input.held) return;
      input.held = false;
      recentInput();
      // A released swipe or scrollbar drag on the transcript can keep moving (momentum).
      upwardMotion();
    };
    let release: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      const inner = innerScrollerTakes(scrollerEl, e);
      if (inner || e.ctrlKey || e.shiftKey || (e.deltaY === 0 && e.deltaX !== 0)) {
        endMotion();
        return;
      }
      if (e.deltaY < 0) upwardMotion();
      else endMotion();
      if (e.deltaY < 0) {
        recentInput();
        stickToBottom.current = false;
        setShowJump(true);
        publishReading(scrollerEl);
      } else if (e.deltaY > 0) {
        // This newer downward gesture supersedes a recent upward/key intent.
        // While away, following stays paused until a scroll actually reaches
        // the end. Once there, an old programmatic offset is not a new retreat.
        input.until = 0;
        // Already at the very end, there is no scroll event to say the reader
        // came back (a compact composer can leave the position clamped there).
        if (
          !stickToBottom.current &&
          scrollerEl.scrollHeight - scrollerEl.scrollTop - scrollerEl.clientHeight < 1
        ) {
          stickToBottom.current = true;
          distanceFromBottom.current = 0;
          setShowJump(false);
          rememberScroll(scrollerEl);
        }
      } else {
        // A directionless trackpad event can precede an off-thread scroll.
        // Wait for its direction before following new output.
        recentInput();
        wheelHold.current = performance.now() + WHEEL_HOLD_MS;
        clearTimeout(release);
        release = setTimeout(() => {
          if (!scrollerEl.isConnected) return;
          syncPinned(scrollerEl);
          if (stickToBottom.current) {
            pinToBottom(scrollerEl);
            rememberScroll(scrollerEl);
          }
        }, WHEEL_HOLD_MS);
      }
    };
    scrollerEl.addEventListener("scroll", onScroll, { passive: true });
    scrollerEl.addEventListener("wheel", onWheel, { passive: true });
    scrollerEl.addEventListener("pointerdown", holdInput);
    scrollerEl.addEventListener("touchstart", holdInput, { passive: true });
    window.addEventListener("pointerup", releaseInput, true);
    window.addEventListener("pointercancel", releaseInput, true);
    window.addEventListener("touchend", releaseInput, true);
    window.addEventListener("touchcancel", releaseInput, true);
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(release);
      scrollerEl.removeEventListener("scroll", onScroll);
      scrollerEl.removeEventListener("wheel", onWheel);
      scrollerEl.removeEventListener("pointerdown", holdInput);
      scrollerEl.removeEventListener("touchstart", holdInput);
      window.removeEventListener("pointerup", releaseInput, true);
      window.removeEventListener("pointercancel", releaseInput, true);
      window.removeEventListener("touchend", releaseInput, true);
      window.removeEventListener("touchcancel", releaseInput, true);
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("visibilitychange", onVisibility);
      // Stop watching only; a reinstall on the same element continues the motion.
      if (motionFrame !== undefined) cancelAnimationFrame(motionFrame);
    };
  }, [publishReading, rememberScroll, scrollerEl, setShowJump, syncPinned, visible]);

  // Activity replays layout effects whenever a hidden transcript is revealed;
  // only a prompt this transcript has not pinned yet moves the reader.
  useLayoutEffect(() => {
    if (pinnedUserId.current === lastUserId) return;
    const unknownPrompt = pinnedUserId.current === undefined;
    pinnedUserId.current = lastUserId;
    // The loaded part of a long run can hold no message until a steer names the run's prompt.
    if (unknownPrompt && steerId) return;
    if (restoreCheckpoint.current && lastUserId === checkpointUserId.current) return;
    // A dropped checkpoint's anchor must not stay a reveal target.
    virtualization?.settleReveal(restoreCheckpoint.current?.virtualAnchorBlockId);
    restoreCheckpoint.current = undefined;
    restoringCheckpoint.current = false;
    stickToBottom.current = true;
    setShowJump(false);
    const el = scroller.current;
    syncTranscriptViewport(el);
    pinToBottom(el);
    if (el) rememberScroll(el);
  }, [lastUserId, rememberScroll, setShowJump, steerId, virtualization]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- pins the transcript DOM to its real end before paint when the reserved turn height is released
  useLayoutEffect(() => {
    const released = wasAnchored.current && !anchorTurn;
    wasAnchored.current = anchorTurn;
    const el = scroller.current;
    if (!released || !visible || !el || !stickToBottom.current) return;
    if (performance.now() < wheelHold.current || questionHeld(el, true)) return;
    pinToBottom(el);
    distanceFromBottom.current = 0;
    rememberScroll(el);
  }, [anchorTurn, rememberScroll, visible]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resizes the reserved space in the DOM before paint when a steer moves it to a new last turn
  useLayoutEffect(() => {
    if (steerId) syncTranscriptViewport(scroller.current);
  }, [steerId]);

  // Only a new prompt starts the motion; later renders must not replay it.
  const introducedPromptMount = useRef(false);
  useLayoutEffect(() => {
    const mounting = !introducedPromptMount.current;
    introducedPromptMount.current = true;
    return onPromptChange?.(mounting, scroller.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastUserId]);

  // Activity hides a transcript by running effect cleanups, without a render
  // where `visible` is false, so the next reveal must count as opening.
  useLayoutEffect(
    () => () => {
      wasVisible.current = false;
    },
    [],
  );

  useLayoutEffect(() => {
    const opened = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!opened) return;
    const el = scroller.current;
    if (!el) return;
    syncTranscriptViewport(el);
    // A tab hidden with `display: none` keeps its offset; parking detaches the
    // scroller, which drops it.
    const kept = scrollGeometry.current;
    const dropped = kept?.el === el && Math.abs(el.scrollTop - kept.top) > 1;
    // Only pin when the scroller looks empty after being hidden.
    if (el.scrollHeight <= el.clientHeight + NEAR_BOTTOM_PX) {
      stickToBottom.current = true;
      setShowJump(false);
      pinToBottom(el);
      publishReading(el);
    } else if (dropped && stickToBottom.current) {
      pinToBottom(el);
      rememberScroll(el);
    } else if (dropped) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - distanceFromBottom.current);
    }
  }, [publishReading, rememberScroll, visible, setShowJump]);

  // The one place that follows streamed content to the bottom. Observer
  // callbacks run after layout and before paint, so the pin lands in the same
  // frame as the content and reads geometry the browser has already computed.
  // A layout effect keyed on `blocks` would force a second layout per frame.
  useLayoutEffect(() => {
    const el = scrollerEl;
    const inner = el?.querySelector("[data-transcript-content]");
    if (!visible || !el || !inner) return;
    // A live resize runs this once more at its end for the padding refresh and bookkeeping.
    const settle = deferDuringResize(() => onResize());
    const onResize = (entries?: ResizeObserverEntry[]) => {
      // A parked transcript's scroller is detached and measures zero.
      if (!el.isConnected) return;
      const live = resizeGestureActive();
      // The padding only changes with the container, never with its content.
      syncTranscriptViewport(
        el,
        !live && (!entries || entries.some((entry) => entry.target === el)),
      );
      if (live) settle();
      // The reader is working in the open question: its top edge stays where it was, whatever
      // grew above it (streamed text) or inside it (typing, another step).
      if (questionHeld(el, stickToBottom.current)) {
        const before = questionTop.current;
        const now = questionOffset(el);
        if (before !== null && now !== null && now !== before) el.scrollTop += now - before;
        rememberScroll(el);
        return;
      }
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (stickToBottom.current) {
        if (performance.now() < wheelHold.current) return;
        pinToBottom(el);
        distanceFromBottom.current = 0;
        rememberScroll(el);
        return;
      }
      distanceFromBottom.current = distance;
      // Anchor bookkeeping walks every turn; the reader is not moving mid-drag.
      if (live) return;
      rememberScroll(el);
      // While paused, removing the jump pill on resize drops its 4rem bottom padding and
      // clamps scrollTop backward whenever the reader sits inside that clearance.
      if (!isNearBottom(el)) setShowJump(true);
      else if (el.scrollTop === 0) setShowJump(false);
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(inner, { box: "border-box" });
    observer.observe(el);
    onResize();
    return () => {
      settle.cancel();
      observer.disconnect();
    };
  }, [rememberScroll, scrollerEl, setShowJump, visible]);

  useTurnScrollAnchor(scrollerEl, visible, stickToBottom, rememberScroll, virtualization);

  return {
    scroller,
    scrollerEl,
    setScroller,
    stickToBottom,
    distanceFromBottom,
    prependHeight,
    wasVisible,
    rememberScroll,
    setShowJump,
    restoreCheckpoint,
    restoringCheckpoint,
    hasReaderInput,
    virtualization,
  };
}

export { firstTurnBelow };

/**
 * Re-applies the retained scroll position once the rows exist. Declared after
 * paging so it runs last in the layout phase, as the final word on position:
 * it keeps correcting for delayed markdown/highlight layout until the reader
 * takes over or a second passes.
 */
export function useTranscriptCheckpointRestore(
  follow: TranscriptFollow,
  visible: boolean,
  lastUserId: string | undefined,
) {
  const {
    scroller: scrollerRef,
    scrollerEl,
    stickToBottom: stickToBottomRef,
    distanceFromBottom: distanceFromBottomRef,
    rememberScroll,
    setShowJump,
    restoreCheckpoint: restoreCheckpointRef,
    restoringCheckpoint: restoringCheckpointRef,
    virtualization,
  } = follow;
  useLayoutEffect(() => {
    const checkpoint = restoreCheckpointRef.current;
    const el = scrollerRef.current;
    if (!visible || !el || !checkpoint) return;
    let frame = 0;
    const restore = () => {
      if (!el.clientHeight) return;
      stickToBottomRef.current = checkpoint.bottomFollow ?? true;
      if (stickToBottomRef.current) pinToBottom(el);
      else {
        const row = checkpoint.virtualAnchorBlockId
          ? [...el.querySelectorAll<HTMLElement>("[data-transcript-virtual-block-id]")].find(
              (node) => node.dataset.transcriptVirtualBlockId === checkpoint.virtualAnchorBlockId,
            )
          : undefined;
        const anchor =
          row ??
          [...el.querySelectorAll<HTMLElement>("[data-transcript-turn]")].find(
            (node) => node.dataset.transcriptTurn === checkpoint.anchorId,
          );
        el.scrollTop = anchor
          ? el.scrollTop +
            anchor.getBoundingClientRect().top -
            el.getBoundingClientRect().top -
            (row ? (checkpoint.virtualAnchorOffset ?? 0) : (checkpoint.anchorOffset ?? 0))
          : (checkpoint.scrollTop ?? 0);
      }
      distanceFromBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowJump(!stickToBottomRef.current);
      // Save geometry only after the checkpoint has been applied.
      restoringCheckpointRef.current = false;
      rememberScroll(el);
    };
    restore();
    frame = requestAnimationFrame(restore);
    const observer = new ResizeObserver(restore);
    const content = el.querySelector("[data-transcript-content]");
    if (content) observer.observe(content);
    const stop = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
    const finish = () => {
      // The restored row no longer needs to be forced mounted or its group open.
      virtualization?.settleReveal(checkpoint.virtualAnchorBlockId);
      restoreCheckpointRef.current = undefined;
      restoringCheckpointRef.current = false;
      stop();
    };
    // Compensate delayed markdown/highlight layout, until the reader takes over.
    const timeout = setTimeout(finish, 1000);
    el.addEventListener("wheel", finish, { passive: true });
    el.addEventListener("pointerdown", finish);
    el.addEventListener("keydown", finish);
    return () => {
      // Activity and StrictMode replay effects. Keep the checkpoint until a
      // completed restore or reader interaction, rather than clearing on replay.
      stop();
      clearTimeout(timeout);
      el.removeEventListener("wheel", finish);
      el.removeEventListener("pointerdown", finish);
      el.removeEventListener("keydown", finish);
    };
  }, [
    lastUserId,
    rememberScroll,
    scrollerRef,
    scrollerEl,
    setShowJump,
    stickToBottomRef,
    distanceFromBottomRef,
    restoreCheckpointRef,
    restoringCheckpointRef,
    virtualization,
    visible,
  ]);
}

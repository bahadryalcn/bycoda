import type { Element, ElementContent, Root } from "hast";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { requestPacedFrame } from "../../../shared/lib/pacedFrame";
import { usePresentationVisible } from "./presentationVisibility";
import { isWordFadeSpace as isSpace, WordFadeSegments } from "./wordFadeSegments";

/*
 * Streaming prose, paced. Tokens land in uneven bursts; read straight off the
 * wire, whole clauses pop in at once and then nothing for a beat. Instead the
 * text is let out a word at a time at a steady rate that closes on whatever
 * has arrived, and each word fades in as it is let out (the fade itself is
 * `.word-fading [data-word-fade]` in index.css), so the reply grows with a
 * soft leading edge rather than a ragged one.
 */

/** How long one word takes to fade in; matches `word-fade-in` in index.css. */
export const WORD_FADE_MS = 320;
/**
 * Words let out in the same step start one after another, this far apart, so
 * a burst reads left to right instead of landing as one block.
 */
export const WORD_STAGGER_MS = 16;
/** The latest a word in a burst starts, so a long burst never trails behind. */
export const WORD_STAGGER_MAX_MS = 60;
/** How long a word keeps its span: its latest start plus its fade. */
export const WORD_FADE_TOTAL_MS = WORD_FADE_MS + WORD_STAGGER_MAX_MS;
const staggerDelay = (place: number) => Math.min(place * WORD_STAGGER_MS, WORD_STAGGER_MAX_MS);
/**
 * The slowest the reveal goes, in characters a second, so the tail of a
 * finished reply never crawls out.
 */
const REVEAL_MIN_CPS = 90;
/**
 * The reveal closes on what has arrived over about this long, so a steady
 * stream runs this far behind the wire and a burst spreads over it.
 */
const REVEAL_CATCHUP_S = 0.22;
/**
 * How long a word still being written is held back once the reveal has
 * caught up to it. Past this the stream has paused on it, so it shows as is.
 */
const REVEAL_HOLD_MS = 150;
export const REVEAL_MAX_BACKLOG = 4096;
export const REVEAL_MAX_LAG_MS = 500;
export const MAX_PACED_TEXT_CHARS = 32 * 1024;

// All visible replies advance in one browser callback, so React can batch their
// updates. Keep no idle frame alive once every reply has caught up or unmounted.
const revealFrames = new Set<(now: number) => boolean>();
/** Cancels the pending reveal frame; undefined while no loop runs. */
let cancelRevealFrame: (() => void) | undefined;
/**
 * The reveal re-renders at most about 24 Hz. Each step re-runs the markdown
 * pipeline on the open block, which is the main cost of a streaming reply. The
 * speed is time-based (characters per elapsed second, see `tick`), so a lower
 * frame rate reveals the same text per second, just in slightly larger steps.
 */
const REVEAL_FRAME_MS = 41;
/**
 * At most this many of the newest words animate; older fresh words show as
 * plain text. Bounds the animated elements, and so compositor layers, per frame.
 */
export const MAX_FADING_WORDS = 6;
let lastRevealRun = -Infinity;
/** The wait for the next step sleeps on a timer; only the due step takes a display frame. */
function requestRevealFrame() {
  cancelRevealFrame = requestPacedFrame(runRevealFrame, lastRevealRun + REVEAL_FRAME_MS);
}
function runRevealFrame(now: number) {
  cancelRevealFrame = undefined;
  const since = now - lastRevealRun;
  if (since >= 0 && since < REVEAL_FRAME_MS) {
    requestRevealFrame();
    return;
  }
  lastRevealRun = now;
  for (const tick of revealFrames) {
    if (!tick(now)) revealFrames.delete(tick);
  }
  if (revealFrames.size) requestRevealFrame();
}

function subscribeRevealFrame(tick: (now: number) => boolean) {
  revealFrames.add(tick);
  if (!cancelRevealFrame) {
    // A fresh loop advances on its first frame.
    lastRevealRun = -Infinity;
    requestRevealFrame();
  }
  return () => {
    revealFrames.delete(tick);
    if (!revealFrames.size) {
      cancelRevealFrame?.();
      cancelRevealFrame = undefined;
    }
  };
}

/**
 * Where to stop revealing `text` for a reveal that has reached `at`: the end
 * of the word `at` falls in, so a word is never shown half written. A stream
 * still mid-word holds back at the last whole word; a finished one runs out.
 */
export function revealEnd(text: string, at: number, streaming: boolean): number {
  for (let i = Math.max(0, Math.ceil(at)); i < text.length; i++) {
    if (isSpace(text.charCodeAt(i))) return i;
  }
  if (!streaming) return text.length;
  let end = text.length;
  while (end > 0 && !isSpace(text.charCodeAt(end - 1))) end--;
  return end;
}

/**
 * Pace arriving output from its first chunk; callers opening saved output
 * opt out of mount reveal. Completion of an active stream remains immediate.
 * Newly completed replies may opt into a bounded mount reveal. Hidden views,
 * reduced motion, low-latency preference and large backlogs bypass pacing.
 */
export function usePacedText(
  text: string,
  streaming: boolean,
  revealOnMount = streaming,
  enabled = true,
): { text: string; revealing: boolean } {
  const shown = useRef(revealOnMount ? 0 : text.length);
  const pacing = useRef(streaming || revealOnMount);
  const [mountReveal, setMountReveal] = useState(revealOnMount && !streaming);
  const canPace = enabled && (streaming || mountReveal);
  const visible = usePresentationVisible(canPace);
  const latest = useRef({ text, streaming });
  latest.current = { text, streaming };
  const backlogSince = useRef<number | null>(null);
  const [direct, setDirect] = useState(false);
  useEffect(() => {
    if (!streaming && !revealOnMount) return;
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => {
      let lowLatency = false;
      try {
        lowLatency = window.localStorage.getItem("bycoda-low-latency-text") === "true";
      } catch {
        // Storage can be unavailable in restricted webviews.
      }
      setDirect(!!preference?.matches || lowLatency);
    };
    update();
    preference?.addEventListener?.("change", update);
    window.addEventListener("storage", update);
    return () => {
      preference?.removeEventListener?.("change", update);
      window.removeEventListener("storage", update);
    };
  }, [streaming, revealOnMount]);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  if (streaming) pacing.current = true;
  if (!pacing.current) shown.current = text.length;
  shown.current = Math.min(shown.current, text.length);
  if (
    !visible ||
    !canPace ||
    text.length > MAX_PACED_TEXT_CHARS ||
    direct ||
    text.length - shown.current > REVEAL_MAX_BACKLOG
  )
    shown.current = text.length;
  const behind = shown.current < text.length;

  useEffect(() => {
    if (!pacing.current) return;
    if (!behind) {
      backlogSince.current = null;
      if (!streaming) {
        pacing.current = false;
        setMountReveal(false);
      }
      return;
    }
    let position = shown.current;
    let last = performance.now();
    backlogSince.current ??= last;
    let heldText = "";
    let heldAt = 0;
    return subscribeRevealFrame(function tick(now) {
      const { text, streaming } = latest.current;
      if (now - (backlogSince.current ?? now) >= REVEAL_MAX_LAG_MS) {
        shown.current = text.length;
        backlogSince.current = null;
        rerender();
        return false;
      }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const backlog = text.length - position;
      const speed = Math.max(REVEAL_MIN_CPS, backlog / REVEAL_CATCHUP_S);
      position = Math.min(text.length, position + speed * dt);
      const end = revealEnd(text, position, streaming);
      if (end > shown.current) {
        shown.current = end;
        rerender();
      }
      // Once the reveal has run into the end of what has arrived there is
      // nothing to do until more does, which restarts this.
      if (position >= text.length && shown.current < text.length) {
        if (heldText !== text) {
          heldText = text;
          heldAt = now;
        }
        if (now - heldAt >= REVEAL_HOLD_MS) {
          shown.current = text.length;
          backlogSince.current = null;
          rerender();
        }
      }
      return shown.current < text.length;
    });
    // New chunks change the target without restarting the reveal clock.
  }, [streaming, behind, visible, direct, enabled]);

  return {
    text: behind ? text.slice(0, shown.current) : text,
    revealing: behind,
  };
}

/**
 * Whether a reply's words may fade: while it streams or is being let out, and
 * for one fade after, so the last word finishes. Outside that the fade is off
 * — an animation replays whenever its element is hidden and shown again, and
 * a finished reply folded away and reopened must not fade in all over again.
 */
export function useWordFading(active: boolean, fadeMs = WORD_FADE_MS): boolean {
  const [lingering, setLingering] = useState(false);

  useEffect(() => {
    if (active) {
      setLingering(true);
      return;
    }
    // The last word of a burst starts up to the stagger late.
    const timer = window.setTimeout(() => setLingering(false), fadeMs + WORD_STAGGER_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [active, fadeMs]);

  return active || lingering;
}

/*
 * Text here is either not prose (code, math, drawings) or read whole by the
 * component that renders it (links).
 */
const UNFADED_TAGS = new Set(["a", "code", "pre", "svg", "math", "kbd"]);

/** What the word fade needs to know that the tree it is handed does not say. */
export type WordFadeOptions = {
  /**
   * How many of the last words of the block are still fading in. Read each
   * time a block is parsed. Absent, every word counts as new.
   */
  freshWords?: () => number;
  /** Fixed timing for a word, measured back from the end of the parsed block. */
  wordStyle?: (fromEnd: number) => string | undefined;
};

export const ADAPTIVE_FADE_MAX_MS = 300;
const ADAPTIVE_WINDOW_MS = ADAPTIVE_FADE_MAX_MS + WORD_STAGGER_MAX_MS;

/** A word's fixed timing, set once when it arrives so a later render cannot retime its fade. */
type WordTiming = { at: number; delay: number; duration?: number };

function wordTimingStyle(word: WordTiming | undefined): string | undefined {
  if (!word) return undefined;
  const parts: string[] = [];
  if (word.duration !== undefined) parts.push(`animation-duration:${word.duration}ms`);
  if (word.delay) parts.push(`animation-delay:${word.delay}ms`);
  return parts.length ? parts.join(";") : undefined;
}

/** Records `count` words that arrived together, staggered in reading order. */
function pushWords(words: WordTiming[], count: number, at: number, duration?: number) {
  for (let place = 0; place < count; place++) {
    words.push({ at, delay: staggerDelay(place), duration });
  }
}

/** Whether the text grew inside a word already showing, which keeps its element and fade. */
function continuesWord(text: string, from: number): boolean {
  return (
    from > 0 &&
    from < text.length &&
    !isSpace(text.charCodeAt(from - 1)) &&
    !isSpace(text.charCodeAt(from))
  );
}

/** Arrival-only fade window. Timing belongs to each word, never to the container:
 * a later burst cannot retime a fade that is already running. */
export function useArrivalFadeWindow(
  text: string,
  enabled: boolean,
  visible: boolean,
  entrance: boolean,
): WordFadeOptions & { id: number } {
  const state = useRef({
    text,
    enabled,
    visible,
    average: 100,
    lastBurst: null as number | null,
    base: entrance && enabled && visible ? 0 : text.length,
    log: [] as { at: number; length: number }[],
    words: [] as WordTiming[],
    fresh: 0,
  });
  const options = useMemo(
    () => ({
      id: nextWindowId++,
      freshWords: () => state.current.fresh,
      wordStyle: (fromEnd: number) => {
        const words = state.current.words;
        return wordTimingStyle(words[words.length - fromEnd - 1]);
      },
    }),
    [],
  );
  const s = state.current;
  const now = performance.now();
  const reset =
    !enabled ||
    !visible ||
    enabled !== s.enabled ||
    visible !== s.visible ||
    (text !== s.text && !text.startsWith(s.text));
  if (reset) {
    s.base = text.length;
    s.log = [];
    s.words = [];
    s.average = 100;
    s.lastBurst = null;
  } else if (
    text !== s.text ||
    (entrance && s.base === 0 && s.log.length === 0 && text.length > 0)
  ) {
    const gap = s.lastBurst === null ? null : now - s.lastBurst;
    // A long pause starts a fresh rhythm instead of inflating later fades.
    s.average = gap === null || gap > 1000 ? 100 : s.average * 0.7 + gap * 0.3;
    const duration = Math.round(Math.max(80, Math.min(ADAPTIVE_FADE_MAX_MS, s.average * 2.5)));
    const previousLength = s.log.length ? s.log[s.log.length - 1].length : s.base;
    const newWords = countTokens(text, previousLength);
    // Extending an unfinished word keeps its original fade and element.
    const continuing = continuesWord(text, previousLength);
    pushWords(s.words, newWords - (continuing ? 1 : 0), now, duration);
    s.log.push({ at: now, length: text.length });
    s.lastBurst = now;
  }
  s.text = text;
  s.enabled = enabled;
  s.visible = visible;
  while (s.log.length && s.log[0].at <= now - ADAPTIVE_WINDOW_MS) {
    s.base = s.log.shift()!.length;
  }
  s.words = s.words.filter((word) => word.at > now - ADAPTIVE_WINDOW_MS);
  const settledPartial =
    s.base > 0 &&
    s.base < text.length &&
    !isSpace(text.charCodeAt(s.base - 1)) &&
    !isSpace(text.charCodeAt(s.base));
  s.fresh = reset ? 0 : Math.max(0, countTokens(text, s.base) - (settledPartial ? 1 : 0));
  return options;
}

let nextWindowId = 0;

/**
 * A reply's fade window: how many of the words at the end of its text were
 * let out within the last `WORD_FADE_TOTAL_MS`. Only those need a span; words
 * that finished fading are plain text, so a long reply keeps a handful of spans,
 * not one per word. Words let out in the same step carry a staggered start. The
 * returned options object never changes, and carries a distinct `id` because
 * Streamdown caches its processors by plugin name and serialised options, and
 * the plugin must read this reply's window, not another's.
 */
export function useWordFadeWindow(text: string): WordFadeOptions & { id: number } {
  const state = useRef({
    length: text.length,
    // Text already there when the reply mounts is not a new word.
    log: [{ at: -Infinity, length: text.length }],
    words: [] as WordTiming[],
    fresh: 0,
  });
  const options = useMemo(
    () => ({
      id: nextWindowId++,
      freshWords: () => state.current.fresh,
      wordStyle: (fromEnd: number) => {
        const words = state.current.words;
        return wordTimingStyle(words[words.length - fromEnd - 1]);
      },
    }),
    [],
  );

  const s = state.current;
  const now = performance.now();
  if (text.length < s.length) {
    s.log = [{ at: -Infinity, length: text.length }];
    s.words = [];
  } else if (text.length > s.length) {
    const added = countTokens(text, s.length) - (continuesWord(text, s.length) ? 1 : 0);
    pushWords(s.words, added, now);
    s.log.push({ at: now, length: text.length });
  }
  s.length = text.length;
  while (s.log.length > 1 && s.log[1].at <= now - WORD_FADE_TOTAL_MS) s.log.shift();
  s.words = s.words.filter((word) => word.at > now - WORD_FADE_TOTAL_MS);
  s.fresh = countTokens(text, s.log[0].length);

  return options;
}

/** Whitespace-separated words in `text` from `from` on, the one a `from` falls inside included. */
function countTokens(text: string, from: number): number {
  let count = 0;
  let inWord = false;
  for (let i = from; i < text.length; i++) {
    const word = !isSpace(text.charCodeAt(i));
    if (word && !inWord) count++;
    inWord = word;
  }
  return count;
}

/**
 * Wraps the words that are still fading in a span that fades in as it is
 * added to the page; with no `freshWords` that is every word. A word already
 * on screen keeps its element however often its block re-renders, so it never
 * fades twice, and a word the reveal has just let out is a new element, so it
 * does. That holds because each word's element is keyed by its place in the
 * block: the JSX keys count elements by tag name, so a plain `span` would hand
 * its key, and the finished fade it carries, on to the next word as the window
 * slides along. Words past the window go back to plain text, which is also
 * what stops a block's spans growing with its length.
 */
export function rehypeWordFade(options?: WordFadeOptions) {
  const segments: WordFadeSegments[] = [];
  return (tree: Root) => {
    let index = 0;
    const prepared = new WeakMap<object, WordFadeSegments>();
    const prepare = (parent: Root | Element): number => {
      let count = 0;
      for (const child of parent.children) {
        if (child.type === "text") {
          const segment = segments[index] || (segments[index] = new WordFadeSegments());
          segment.update(child.value);
          prepared.set(child, segment);
          count += segment.count;
          index++;
        } else if (child.type === "element" && !UNFADED_TAGS.has(child.tagName))
          count += prepare(child);
      }
      return count;
    };
    const total = prepare(tree);
    segments.length = index;
    const firstFresh = options?.freshWords
      ? total - Math.min(options.freshWords(), MAX_FADING_WORDS)
      : -1;
    let seen = 0;

    const wrap = (segment: WordFadeSegments): ElementContent[] => {
      const { text: value, words } = segment;
      const out: ElementContent[] = [];
      let end = 0;
      const before = seen;
      seen += words.length;
      for (let i = Math.max(0, firstFresh - before); i < words.length; i++) {
        const word = words[i];
        if (word.start > end) out.push({ type: "text", value: value.slice(end, word.start) });
        const ordinal = before + i + 1;
        out.push({
          type: "element",
          tagName: `fade-w${ordinal}`,
          properties: {
            dataWordFade: "",
            ...(options?.wordStyle ? { style: options.wordStyle(total - ordinal) } : {}),
          },
          children: [{ type: "text", value: value.slice(word.start, word.end) }],
        });
        end = word.end;
      }
      if (end < value.length) out.push({ type: "text", value: value.slice(end) });
      return out;
    };

    const walk = (parent: Root | Element) => {
      const children: Array<Root["children"][number]> = [];
      for (const child of parent.children) {
        if (child.type === "text") children.push(...wrap(prepared.get(child)!));
        else {
          if (child.type === "element" && !UNFADED_TAGS.has(child.tagName)) {
            walk(child);
          }
          children.push(child);
        }
      }
      parent.children = children as typeof parent.children;
    };

    walk(tree);
  };
}

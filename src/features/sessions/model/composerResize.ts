/** Shared height ceiling for the native field, its overlay and the inline editor. */
export const COMPOSER_MAX_HEIGHT = 224;

const READING_MIN_HEIGHT = 68;
const READING_MAX_HEIGHT = 132;
const READING_VIEWPORT_SHARE = 0.2;

/**
 * Tallest the compact reading-mode field grows before it scrolls on its own.
 * It follows the window height so a short window keeps most of its height for
 * the transcript, and never drops below two lines, so a short draft is never
 * clipped. The textarea's own scrolling takes over beyond it.
 */
export function readingComposerMaxHeight(viewportHeight: number): number {
  const share = Math.round(viewportHeight * READING_VIEWPORT_SHARE);
  return Math.min(READING_MAX_HEIGHT, Math.max(READING_MIN_HEIGHT, share));
}

type Resizable = {
  style: { height: string; textIndent?: string };
  closest?: (selector: string) => unknown;
  scrollHeight: number;
  value?: string;
  clientWidth?: number;
  parentElement?: {
    style: { minHeight: string };
    offsetHeight: number;
  } | null;
};

type MeasuredField = {
  value: string;
  width: number;
  maxHeight: number;
  height: number;
  capped: boolean;
  textIndent: string;
  env: string;
};

const measuredFields = new WeakMap<Resizable, MeasuredField>();

// Pure attribute/property reads (no style recalc or layout) that capture font,
// density, viewport-height and zoom changes affecting textarea metrics.
function resizeEnvironmentKey(): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const innerHeight = typeof window === "undefined" ? 0 : window.innerHeight;
  return `${root.getAttribute("data-control-density") ?? ""}|${root.getAttribute("style") ?? ""}|${root.className}|${dpr}|${innerHeight}`;
}

/**
 * The field's height ceiling. Reading mode marks its composer root with
 * `data-composer-reading`, so every resize path of the one mounted textarea
 * (typing, paste, restore, completions) agrees without being told.
 */
export function composerMaxHeight(el: Resizable): number {
  return el.closest?.("[data-composer-reading]")
    ? readingComposerMaxHeight(typeof window === "undefined" ? 800 : window.innerHeight)
    : COMPOSER_MAX_HEIGHT;
}

/** Returns false when a draft needs another measurement once its pane is visible. */
export function resizeComposer(el: Resizable, maxHeight = composerMaxHeight(el)) {
  // Empty fields already have their intrinsic rows, padding and CSS minimum height.
  if (el.value === "") {
    measuredFields.delete(el);
    if (el.style.height) el.style.height = "";
    return true;
  }
  const textIndent = el.style.textIndent ?? "";
  const env = resizeEnvironmentKey();
  const prev = measuredFields.get(el);
  // Appending to an unchanged-width field cannot shrink its content height.
  // Avoid collapsing to height:auto (and toggling wrapper.style.minHeight) on
  // every keystroke: capped fields skip measurement altogether, and growing
  // fields below maxHeight read scrollHeight directly and only write when taller.
  // Deletion, replacement, width/indent/density/font/zoom changes fall through to auto.
  if (
    prev &&
    prev.maxHeight === maxHeight &&
    el.style.height === `${prev.height}px` &&
    el.value !== undefined &&
    el.value.length > prev.value.length &&
    el.value.startsWith(prev.value) &&
    prev.textIndent === textIndent &&
    prev.env === env &&
    el.clientWidth === prev.width
  ) {
    if (prev.capped) {
      prev.value = el.value;
      return true;
    }
    const scrollHeight = el.scrollHeight;
    if (scrollHeight >= prev.height) {
      if (scrollHeight > prev.height) {
        const nextHeight = Math.min(scrollHeight, maxHeight);
        el.style.height = `${nextHeight}px`;
        prev.height = nextHeight;
        prev.capped = scrollHeight > maxHeight;
      }
      prev.value = el.value;
      return true;
    }
  }
  measuredFields.delete(el);
  if (el.scrollHeight === 0) return false;
  const wrapper = el.parentElement;
  const minHeight = wrapper?.style.minHeight ?? "";
  // Preserve the composer's occupied space during measurement so the browser
  // cannot temporarily clamp the transcript's scroll position.
  if (wrapper) wrapper.style.minHeight = `${wrapper.offsetHeight}px`;
  try {
    el.style.height = "auto";
    const height = el.scrollHeight;
    const nextHeight = Math.min(height, maxHeight);
    el.style.height = `${nextHeight}px`;
    if (el.value !== undefined && el.clientWidth) {
      measuredFields.set(el, {
        value: el.value,
        width: el.clientWidth,
        maxHeight,
        height: nextHeight,
        capped: height > maxHeight,
        textIndent,
        env,
      });
    }
  } finally {
    if (wrapper) wrapper.style.minHeight = minHeight;
  }
  return true;
}

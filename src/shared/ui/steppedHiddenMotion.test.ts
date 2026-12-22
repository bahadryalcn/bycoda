// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import type { Window as HappyWindow } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stepped feedback (`data-refresh-limited`, stepped-motion.css) and the hidden-animation pause
 * (`data-animation-hidden`, hidden-animations.css) meet on the same Spinner and indeterminate
 * Progress. The real motion state publishes the root attributes, the real pause publishes the
 * element attribute, and happy-dom resolves the shipped selectors, specificity, `!important`
 * and media queries.
 */

const shown = new Map<Element, (visible: boolean) => void>();
vi.mock("../lib/observeVisible", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/observeVisible")>()),
  observeVisible: (element: Element, listener: (visible: boolean) => void) => {
    shown.set(element, listener);
    return () => shown.delete(element);
  },
}));

const motion = await import("../../features/settings/model/decorativeMotion");
const { pauseHiddenAnimations } = await import("../lib/pauseHiddenAnimations");

const SHEETS = [
  "src/styles/stepped-motion.css",
  "src/styles/hidden-animations.css",
  "src/shared/ui/Spinner.module.css",
  "src/shared/ui/arc/progress/progress.module.css",
].map((file) => readFileSync(file, "utf8").replace(/:global\(((?:[^()]|\([^()]*\))*)\)/g, "$1"));
/** Theme tokens the two sheets read; their values do not matter here. */
const TOKENS = ":root { --motion-spin-duration: 700ms; --motion-pulse-duration: 1.8s; }";

const style = document.createElement("style");
let spinner: HTMLElement;
let progress: HTMLElement;
let stopPausing: () => void;
let unsubscribe: () => void;
let hidden = false;

const TIMING =
  /^(?:linear|ease(?:-in|-out|-in-out)?|step-start|step-end|(?:steps|cubic-bezier|linear)\(.*\))$/;
const KEYWORD =
  /^(?:normal|reverse|alternate(?:-reverse)?|none|forwards|backwards|both|running|paused)$/;

/** The longhands one `animation` shorthand value sets, unset ones at their initial value. */
function longhands(value: string): string {
  const tokens: string[] = value.match(/[^\s(]+(?:\([^)]*\))?/g) ?? [];
  const timing = tokens.find((token) => TIMING.test(token)) ?? "ease";
  const count = tokens.find((token) => /^(?:infinite|\d+(?:\.\d+)?)$/.test(token)) ?? "1";
  const name =
    tokens.find(
      (token) =>
        token !== timing && token !== count && !/^[\d.]+m?s$/.test(token) && !KEYWORD.test(token),
    ) ?? "none";
  const playState = tokens.includes("paused") ? "paused" : "running";
  return `animation-name: ${name}; animation-timing-function: ${timing}; animation-iteration-count: ${count}; animation-play-state: ${playState}`;
}

/**
 * happy-dom keeps an `animation` shorthand as written and never sets the longhands it implies,
 * so a shorthand could not reset a pause the way a browser's does. Each one is rewritten into
 * those longhands in place, at the same selector and order, after the custom properties it holds
 * are substituted from the root's computed values as a browser would. Which value the root holds
 * still comes from the shipped stepped-motion.css.
 */
function render() {
  style.textContent = `${SHEETS[0]}\n${TOKENS}`;
  const root = getComputedStyle(document.documentElement);
  let css = [TOKENS, ...SHEETS].join("\n");
  for (let previous = ""; previous !== css;) {
    previous = css;
    css = css.replace(
      /var\((--[\w-]+)(?:,\s*([^()]*))?\)/g,
      (_, name: string, fallback?: string) =>
        root.getPropertyValue(name).trim() || fallback?.trim() || "",
    );
  }
  css = css.replace(/\banimation\s*:\s*([^;{}]+);/g, (_, value: string) => `${longhands(value)};`);
  // The root's own values come from the unsubstituted step sheet.
  style.textContent = `${SHEETS[0]}\n${css}`;
}

let recomputes = 0;
function state(element: HTMLElement) {
  render();
  // happy-dom drops an element's cached style only when that element itself changes, not when
  // the root's attributes or the sheet do.
  element.setAttribute("data-recompute", String(++recomputes));
  const computed = getComputedStyle(element);
  return {
    // happy-dom reports an unset longhand as empty, not as its initial value.
    name: computed.animationName || "none",
    timing: computed.animationTimingFunction,
    paused: computed.animationPlayState === "paused",
  };
}

function setReduced(reduce: boolean) {
  (window as unknown as HappyWindow).happyDOM.settings.device.prefersReducedMotion = reduce
    ? "reduce"
    : "no-preference";
  motion.saveFollowSystemMotionEnabled(true);
}
function setWindowHidden(next: boolean) {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
}
function forgetChoice() {
  localStorage.removeItem(motion.DECORATIVE_MOTION_KEY);
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
}
/** What the browser fires when a loop starts; the pause learns of it this way. */
function started(element: HTMLElement) {
  const event = new Event("animationstart", { bubbles: true });
  Object.assign(event, { animationName: state(element).name, pseudoElement: "" });
  element.dispatchEvent(event);
}
function setElementVisible(element: HTMLElement, visible: boolean) {
  const listener = shown.get(element);
  expect(listener).toBeDefined();
  listener!(visible);
}

beforeAll(() => {
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    hidden ? "hidden" : "visible",
  );
  document.head.append(style);
  // A rate before the first subscriber keeps the frame sampler from replacing it.
  motion.noteDisplayRefreshRate(240);
  unsubscribe = motion.subscribeDecorativeMotion(() => undefined);
});
afterAll(() => {
  unsubscribe();
  style.remove();
  vi.restoreAllMocks();
});

beforeEach(() => {
  spinner = document.createElement("span");
  spinner.className = "spinner";
  progress = document.createElement("span");
  progress.className = "unknown";
  for (const element of [spinner, progress]) {
    element.getBoundingClientRect = () => ({ width: 10, height: 10 }) as DOMRect;
    document.body.append(element);
  }
  stopPausing = pauseHiddenAnimations();
  forgetChoice();
  setReduced(false);
  setWindowHidden(false);
  motion.noteDisplayRefreshRate(240);
  render();
  started(spinner);
  started(progress);
});
afterEach(() => {
  stopPausing();
  shown.clear();
  document.body.replaceChildren();
  forgetChoice();
});

describe("on a 240 Hz display with no stored choice", () => {
  it("publishes the refresh-limited state only while visible", () => {
    const root = document.documentElement.dataset;
    expect(root.decorativeMotion).toBe("off");
    expect(root.refreshLimited).toBe("on");
    setWindowHidden(true);
    expect(root.refreshLimited).toBe("off");
  });

  it("runs the spinner stepped, pauses it while unseen and resumes it when seen again", () => {
    expect(state(spinner)).toEqual({ name: "rotate", timing: "steps(21)", paused: false });
    setElementVisible(spinner, false);
    expect(state(spinner).paused).toBe(true);
    setElementVisible(spinner, true);
    expect(state(spinner)).toEqual({ name: "rotate", timing: "steps(21)", paused: false });
  });

  it("runs the indeterminate progress stepped, pauses it while unseen and resumes it", () => {
    expect(state(progress)).toEqual({ name: "progress-wait", timing: "steps(54)", paused: false });
    // The bar sweeps for as long as it is mounted, so the pause must take it.
    setElementVisible(progress, false);
    expect(state(progress).paused).toBe(true);
    setElementVisible(progress, true);
    expect(state(progress)).toEqual({ name: "progress-wait", timing: "steps(54)", paused: false });
  });

  it("stops both while the window is hidden", () => {
    setWindowHidden(true);
    expect(state(spinner).paused).toBe(true);
    expect(state(progress).name).toBe("none");
    setWindowHidden(false);
    expect(state(spinner)).toEqual({ name: "rotate", timing: "steps(21)", paused: false });
  });

  it("still stops both for an explicit off", () => {
    motion.saveDecorativeMotionEnabled(false);
    expect(state(spinner)).toEqual({ name: "rotate", timing: "linear", paused: true });
    expect(state(progress).name).toBe("none");
  });

  it("still stops both under reduced motion", () => {
    setReduced(true);
    expect(state(spinner)).toMatchObject({ name: "pulse", paused: true });
    expect(state(progress).name).toBe("none");
  });
});

it("follows the window through one visibility listener and one refresh-limited state", () => {
  unsubscribe();
  const add = vi.spyOn(document, "addEventListener");
  const addWindow = vi.spyOn(window, "addEventListener");
  const release = [
    motion.subscribeDecorativeMotion(() => undefined),
    motion.subscribeDecorativeMotion(() => undefined),
  ];
  const events = [...add.mock.calls, ...addWindow.mock.calls].map(([type]) => type);
  expect(events.filter((type) => type === "visibilitychange")).toHaveLength(1);
  expect(new Set(events).size).toBe(events.length);
  for (const stop of release) stop();
  add.mockRestore();
  addWindow.mockRestore();
  unsubscribe = motion.subscribeDecorativeMotion(() => undefined);
  const root = document.documentElement;
  expect(root.getAttributeNames().filter((name) => name.includes("refresh"))).toEqual([
    "data-refresh-limited",
  ]);
});

describe("below 120 Hz", () => {
  it("keeps today's timing and running loops", () => {
    motion.noteDisplayRefreshRate(60);
    expect(document.documentElement.dataset.refreshLimited).toBe("off");
    expect(state(spinner)).toEqual({ name: "rotate", timing: "linear", paused: false });
    expect(state(progress)).toEqual({
      name: "progress-wait",
      timing: "ease-in-out",
      paused: false,
    });
    setElementVisible(spinner, false);
    expect(state(spinner).paused).toBe(true);
  });
});

// @vitest-environment happy-dom
import { act, createElement, Profiler, type ProfilerOnRenderCallback } from "react";
import { createRoot, type Root } from "react-dom/client";
import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Called once per Composer render. */
const renders = vi.hoisted(() => ({ composer: 0 }));
vi.mock("../../settings/public/composerSpelling", () => ({
  useComposerSpelling: () => {
    renders.composer += 1;
    return true;
  },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

import { Composer } from "./Composer";

const RUNS = Number(process.env.RENDER_COST_RUNS ?? 1);
const KEYSTROKES = 50;
const TEXT = "Refactor the sidebar so busy rows keep their place. ".repeat(2).slice(0, KEYSTROKES);

let container: HTMLDivElement;
let root: Root;
const profile = { commits: 0, ms: 0 };
const onRender: ProfilerOnRenderCallback = (_id, _phase, actualDuration) => {
  profile.commits += 1;
  profile.ms += actualDuration;
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount() {
  await act(async () =>
    root.render(
      createElement(
        Profiler,
        { id: "composer", onRender },
        createElement(Composer, {
          focused: true,
          harness: "codex",
          model: "",
          runtimeMode: "supervised",
          executionCwd: "~",
          hideTopBar: true,
          onFocus: vi.fn(),
          onCwdChange: vi.fn(),
          onModelChange: vi.fn(),
          onRuntimeModeChange: vi.fn(),
          onSubmit: vi.fn(),
          onDraftChange: vi.fn(),
        }),
      ),
    ),
  );
  for (let i = 0; i < 3; i += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** One keystroke as a browser delivers it: input, select and keyup with the same caret. */
async function key(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(textarea, value);
    textarea.setSelectionRange(value.length, value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("select", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: value.at(-1) }));
  });
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

it(`typing ${KEYSTROKES} characters re-renders the composer a bounded number of times`, async () => {
  const runs: { commits: number; composer: number; ms: number }[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    const textarea = container.querySelector("textarea")!;
    profile.commits = 0;
    profile.ms = 0;
    renders.composer = 0;
    for (let i = 1; i <= KEYSTROKES; i += 1) await key(textarea, TEXT.slice(0, i));
    runs.push({ commits: profile.commits, composer: renders.composer, ms: profile.ms });
  }
  const result = {
    scenario: `composer:type x${KEYSTROKES}`,
    commits: median(runs.map((r) => r.commits)),
    composer: median(runs.map((r) => r.composer)),
    ms: Number(median(runs.map((r) => r.ms)).toFixed(2)),
  };
  // RENDER_COST_OUT collects the figures for an A/B comparison across checkouts.
  if (process.env.RENDER_COST_OUT)
    appendFileSync(process.env.RENDER_COST_OUT, `${JSON.stringify({ ...result, runs })}\n`);
  expect(result.commits).toBeGreaterThan(0);
  // Typing changes only the text: the composer body is not drawn again per keystroke.
  expect(result.composer).toBeLessThanOrEqual(5);
}, 120_000);

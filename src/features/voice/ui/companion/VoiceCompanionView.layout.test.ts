// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { VoiceCompanionView, type VoiceCompanionViewProps } from "./VoiceCompanionView";

const panelCss = readFileSync("src/features/voice/ui/VoiceCompanion.module.css", "utf8");
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
});

const noop = () => {};

async function renderWithWork(rows: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const props = {
    compact: false,
    status: "idle",
    handle: null,
    visualState: "off",
    working: false,
    audioLevel: { current: 0 },
    title: "Arif",
    name: "Arif",
    scopeTitle: "Global",
    summary: "",
    muted: false,
    speakerMuted: false,
    manual: false,
    statusText: "Ready to connect",
    sessionStatusText: "",
    startDisabled: false,
    privacy: "",
    pushHint: "",
    workspace: true,
    globalScope: true,
    canDetach: false,
    toolActivities: [],
    chatTurns: [],
    error: "",
    liveText: "",
    toggleRef: createRef(),
    sessionPicker: null,
    choice: null,
    jobReview: null,
    recovery: null,
    voiceWork: createElement(
      "ul",
      null,
      Array.from({ length: rows }, (_, index) =>
        createElement("li", { key: index }, `Work ${index}`),
      ),
    ),
    onScopeChange: noop,
    onFloat: noop,
    onStopWaiting: noop,
    onStopWork: noop,
    onStart: noop,
    onClose: noop,
    onDismiss: noop,
    onDismissError: noop,
    onToggleCompact: noop,
    onToggleMute: noop,
    onToggleSpeaker: noop,
    onSilence: noop,
    onFinish: noop,
    onManualChange: noop,
  } as VoiceCompanionViewProps;
  await act(async () => root!.render(createElement(VoiceCompanionView, props)));
  return host;
}

it("keeps the call dock in its own row beside the scrolling body, never inside it", async () => {
  const view = await renderWithWork(6);
  const body = view.querySelector("[data-call-stage]")!;
  const dock = view.querySelector("[data-scope-dock]")!;
  expect(body.querySelectorAll("li")).toHaveLength(6);
  expect(body.contains(dock)).toBe(false);
  expect(dock.parentElement).toBe(body.parentElement);
  expect(body.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

/** The declarations of every rule whose selector list contains `selector`. */
function declarations(selector: string) {
  return [...panelCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].split(",").some((part) => part.trim() === selector))
    .map((match) => match[2])
    .join("\n");
}

// happy-dom has no layout, so the scroll-clearance and cue contracts are asserted on the rules.
it("lets the last row scroll clear of the dock and cues more content below", () => {
  const body = declarations(".body[data-call-stage]");
  expect(body).toMatch(/padding-block:\s*0 var\(--ui-space-4\)/);
  expect(body).toMatch(/scroll-padding-block-end:\s*var\(--ui-space-4\)/);
  // The fade is a mask driven by the body's own scroll timeline, only without reduced motion.
  expect(panelCss).toMatch(
    /@supports \(animation-timeline: scroll\(\)\) \{\s*@media \(prefers-reduced-motion: no-preference\) \{\s*\.body\[data-call-stage\] \{[^}]*mask-image:[^}]*animation-timeline: scroll\(self block\)/,
  );
  expect(panelCss).toMatch(/@keyframes voiceBodyFade \{[^}]*--voice-fade[\s\S]*?--voice-fade/);
  expect(panelCss).not.toMatch(/transition:\s*all/);
});

it("keeps the panel a grid with the dock in a row of its own", () => {
  expect(declarations(".panel")).toMatch(/display:\s*grid/);
  expect(declarations(".actions")).not.toMatch(/position:/);
});

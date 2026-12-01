// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { VoiceCompanionView, type VoiceCompanionViewProps } from "./VoiceCompanionView";

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
});

const noop = () => {};

async function render(overrides: Partial<VoiceCompanionViewProps>) {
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
    title: "Assistant Arif",
    name: "Arif",
    scopeTitle: "All projects",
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
    ...overrides,
  } as VoiceCompanionViewProps;
  await act(async () => root!.render(createElement(VoiceCompanionView, props)));
  return host;
}

const header = (view: HTMLElement) => view.querySelector("header")!;

it("shows the scoped project icon, name and session title beside the assistant name", async () => {
  const view = await render({
    globalScope: false,
    projectPath: "C:\\Projects\\games",
    targetTitle: "Snake game",
  });
  const target = header(view).querySelector<HTMLElement>("[data-voice-target]")!;
  expect(header(view).textContent).toContain("Assistant Arif");
  expect(target.textContent).toContain("games");
  expect(target.textContent).toContain("Snake game");
  expect(target.querySelector("svg, img")).not.toBeNull();
});

it("names where new work goes in the all-projects scope, or says the project will be asked", async () => {
  const named = await render({
    globalScope: true,
    projectPath: "C:\\Projects\\games",
    targetTitle: "Snake game",
  });
  const target = header(named).querySelector<HTMLElement>("[data-voice-target]")!;
  expect(target.textContent).toContain("New work: games");
  expect(target.textContent).not.toContain("Snake game");
  await act(async () => root!.unmount());
  named.remove();
  const asked = await render({ globalScope: true, projectPath: undefined });
  expect(header(asked).querySelector("[data-voice-target]")!.textContent).toBe(
    "Project will be asked",
  );
});

it("labels the scope options All projects and This project", async () => {
  const view = await render({ sessionPicker: createElement("p", null, "Session choice") });
  const target = header(view).querySelector('button[aria-haspopup="dialog"]')!;
  expect(target.getAttribute("data-touch-target")).toBe("control");
  // The call screen itself stays free of these choices.
  expect(view.querySelector('[role="radio"]')).toBeNull();
  expect(view.textContent).not.toContain("Session choice");
  await act(async () =>
    header(view).querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
  );
  const choices = document.querySelector('[role="dialog"][aria-label="Voice target"]')!;
  const labels = [...choices.querySelectorAll('[role="radio"]')].map((item) => item.textContent);
  expect(labels).toEqual(["All projects", "This project"]);
  expect(choices.textContent).toContain("Session choice");
});

it("asks for a session on the call screen only while voice cannot start without one", async () => {
  const view = await render({
    workspace: false,
    globalScope: false,
    startDisabled: true,
    sessionPicker: createElement("p", null, "Session choice"),
  });
  expect(view.querySelector("[data-call-stage]")!.textContent).toContain("Session choice");
  expect(header(view).querySelector('button[aria-haspopup="dialog"]')).toBeNull();
});

it("renders the compact title as two text nodes without a middle-dot join", async () => {
  const view = await render({ compact: true, scopeTitle: "Snake game" });
  const title = header(view).querySelector("h2")!;
  expect(title.textContent).not.toContain("·");
  const texts = [...title.querySelectorAll("span")].map((node) => node.textContent);
  expect(texts).toContain("Arif");
  expect(texts).toContain("Snake game");
});

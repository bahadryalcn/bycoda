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

async function render(overrides: Partial<VoiceCompanionViewProps> = {}) {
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
    title: "Emir",
    name: "Emir",
    scopeTitle: "Global",
    summary: "",
    muted: false,
    speakerMuted: false,
    manual: false,
    statusText: "Ready to connect",
    sessionStatusText: "",
    startDisabled: false,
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
    voiceWork: createElement("p", null, "Shop checkout"),
    hasWork: true,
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
  const update = (next: Partial<VoiceCompanionViewProps> = {}) =>
    act(async () => root!.render(createElement(VoiceCompanionView, { ...props, ...next })));
  await update();
  return Object.assign(host, { update });
}
const press = (view: HTMLElement, label: string) =>
  act(async () => view.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click());
const details = (view: HTMLElement) => view.querySelector("[data-voice-details-tab]");
const waitingAction: VoiceCompanionViewProps["toolActivities"][number] = {
  id: "a",
  name: "workspace.sessions.send",
  target: "Shop",
  projectPath: "/shop",
  startedAt: 0,
  state: "waiting-owner",
};

it("keeps the busy orb, backdrop and status through consecutive tools", async () => {
  const view = await render({ status: "live", visualState: "thinking", statusText: "Working…" });
  const orb = view.querySelector('[data-call-art="orb"]')!;
  const backdrop = view.querySelector('[data-call-art="backdrop"]')!;
  const status = [...view.querySelectorAll('[role="status"]')].find(
    (node) => node.textContent === "Working…",
  )!;
  expect(status).toBeDefined();
  const first = { ...waitingAction, state: "running" } as const;
  const second = { ...first, id: "b", name: "workspace.sessions.open", target: "Another session" };
  for (const toolActivities of [[first], [], [second], []]) {
    await view.update({ toolActivities });
    expect(orb.getAttribute("data-state")).toBe("thinking");
    expect(backdrop.getAttribute("data-state")).toBe("thinking");
    expect(status.textContent).toBe("Working…");
    expect(view.contains(status)).toBe(true);
  }
});

it("keeps the call dock in its own row beside the scrolling body, never inside it", async () => {
  const view = await render();
  const body = view.querySelector("[data-call-stage]")!;
  const dock = view.querySelector("[data-call-dock]")!;
  expect(body.contains(dock)).toBe(false);
  expect(dock.parentElement).toBe(body.parentElement);
  expect(body.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("opens the conversation and the actions only on request, in one panel", async () => {
  const view = await render({
    fullScreen: true,
    chatTurns: [{ id: 1, role: "owner", text: "Open the shop" }],
  });
  expect(details(view)).toBeNull();
  expect(view.textContent).not.toContain("Shop checkout");
  await press(view, "Conversation");
  expect(details(view)!.getAttribute("data-voice-details-tab")).toBe("conversation");
  expect(details(view)!.textContent).toContain("Open the shop");
  await press(view, "Voice actions");
  expect(details(view)!.getAttribute("data-voice-details-tab")).toBe("actions");
  expect(details(view)!.textContent).toContain("Shop checkout");
  expect(view.querySelectorAll("[data-voice-details]")).toHaveLength(1);
  await press(view, "Close");
  expect(details(view)).toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Voice actions");
});

it("always shows and announces an action that waits for the owner", async () => {
  const view = await render({ fullScreen: true, toolActivities: [waitingAction] });
  const dock = view.querySelector("[data-call-dock]")!;
  expect(dock.querySelector('[role="alert"]')!.textContent).toContain(
    "An action is waiting for you",
  );
  const show = [...dock.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Show actions"),
  )!;
  await act(async () => show.click());
  expect(details(view)!.textContent).toContain("Waiting for you");
  // The notice stays until the action no longer waits.
  expect(dock.querySelector('[role="alert"]')).not.toBeNull();
  await view.update({ toolActivities: [{ ...waitingAction, state: "returned", elapsedMs: 5 }] });
  expect(dock.querySelector('[role="alert"]')).toBeNull();
});

it("opens the actions from the compact mark of a waiting action", async () => {
  const onToggleCompact = vi.fn();
  const view = await render({
    compact: true,
    fullScreen: true,
    toolActivities: [waitingAction],
    onToggleCompact,
  });
  await press(view, "An action is waiting for you");
  expect(onToggleCompact).toHaveBeenCalledOnce();
  await view.update({ compact: false });
  expect(details(view)!.getAttribute("data-voice-details-tab")).toBe("actions");
});

it("keeps a speaker notice in the dock and reads it aloud when compact", async () => {
  const onDismissSpeakerNotice = vi.fn();
  const speakerNotice = "This system cannot switch speakers. Replies play on the system default.";
  const view = await render({
    status: "live",
    statusText: "Listening",
    speakerNotice,
    onDismissSpeakerNotice,
  });
  const dock = view.querySelector("[data-call-dock]")!;
  expect(dock.textContent).toContain(speakerNotice);
  // The live region for failures is always there and stays empty.
  expect(view.querySelector('[role="alert"]')?.textContent ?? "").toBe("");
  expect(view.querySelector("[data-call-stage]")!.textContent).toContain("Listening");
  const dismiss = [...dock.querySelectorAll("button")].find(
    (button) => button.textContent === "Dismiss",
  )!;
  await act(async () => dismiss.click());
  expect(onDismissSpeakerNotice).toHaveBeenCalledOnce();
  await view.update({ compact: true });
  expect(view.querySelector("[data-voice-error]")).toBeNull();
  expect(view.querySelector(".sr-only")).not.toBeNull();
  expect(view.textContent).toContain(speakerNotice);
});

it("hides the details while a question is open and keeps the action's Stop waiting", async () => {
  const view = await render({ fullScreen: true, toolActivities: [waitingAction] });
  await press(view, "Conversation");
  await view.update({ choice: createElement("p", null, "Which project?") });
  expect(details(view)).toBeNull();
  expect(view.textContent).toContain("Which project?");
  // The question is the request itself, so there is no second notice for it.
  expect(view.querySelector('[data-call-dock] [role="alert"]')).toBeNull();
  await press(view, "Taking action");
  expect(document.querySelector('button[aria-label^="Stop waiting for"]')).not.toBeNull();
  await view.update();
  expect(details(view)).not.toBeNull();
});

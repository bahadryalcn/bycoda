// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ mac: false, win: false, native: true }));
const openPrivacySettings = vi.hoisted(() => vi.fn(async (_pane: string) => {}));
vi.mock("../../../../platform/tauri/platform", async (importOriginal) =>
  Object.defineProperties(await importOriginal<object>(), {
    IS_MAC: { get: () => platform.mac, enumerable: true },
    IS_WIN: { get: () => platform.win, enumerable: true },
    IS_LINUX: { get: () => !platform.mac && !platform.win, enumerable: true },
  }),
);
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => platform.native }));
vi.mock("../../../../platform/tauri/privacySettings", () => ({ openPrivacySettings }));

import {
  VoiceErrorNotice,
  voiceErrorDetail,
  voiceErrorReason,
  voiceErrorTitle,
  voiceTitledError,
} from "./VoiceErrorNotice";
import { VoiceCompanionView, type VoiceCompanionViewProps } from "./VoiceCompanionView";
import { microphoneBlockedMessage } from "../../model/microphoneAccess";
import { VOICE_OUTPUT_PROBLEMS } from "../../model/voiceOutputDevice";

let root: Root | undefined;
let element: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  element?.remove();
  Object.assign(platform, { mac: false, win: false, native: true });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each(["mac", "win", "linux", "browser"] as const)(
  "shows blocked microphone recovery and dismissal directly in the %s error notice",
  async (target) => {
    platform.mac = target === "mac" || target === "browser";
    platform.win = target === "win";
    platform.native = target !== "browser";
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    element = document.createElement("div");
    document.body.append(element);
    root = createRoot(element);
    const onDismiss = vi.fn();
    const error = microphoneBlockedMessage();
    await act(async () => root!.render(createElement(VoiceErrorNotice, { error, onDismiss })));
    const dialog = element;
    expect(dialog.textContent).toContain(error);
    const recovery = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Review access",
    );
    if (target === "mac" || target === "win") {
      // Recovery opens the shared permission setup guide; the guide owns the
      // settings launch, so opening it must not dismiss the voice error.
      expect(recovery).toBeDefined();
      await act(async () => recovery!.click());
      expect(onDismiss).not.toHaveBeenCalled();
    } else expect(recovery).toBeUndefined();
    const dismiss = [...dialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Dismiss",
    )!;
    await act(async () => dismiss.click());
    expect(onDismiss).toHaveBeenCalledOnce();
  },
);

const render = async (error: string, onDismiss = vi.fn()) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(createElement(VoiceErrorNotice, { error, onDismiss })));
  return element;
};
const hasDetails = (scope: Element) =>
  [...scope.querySelectorAll("button")].some((button) => button.textContent?.startsWith("Details"));

it("shows a short raw reason directly, with Dismiss as a quiet button", async () => {
  const onDismiss = vi.fn();
  const error = "Realtime connection closed unexpectedly";
  const notice = await render(error, onDismiss);
  expect(notice.textContent).toContain(error);
  expect(hasDetails(notice)).toBe(false);
  const buttons = [...notice.querySelectorAll("button")];
  expect(buttons.filter((button) => button.dataset.buttonVariant === "primary")).toHaveLength(0);
  const dismiss = buttons.find((button) => button.textContent === "Dismiss")!;
  expect(dismiss.dataset.buttonVariant).toBe("ghost");
  await act(async () => dismiss.click());
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("shows the first line of a long raw error and keeps the rest behind Details", async () => {
  const notice = await render("socket hang up\n    at connect (shop.js:1)");
  expect(notice.textContent).toContain("socket hang up");
  expect(notice.textContent).not.toContain("at connect");
  expect(hasDetails(notice)).toBe(true);
});

it.each([
  ...Object.values(VOICE_OUTPUT_PROBLEMS),
  "Microphone lost.",
  "Voice input cleanup was not confirmed. Start voice again.",
  "Select a session and speak again.",
  "The floating voice window could not open.",
])("says %s as the title itself, with nothing behind Details", async (error) => {
  expect(voiceErrorTitle(error)).toBe(error);
  expect(voiceErrorReason(error)).toBe("");
  expect(hasDetails(await render(error))).toBe(false);
});

const noop = () => {};
function viewProps(overrides: Partial<VoiceCompanionViewProps>): VoiceCompanionViewProps {
  return {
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
    privacy: "Audio goes to the provider.",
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
}

async function renderView(overrides: Partial<VoiceCompanionViewProps>) {
  platform.native = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(createElement(VoiceCompanionView, viewProps(overrides))));
  return element;
}

const primaryButtons = (scope: Element) =>
  [...scope.querySelectorAll("button")].filter(
    (button) => button.dataset.buttonVariant === "primary",
  );

it("states the real reason on the status line instead of Ready to connect", async () => {
  const view = await renderView({
    error: "Host rejected request: [DESKTOP_RELAY_TIMEOUT] No reply within 20s",
  });
  expect(view.textContent).toContain("The desktop did not respond.");
  expect(view.textContent).not.toContain("Ready to connect");
  expect(view.textContent).not.toContain("Voice needs attention");
});

it("shows an unknown error's own text under the generic status line", async () => {
  const view = await renderView({ error: "socket hang up" });
  const visible = view.cloneNode(true) as HTMLElement;
  // The assertive live region is read aloud only; it carries the raw text.
  visible.querySelectorAll('[role="alert"]').forEach((node) => node.remove());
  expect(visible.textContent).toContain("Voice needs attention");
  expect(visible.textContent).toContain("socket hang up");
  expect(hasDetails(view)).toBe(false);
  expect(visible.textContent).not.toContain("Ready to connect");
});

it("shows exactly one primary button: Reconnect replaces Start voice and Dismiss is quiet", async () => {
  const onStart = vi.fn();
  const onDismissError = vi.fn();
  const view = await renderView({ error: "socket hang up", onStart, onDismissError });
  const primary = primaryButtons(view);
  expect(primary.map((button) => button.textContent)).toEqual(["Reconnect"]);
  expect(view.textContent).not.toContain("Start voice");
  const dismiss = [...view.querySelectorAll("button")].find(
    (button) => button.textContent === "Dismiss",
  )!;
  expect(dismiss.dataset.buttonVariant).toBe("ghost");
  await act(async () => primary[0].click());
  expect(onDismissError).toHaveBeenCalledOnce();
  expect(onStart).toHaveBeenCalledOnce();
});

it("keeps Start voice as the one primary button without an error", async () => {
  const view = await renderView({});
  expect(primaryButtons(view).map((button) => button.textContent)).toEqual(["Start voice"]);
});

it("renders no status dot beside the status line", async () => {
  const view = await renderView({ visualState: "error", error: "socket hang up" });
  expect(view.querySelector('[data-appearance="solid"][data-tone]')).toBeNull();
});

it("shrinks the idle orb for a notice and keeps it large beside work rows, live or empty", async () => {
  const orbSize = (view: Element) =>
    view.querySelector('[data-call-art="orb"]')?.getAttribute("data-size");
  const work = createElement("div", null, "Work rows");
  expect(orbSize(await renderView({ error: "socket hang up" }))).toBe("small");
  await act(async () => root!.unmount());
  element!.remove();
  // Work rows are in the side panel, so they take no room from the orb.
  expect(orbSize(await renderView({ voiceWork: work, hasWork: true }))).toBe("stage");
  await act(async () => root!.unmount());
  element!.remove();
  // A work list element with no visible entries is empty: the orb stays large.
  expect(orbSize(await renderView({ voiceWork: work, hasWork: false }))).toBe("stage");
  await act(async () => root!.unmount());
  element!.remove();
  expect(orbSize(await renderView({}))).toBe("stage");
  await act(async () => root!.unmount());
  element!.remove();
  expect(orbSize(await renderView({ status: "live", error: "socket hang up" }))).toBe("stage");
  await act(async () => root!.unmount());
  element!.remove();
  expect(orbSize(await renderView({ fullScreen: true, error: "socket hang up" }))).toBe("stage");
});

it("titles a failed session create with its own sentence and keeps the raw cause as detail", () => {
  const title = "Could not create session.";
  const error = voiceTitledError(title, new Error("ENOENT: no such file, mkdir 'C:/x'"));
  expect(voiceErrorTitle(error)).toBe(title);
  expect(voiceErrorDetail(error)).toBe("ENOENT: no such file, mkdir 'C:/x'");
  // No cause: the sentence alone, nothing to hide behind Details.
  expect(voiceTitledError(title, undefined)).toBe(title);
  // Raw text that merely starts with another line keeps the generic title.
  expect(voiceErrorTitle("socket hang up\nmore")).toBe("Voice needs attention");
  expect(voiceErrorDetail("socket hang up")).toBe("socket hang up");
});

it("names the privacy info button, which opens its explanation", async () => {
  const view = await renderView({});
  const info = view.querySelector<HTMLButtonElement>('button[aria-label="Privacy"]')!;
  expect(info.getAttribute("aria-haspopup")).toBe("dialog");
});

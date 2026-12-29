// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
const micAccess = vi.hoisted(() => ({ canOpen: false }));
let room = { left: 0, right: 900 };
let pushState: ((state: unknown) => void) | undefined;

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return cmd === "voice_overlay_room" ? room : undefined;
  }),
}));
vi.mock("../model/microphoneAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/microphoneAccess")>()),
  canOpenMicrophoneSettings: () => micAccess.canOpen,
}));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ startDragging: async () => {} }),
}));
vi.mock("../../../platform/tauri/listenWindow", () => ({
  listenWindowAsync: vi.fn(async (event: string, handler: (event: unknown) => void) => {
    if (event === "voice_overlay_state") pushState = (payload) => handler({ payload });
    return () => {};
  }),
}));

const { VoiceOverlayWindow } = await import("./VoiceOverlayWindow");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  micAccess.canOpen = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const choice = {
  id: "choice-1",
  kind: "single",
  prompt: {
    requestId: 1,
    occurrenceId: "o",
    behavior: "nonBlocking",
    questions: [
      {
        id: "q",
        prompt: "Which folder?",
        multiSelect: false,
        allowCustom: false,
        options: [
          { id: "a", label: "workspace" },
          { id: "b", label: "mobile" },
        ],
      },
    ],
  },
};

async function show(state: Record<string, unknown>) {
  await act(async () => {
    pushState?.({ status: "live", statusText: "Listening", ...state });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const fits = () => calls.filter((call) => call.cmd === "voice_overlay_fit").map((c) => c.args!);

it("shares the expanded voice core and conversation while preserving header keyboard movement", async () => {
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  saveVoiceSettings({ ...loadVoiceSettings(), compact: false });
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({
    visualState: "listening",
    name: "Emir",
    chatTurns: [
      { id: 1, role: "owner", text: "Earlier question" },
      { id: 2, role: "assistant", text: "Earlier answer" },
      { id: 3, role: "owner", text: "Latest question" },
    ],
    transcript: "Do not duplicate this snapshot",
  });
  expect(host.querySelector('[data-call-art="wave"][data-state="listening"]')).not.toBeNull();

  expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(0);
  expect(host.textContent).toContain("Latest question");
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Conversation"]')?.click());
  // The native window is transparent, so the panel must paint an opaque floating fill:
  // the card fill is transparent on most canvases and let the desktop show through.
  expect(host.querySelector("main")?.getAttribute("data-surface-variant")).toBe("floating");
  expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(3);
  expect(host.textContent).not.toContain("Do not duplicate this snapshot");
  expect(host.querySelector("header button[aria-label^='Move voice']")).toBeNull();
  act(() =>
    host
      .querySelector("header")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(calls).toContainEqual({ cmd: "voice_overlay_nudge", args: { dx: 16, dy: 0 } });
  const moves = calls.filter((call) => call.cmd === "voice_overlay_nudge").length;
  act(() =>
    host
      .querySelector("header button")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
  );
  expect(calls.filter((call) => call.cmd === "voice_overlay_nudge")).toHaveLength(moves);
  await show({
    visualState: "connected",
    statusText: "Connected with microphone off",
    muted: true,
    chatTurns: [],
  });
  expect(host.querySelector('[data-state="connected"]')).not.toBeNull();
  expect(host.textContent).toContain("Connected with microphone off");
  expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(0);
});

it("reveals the waiting approval from compact mode and returns to its owner", async () => {
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  const { emitTo } = await import("@tauri-apps/api/event");
  saveVoiceSettings({ ...loadVoiceSettings(), compact: true });
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ waitingApproval: "approval-a" });
  expect(host.querySelector("main")?.hasAttribute("data-compact")).toBe(false);
  const review = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Review",
  );
  expect(review).toBeDefined();
  await act(async () => review?.click());
  expect(calls.some(({ cmd }) => cmd === "voice_overlay_show_owner")).toBe(true);
  expect(emitTo).toHaveBeenCalledWith("main", "voice_overlay_review_approval", "approval-a");
  await show({ waitingApproval: undefined });
  expect(host.querySelector("main")?.hasAttribute("data-compact")).toBe(true);
});

it("opens a question beside the detached companion on the side with room", async () => {
  room = { left: 0, right: 900 };
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ choice });
  const side = host.querySelector("aside")!;
  expect(side.textContent).toContain("Which folder?");
  expect(host.querySelector("main")?.contains(side)).toBe(false);
  expect(host.firstElementChild?.getAttribute("data-side")).toBe("right");
  expect(fits().at(-1)).toMatchObject({ width: 728 });
  expect(fits().some((args) => args.shiftX)).toBe(false);
});

it("grows to the left near the right screen edge and moves back when answered", async () => {
  room = { left: 900, right: 0 };
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ choice });
  expect(host.firstElementChild?.getAttribute("data-side")).toBe("left");
  expect(fits().find((args) => args.shiftX)).toMatchObject({ width: 728, shiftX: -348 });
  calls.length = 0;
  await show({ choice: null });
  expect(host.querySelector("aside")).toBeNull();
  expect(fits().find((args) => args.shiftX)).toMatchObject({ width: 380, shiftX: 348 });
});

it("keeps the question inside the window when the screen has no room beside it", async () => {
  room = { left: 100, right: 100 };
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ choice });
  expect(host.querySelector("aside")).toBeNull();
  expect(host.querySelector("main")?.textContent).toContain("Which folder?");
});

const unreachable = "The app window did not receive that. Return to the app and try again.";

it("shows a failure when a command cannot reach the owner window", async () => {
  const { emitTo } = await import("@tauri-apps/api/event");
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({});
  expect(host.textContent).not.toContain(unreachable);
  vi.mocked(emitTo).mockRejectedValue(new Error("window gone"));
  const disconnect = [...host.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Disconnect voice",
  )!;
  await act(async () => disconnect.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(unreachable);
  vi.mocked(emitTo).mockResolvedValue(undefined);
});

it("keeps a question answerable and says so when the answer cannot be delivered", async () => {
  const { emitTo } = await import("@tauri-apps/api/event");
  room = { left: 100, right: 100 };
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ choice });
  vi.mocked(emitTo).mockRejectedValue(new Error("window gone"));
  const option = host.querySelector<HTMLElement>('input[type="radio"]')!;
  await act(async () => option.click());
  const send = [...host.querySelectorAll("button")].find((b) => b.textContent === "Send answer")!;
  await act(async () => send.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.textContent).toContain(unreachable);
  expect(host.textContent).toContain("Answer was not sent. Your answer is kept; try again.");
  vi.mocked(emitTo).mockResolvedValue(undefined);
});

it("gives the floating pill the in-app pill's controls: microphone, End, More and Expand", async () => {
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  saveVoiceSettings({ ...loadVoiceSettings(), compact: true });
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ visualState: "listening", name: "Emir", title: "Voice companion" });
  const header = host.querySelector("header")!;
  const names = [...header.querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent?.trim(),
  );
  expect(names).toEqual([
    "Move voice window",
    "Mute microphone",
    "Disconnect voice",
    "More voice options",
    "Expand voice companion",
  ]);
  expect(header.textContent).not.toContain("End call");
});

it("shows a speaker notice beside the call, never as a failure", async () => {
  const { emitTo } = await import("@tauri-apps/api/event");
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  const speakerNotice = "This system cannot switch speakers. Replies play on the system default.";
  saveVoiceSettings({ ...loadVoiceSettings(), compact: false });
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ speakerNotice });
  expect(host.textContent).toContain(speakerNotice);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector("main")?.getAttribute("data-surface-frame")).not.toBe("danger");
  const dismiss = [...host.querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!;
  vi.mocked(emitTo).mockClear();
  await act(async () => dismiss.click());
  expect(JSON.stringify(vi.mocked(emitTo).mock.calls)).toContain("dismissSpeakerNotice");
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), compact: true }));
  await show({ speakerNotice });
  expect(host.textContent).toContain(speakerNotice);
});

it("mirrors lost speech as a warning and leaves dismissal to the call owner", async () => {
  const { emitTo } = await import("@tauri-apps/api/event");
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  const speechLossNotice = "Some of your speech was lost. Please say it again.";
  saveVoiceSettings({ ...loadVoiceSettings(), compact: false });
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  await show({ speechLossNotice, visualState: "listening" });

  const warning = host.querySelector('[role="status"][data-tone="warning"]')!;
  expect(warning.textContent).toContain(speechLossNotice);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector("main")?.getAttribute("data-voice-state")).toBe("listening");
  await act(async () => warning.querySelector("button")!.click());
  expect(vi.mocked(emitTo)).toHaveBeenCalledWith(
    "main",
    "voice_overlay_command",
    "dismissSpeechLossNotice",
  );

  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), compact: true }));
  await show({ speechLossNotice, visualState: "listening" });
  expect(host.querySelector("header")?.textContent).toContain(speechLossNotice);
  await show({ speechLossNotice: "", visualState: "listening" });
  expect(host.textContent).not.toContain(speechLossNotice);
});

it("says what failed in the alert itself", async () => {
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  saveVoiceSettings({ ...loadVoiceSettings(), compact: false });
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));
  const suspended = "Voice playback is suspended. Start voice again.";
  const alert = () => host.querySelector('[role="alert"]')!.textContent;
  await show({ error: suspended });
  // The frame and the light name the failure; the window keeps the shared floating ground.
  expect(host.querySelector("main")?.getAttribute("data-surface-variant")).toBe("floating");
  expect(host.querySelector("main")?.getAttribute("data-surface-frame")).toBe("danger");
  expect(alert()).toContain(suspended);
  expect(alert()).not.toContain("Voice needs attention");
  expect(host.textContent).not.toContain("Details");
  await show({ error: "socket hang up" });
  expect(alert()).toContain("Voice needs attention: socket hang up");
  expect(host.textContent).not.toContain("Details");
});

it("hands setup and supported microphone-block recovery actions to the owner and reports unreachable owner", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  const { emitTo } = await import("@tauri-apps/api/event");
  const { saveVoiceSettings, loadVoiceSettings } = await import("../model/voiceSettings");
  const { microphoneBlockedMessage, webviewMicrophoneBlockedMessage } =
    await import("../model/microphoneAccess");
  saveVoiceSettings({ ...loadVoiceSettings(), compact: false });
  micAccess.canOpen = true;
  await act(async () => root.render(createElement(VoiceOverlayWindow, { owner: "main" })));

  const buttonNamed = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === label,
    );

  // 1. Setup refusal offers Voice settings + Dismiss and routes through showApp to the owner.
  await show({
    error:
      "Host rejected request: Voice setup is incomplete: Whisper model. Open Settings → Chat → Voice companion.",
  });
  expect(buttonNamed("Dismiss")).toBeTruthy();
  const voiceSettings = buttonNamed("Voice settings");
  expect(voiceSettings).toBeTruthy();
  vi.mocked(emitTo).mockClear();
  calls.length = 0;
  await act(async () => voiceSettings!.click());
  expect(calls.some(({ cmd }) => cmd === "voice_overlay_show_owner")).toBe(true);
  expect(emitTo).toHaveBeenCalledWith("main", "voice_overlay_command", "openVoiceSettings");

  // 2. OS-blocked microphone on supported platform offers Review access + guidance + Dismiss.
  const blocked = microphoneBlockedMessage();
  await show({ error: blocked });
  expect(host.textContent).toContain(blocked);
  expect(buttonNamed("Dismiss")).toBeTruthy();
  const reviewAccess = buttonNamed("Review access");
  expect(reviewAccess).toBeTruthy();
  vi.mocked(emitTo).mockClear();
  calls.length = 0;
  await act(async () => reviewAccess!.click());
  expect(calls.some(({ cmd }) => cmd === "voice_overlay_show_owner")).toBe(true);
  expect(emitTo).toHaveBeenCalledWith("main", "voice_overlay_command", "openMicrophoneSettings");

  // 3. Unreachable owner surfaces recovery feedback.
  vi.mocked(invoke).mockRejectedValueOnce(new Error("owner gone"));
  await act(async () => reviewAccess!.click());
  expect(host.textContent).toContain(unreachable);

  // 4. Negative cases: webview-only refusal and missing microphone never offer OS settings.
  await show({ error: webviewMicrophoneBlockedMessage() });
  expect(buttonNamed("Review access")).toBeUndefined();
  expect(buttonNamed("Voice settings")).toBeUndefined();
  expect(buttonNamed("Dismiss")).toBeTruthy();

  await show({ error: "No microphone was found." });
  expect(buttonNamed("Review access")).toBeUndefined();
  expect(buttonNamed("Voice settings")).toBeUndefined();
  expect(buttonNamed("Dismiss")).toBeTruthy();

  // 5. Unsupported platform (canOpenMicrophoneSettings() === false) keeps guidance + Dismiss only.
  micAccess.canOpen = false;
  await show({ error: blocked });
  expect(host.textContent).toContain(blocked);
  expect(buttonNamed("Review access")).toBeUndefined();
  expect(buttonNamed("Dismiss")).toBeTruthy();
});

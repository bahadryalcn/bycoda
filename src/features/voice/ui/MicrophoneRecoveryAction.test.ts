// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ open: vi.fn(), request: vi.fn() }));
vi.mock("../../../platform/tauri/privacySettings", () => ({ openPrivacySettings: native.open }));
vi.mock("../../../platform/tauri/systemPermissions", () => ({
  systemPermissionsStatus: async () => ({
    version: 1,
    platform: "windows",
    signing: "unknown",
    elevated: false,
    entries: [{ id: "microphone", state: "denied", canRequest: false, canOpenSettings: true }],
  }),
  requestSystemPermission: native.request,
}));
vi.mock("../model/microphoneAccess", () => ({
  canOpenMicrophoneSettings: () => true,
  isMicrophoneBlocked: (message: string) => message === "OS denied",
}));
import { VoiceRecoveryAction } from "./MicrophoneRecoveryAction";
import { OPEN_SETTINGS_EVENT } from "../../settings/public/settingsLink";
import { setLanguagePreference } from "../../../shared/i18n";
import { voiceError } from "../model/voiceAssistantNotices";
import { voiceEngineMessage } from "../model/voiceEngineMessages";
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function render(message: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(VoiceRecoveryAction, { message })));
}
const button = (name: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === name,
  );
it("opens a guide without prompting, then opens settings only on an explicit action", async () => {
  native.open.mockResolvedValue(undefined);
  await render("OS denied");
  expect(native.request).not.toHaveBeenCalled();
  await act(async () => button("Review access")!.click());
  expect(native.open).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Let desktop apps access your microphone");
  await act(async () => button("Open settings")!.click());
  expect(native.open).toHaveBeenCalledExactlyOnceWith("microphone");
  expect(document.body.textContent).toContain("Waiting for access");
});
it("shows a settings failure and allows retry without claiming access", async () => {
  native.open.mockRejectedValueOnce(new Error("settings failed")).mockResolvedValue(undefined);
  await render("OS denied");
  await act(async () => button("Review access")!.click());
  await act(async () => button("Open settings")!.click());
  expect(document.body.textContent).toContain("Couldn’t open the permission prompt or settings.");
  await act(async () => button("Open settings")!.click());
  expect(native.open).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).not.toContain("Access is ready");
});
it.each(["webview denied", "No microphone was found."])(
  "does not send %s to OS settings",
  async (message) => {
    await render(message);
    expect(container.querySelector("button")).toBeNull();
  },
);

it("takes a Host setup refusal to voice settings", async () => {
  const opened = vi.fn();
  window.addEventListener(OPEN_SETTINGS_EVENT, opened, { once: true });
  try {
    await render(
      "Host rejected request: Voice setup is incomplete: Whisper model. Open Settings → Chat → Voice companion.",
    );
    const details = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Technical details"]',
    );
    expect(details).not.toBeNull();
    await act(async () => details!.click());
    expect(document.body.textContent).toContain("Whisper model");
    expect(document.body.textContent).not.toContain("Chat → Voice companion");
    await act(async () => button("Voice settings")!.click());
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ detail: "voice" }));
    expect(native.open).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener(OPEN_SETTINGS_EVENT, opened);
  }
});

it("maps missing/rejected key and voice setup directions to Voice settings across current and legacy Host wording", async () => {
  const opened = vi.fn();
  window.addEventListener(OPEN_SETTINGS_EVENT, opened, { once: true });
  try {
    await setLanguagePreference("tr");
    const cases: [string, string][] = [
      [
        "Add your ElevenLabs API key in Voice settings.",
        "Add your ElevenLabs API key in Chat settings.",
      ],
      [
        "ElevenLabs rejected the API key. Update it in Voice settings.",
        "ElevenLabs rejected the API key. Update it in Chat settings.",
      ],
      [
        "Natural voice disconnected. Check voice setup in Voice settings.",
        "Natural voice disconnected. Check voice setup in Chat settings.",
      ],
      [
        "The natural voice could not start. Check the voice installation and available memory in Voice settings.",
        "The natural voice could not start. Check the voice installation and available memory in Chat settings.",
      ],
      [
        "Local voice playback failed. Check the voice installation in Voice settings.",
        "Local voice playback failed. Check the voice installation in Chat settings.",
      ],
      [
        "GPU voice is unavailable. Install GPU support or choose CPU in Voice settings.",
        "GPU voice is unavailable. Install GPU support or choose CPU in Chat settings.",
      ],
    ];
    for (const [current, legacy] of cases) {
      const translatedCurrent = voiceEngineMessage(current);
      const translatedLegacy = voiceEngineMessage(legacy);
      const translatedPrefixed = voiceError(
        new Error(`Host rejected request: ${legacy}`),
        "fallback",
      );
      expect(translatedCurrent).toBe(translatedLegacy);
      expect(translatedPrefixed).toBe(translatedCurrent);
      expect(translatedCurrent).toContain("Ses ayarlar");
      expect(translatedCurrent).not.toContain("Sohbet ayarlar");
    }
    await setLanguagePreference("en");
    for (const [current, legacy] of cases) {
      expect(voiceEngineMessage(current)).toBe(current);
      expect(voiceEngineMessage(legacy)).toBe(current);
      expect(voiceEngineMessage(`Error: Host rejected request: ${legacy}`)).toBe(current);
      expect(voiceEngineMessage(current)).toContain("Voice settings");
    }
    await render("Voice setup is incomplete: Whisper model. Open Settings → Voice.");
    await act(async () => button("Voice settings")!.click());
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ detail: "voice" }));
  } finally {
    await act(async () => {
      await setLanguagePreference("en");
    });
    window.removeEventListener(OPEN_SETTINGS_EVENT, opened);
  }
});

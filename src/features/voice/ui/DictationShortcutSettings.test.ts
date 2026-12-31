// @vitest-environment happy-dom
import { chooseSelect, selectTrigger } from "../../../shared/ui/Select.test-support";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ isWin: true, isTauri: true }));
const shortcutState = vi.hoisted(() => ({ key: "Ctrl+Win" as string | null }));
const backend = vi.hoisted(() => ({
  inspect: vi.fn(),
  setup: vi.fn(),
  setupStatus: vi.fn(),
  browse: vi.fn(),
  openUrl: vi.fn(),
  cloudStatus: vi.fn(),
  setCloudKey: vi.fn(),
  transcriptionModels: vi.fn(),
}));

vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  get IS_WIN() {
    return platform.isWin;
  },
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => platform.isTauri,
}));
vi.mock("../../settings/public/useKeybindingShortcut", () => ({
  useKeybindingShortcut: () => shortcutState.key,
}));
vi.mock("../model/localVoiceClient", () => ({ localVoiceBackend: backend }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: backend.browse }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: backend.openUrl }));
vi.mock("../../assistant/model/assistantClient", () => ({
  useAssistantSnapshot: () => ({ snapshot: undefined }),
  assistantIdentity: () => ({ title: "Assistant" }),
}));

import { RevealedSetting } from "../../../shared/ui/settings";
import { searchSettings, settingsSectionForAnchor } from "../../settings/model/settings";
import { loadVoiceSettings, saveVoiceSettings } from "../model/voiceSettings";
import { voiceSaveFailures } from "../model/voiceSettingsSave";
import { DictationSettings } from "./DictationSettings";
import { WINDOWS_DICTATION_ROW_IDS } from "./DictationShortcutSettings";

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  platform.isWin = true;
  platform.isTauri = true;
  shortcutState.key = "Ctrl+Win";
  backend.inspect.mockResolvedValue({ ready: true, missing: [] });
  backend.setupStatus.mockResolvedValue({ state: "idle" });
  backend.cloudStatus.mockResolvedValue({ elevenlabs: false });
  backend.transcriptionModels.mockResolvedValue([]);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  localStorage.clear();
  voiceSaveFailures.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function renderPage(revealed?: string) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      revealed
        ? createElement(
            RevealedSetting.Provider,
            { value: revealed },
            createElement(DictationSettings),
          )
        : createElement(DictationSettings),
    ),
  );
}

const row = (id: string) => container.querySelector<HTMLElement>(`[data-setting-id="${id}"]`);

it("shows Windows dictation controls only on Windows desktop and hides irrelevant rows", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
  await renderPage();

  // Default Windows state: bycoda scope, hold mode, auto top indicator.
  expect(row("dictation-key")).not.toBeNull();
  expect(row("dictation-global")?.textContent).toContain(
    "Choose Windows to use the shortcut outside bycoda with speech recognition on this computer.",
  );
  expect(row("dictation-mode")).not.toBeNull();
  expect(row("dictation-hold-time")).not.toBeNull();
  expect(row("dictation-island")).not.toBeNull();
  expect(row("dictation-island-position")).not.toBeNull();
  // Irrelevant rows stay hidden until their mode/scope applies.
  expect(row("dictation-destination")).toBeNull();
  expect(row("dictation-send-on-release")).toBeNull();

  // Cloud engine updates the visible route explanation before enabling Windows scope.
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), dictationEngine: "openai" }));
  expect(row("dictation-global")?.textContent).toContain(
    "Choose Windows to use the shortcut outside bycoda and send audio to OpenAI.",
  );

  // Enable Windows scope: destination appears; switching back hides it while preserving choice.
  const windowsRadio = [
    ...row("dictation-global")!.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((button) => button.textContent?.trim() === "Windows")!;
  await act(async () => windowsRadio.click());
  expect(loadVoiceSettings().dictationGlobal).toBe(true);
  expect(row("dictation-global")?.textContent).toContain(
    "Windows listens for your dictation shortcut outside bycoda and sends audio to OpenAI.",
  );
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), dictationEngine: "local" }));
  expect(row("dictation-global")?.textContent).toContain(
    "Windows listens for your dictation shortcut outside bycoda using speech recognition on this computer.",
  );
  expect(row("dictation-destination")).not.toBeNull();

  await chooseSelect(selectTrigger(container, "When outside bycoda"), "Insert into focused field");
  expect(loadVoiceSettings().dictationDestination).toBe("insert");
  expect(row("dictation-destination")?.textContent).toContain("falls back to copy");

  const appRadio = [
    ...row("dictation-global")!.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((button) => button.textContent?.trim() === "bycoda")!;
  await act(async () => appRadio.click());
  expect(loadVoiceSettings()).toMatchObject({
    dictationGlobal: false,
    dictationDestination: "insert",
  });
  expect(row("dictation-destination")).toBeNull();

  // Tap mode hides hold time and send-on-release without losing saved hold time.
  expect(loadVoiceSettings().dictationSendOnSecondPress).toBe(false);
  await act(async () =>
    row("dictation-send-on-second-press")!
      .querySelector<HTMLButtonElement>('[role="switch"]')!
      .click(),
  );
  expect(loadVoiceSettings().dictationSendOnSecondPress).toBe(true);
  await chooseSelect(selectTrigger(container, "Hold time"), "1 second");
  expect(loadVoiceSettings().dictationHoldMs).toBe(1000);
  await chooseSelect(selectTrigger(container, "Shortcut mode"), "Tap to toggle");
  expect(loadVoiceSettings()).toMatchObject({ dictationMode: "tap", dictationHoldMs: 1000 });
  expect(row("dictation-hold-time")).toBeNull();
  expect(row("dictation-send-on-release")).toBeNull();

  // Push-to-talk mode shows hold time (with options up to 2s) and send-on-release.
  await chooseSelect(selectTrigger(container, "Shortcut mode"), "Push to talk");
  expect(loadVoiceSettings().dictationMode).toBe("pushToTalk");
  expect(row("dictation-send-on-second-press")).toBeNull();
  expect(row("dictation-hold-time")).not.toBeNull();
  expect(row("dictation-send-on-release")).not.toBeNull();
  await chooseSelect(selectTrigger(container, "Hold time"), "2 seconds");
  expect(loadVoiceSettings().dictationHoldMs).toBe(2000);

  const sendToggle = row("dictation-send-on-release")!.querySelector<HTMLButtonElement>(
    '[role="switch"]',
  )!;
  await act(async () => sendToggle.click());
  expect(loadVoiceSettings().dictationSendOnRelease).toBe(true);

  // Switching back to Hold hides send-on-release while preserving its saved choice.
  await chooseSelect(selectTrigger(container, "Shortcut mode"), "Hold to start");
  expect(row("dictation-send-on-release")).toBeNull();
  expect(loadVoiceSettings().dictationSendOnRelease).toBe(true);

  // Floating indicator mode and position persist and reset cleanly.
  const alwaysRadio = [
    ...row("dictation-island")!.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((button) => button.textContent?.trim() === "Always")!;
  await act(async () => alwaysRadio.click());
  const bottomRadio = [
    ...row("dictation-island-position")!.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((button) => button.textContent?.trim() === "Bottom")!;
  await act(async () => bottomRadio.click());
  expect(loadVoiceSettings()).toMatchObject({
    dictationIsland: "always",
    dictationIslandPosition: "bottom",
  });

  await act(async () =>
    row("dictation-island-position")!.querySelector<HTMLButtonElement>(".settings-reset")!.click(),
  );
  expect(loadVoiceSettings().dictationIslandPosition).toBe("top");
});

it("warns when Windows scope is on while the dictation shortcut is disabled", async () => {
  shortcutState.key = null;
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationEnabled: true,
    dictationGlobal: true,
  });
  await renderPage();

  expect(row("dictation-key")?.textContent).toContain("Disabled");
  expect(row("dictation-global")?.textContent).toContain(
    "Assign a dictation shortcut in Settings → Shortcuts to use dictation outside bycoda.",
  );
});

it("keeps row-local retry feedback when saving a Windows dictation preference fails", async () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationEnabled: true,
    dictationMode: "pushToTalk",
  });
  await renderPage();

  const write = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("QuotaExceededError");
  });
  const sendRow = row("dictation-send-on-release")!;
  await act(async () => sendRow.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(loadVoiceSettings().dictationSendOnRelease).toBe(false);
  expect(sendRow.textContent).toContain("could not be saved");
  write.mockRestore();

  await act(async () =>
    [...sendRow.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Retry")!
      .click(),
  );
  expect(loadVoiceSettings().dictationSendOnRelease).toBe(true);
  expect(sendRow.textContent).not.toContain("could not be saved");
});

it.each(WINDOWS_DICTATION_ROW_IDS)(
  "reveals %s via settings search on Windows desktop while dictation is off",
  async (id) => {
    await renderPage(id);
    const before = loadVoiceSettings();
    expect(row(id)).not.toBeNull();
    expect(loadVoiceSettings()).toEqual(before);
  },
);

it.each([
  [false, true],
  [true, false],
])(
  "hides all Windows-only dictation controls when isWin=%s and isTauri=%s",
  async (isWin, isTauri) => {
    platform.isWin = isWin;
    platform.isTauri = isTauri;
    saveVoiceSettings({
      ...loadVoiceSettings(),
      dictationEnabled: true,
      dictationGlobal: true,
      dictationMode: "pushToTalk",
      dictationSendOnRelease: true,
      dictationDestination: "copy",
      dictationIsland: "always",
      dictationIslandPosition: "bottom",
    });
    await renderPage();

    expect(row("dictation-key")).not.toBeNull();
    expect(row("dictation-hold-time")).not.toBeNull();
    for (const id of WINDOWS_DICTATION_ROW_IDS) {
      expect(row(id), id).toBeNull();
    }
    expect(loadVoiceSettings()).toMatchObject({
      dictationGlobal: true,
      dictationMode: "pushToTalk",
      dictationSendOnRelease: true,
      dictationDestination: "copy",
      dictationIsland: "always",
      dictationIslandPosition: "bottom",
    });
  },
);

it("indexes Windows dictation settings in search only on Windows desktop", () => {
  platform.isWin = true;
  platform.isTauri = true;
  for (const [query, settingId] of [
    ["Shortcut scope", "dictation-global"],
    ["Push to talk", "dictation-mode"],
    ["Send on second press", "dictation-send-on-second-press"],
    ["Send on release", "dictation-send-on-release"],
    ["When outside bycoda", "dictation-destination"],
    ["Show floating indicator", "dictation-island"],
    ["Floating indicator", "dictation-island-position"],
  ] as const) {
    expect(searchSettings(query, 100), query).toContainEqual(
      expect.objectContaining({ section: "dictation", settingId }),
    );
    expect(settingsSectionForAnchor("voice", settingId)).toBe("dictation");
  }

  platform.isWin = false;
  for (const settingId of WINDOWS_DICTATION_ROW_IDS) {
    expect(
      searchSettings("dictation", 100).some((result) => result.settingId === settingId),
      settingId,
    ).toBe(false);
  }

  platform.isWin = true;
  platform.isTauri = false;
  for (const settingId of WINDOWS_DICTATION_ROW_IDS) {
    expect(
      searchSettings("dictation", 100).some((result) => result.settingId === settingId),
      settingId,
    ).toBe(false);
  }
});

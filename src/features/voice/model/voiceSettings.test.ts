// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import {
  DICTATION_DESTINATIONS,
  DICTATION_HOLD_TIMES,
  DICTATION_ISLAND_POSITIONS,
  DICTATION_ISLANDS,
  DICTATION_MODES,
  dictationLanguage,
  dictationRuntimeSettings,
  loadVoiceSettings,
  saveVoiceSettings,
  subscribeVoiceSettings,
  voiceRuntimeSettings,
} from "./voiceSettings";

afterEach(() => localStorage.clear());

it("bounds dictation preferences without splitting UTF-16 and preserves dynamic cloud models", () => {
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({
      dictationModels: { openrouter: "vendor/new-transcription-model" },
      dictationDictionary: [
        { term: `${"x".repeat(199)}🦊`, aliases: ["by coda"], projectId: "project-a" },
        null,
      ],
      dictationCleanup: {
        enabled: true,
        model: "model",
        instructions: "x".repeat(5000),
        translateToEnglish: true,
      },
      dictationHoldMs: 0,
    }),
  );
  const settings = loadVoiceSettings();
  expect(settings.dictationModels.openrouter).toBe("vendor/new-transcription-model");
  expect(settings.dictationDictionary).toEqual([
    { term: "x".repeat(199), aliases: ["by coda"], projectId: "project-a" },
  ]);
  expect(settings.dictationCleanup.instructions).toHaveLength(4000);
  // No saved value may turn dictation on with a short press.
  expect(settings.dictationHoldMs).toBe(600);
  for (const dictationHoldMs of DICTATION_HOLD_TIMES) {
    saveVoiceSettings({ ...settings, dictationHoldMs });
    expect(loadVoiceSettings().dictationHoldMs).toBe(dictationHoldMs);
  }
});

it("keeps both voice and dictation off for a fresh preference", () => {
  expect(loadVoiceSettings()).toMatchObject({ enabled: false, dictationEnabled: false });
});

it.each([true, false])("inherits legacy dictation visibility from voice enabled=%s", (enabled) => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled }));
  expect(loadVoiceSettings()).toMatchObject({ enabled, dictationEnabled: enabled });
});

it.each([
  [true, false],
  [false, true],
])("persists independent voice=%s and dictation=%s choices", (enabled, dictationEnabled) => {
  saveVoiceSettings({ ...loadVoiceSettings(), enabled, dictationEnabled });
  expect(loadVoiceSettings()).toMatchObject({ enabled, dictationEnabled });
  saveVoiceSettings({ ...loadVoiceSettings(), enabled: !enabled });
  expect(loadVoiceSettings()).toMatchObject({ enabled: !enabled, dictationEnabled });
});

it("keeps a chosen call appearance and falls back to the wave", () => {
  saveVoiceSettings({ ...loadVoiceSettings(), callVisual: "orb" });
  expect(loadVoiceSettings().callVisual).toBe("orb");
  saveVoiceSettings({ ...loadVoiceSettings(), callVisual: "wave" });
  expect(loadVoiceSettings().callVisual).toBeUndefined();
  localStorage.setItem("bycoda.voice", JSON.stringify({ callVisual: "sphere" }));
  expect(loadVoiceSettings().callVisual).toBeUndefined();
});

it("defaults older settings to mark and expanded while preserving runtime configuration", () => {
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({ enabled: true, natural: false, python: " custom-python " }),
  );
  expect(loadVoiceSettings()).toMatchObject({
    enabled: true,
    natural: false,
    visual: "mark",
    compact: false,
  });
  expect(voiceRuntimeSettings(loadVoiceSettings())).toEqual({
    natural: false,
    python: "custom-python",
  });
});

it.each([null, false, 3, "unknown", {}, ["wave"]])(
  "rejects invalid visual values: %j",
  (visual) => {
    localStorage.setItem("bycoda.voice", JSON.stringify({ visual, compact: "true" }));
    expect(loadVoiceSettings()).toMatchObject({ visual: "mark", compact: false });
  },
);

it.each(["mark", "wave", "dots", "orb"] as const)(
  "persists %s and compact mode and broadcasts the change",
  (visual) => {
    const listener = vi.fn();
    const stop = subscribeVoiceSettings(listener);
    const previous = loadVoiceSettings();
    saveVoiceSettings({ ...previous, visual, compact: true });
    expect(loadVoiceSettings()).toEqual({ ...previous, visual, compact: true });
    expect(listener).toHaveBeenCalledOnce();
    expect(voiceRuntimeSettings(loadVoiceSettings())).toEqual(voiceRuntimeSettings(previous));
    stop();
  },
);

it("keeps a valid speaker per engine and sends only a non-default Supertonic speaker", () => {
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({ speakers: { supertonic: "F2", grok: "rex", openai: "nope" } }),
  );
  const settings = loadVoiceSettings();
  expect(settings.speakers).toEqual({ supertonic: "F2", grok: "rex", openai: "marin" });
  expect(voiceRuntimeSettings(settings)).toMatchObject({ natural: true, voiceId: "F2" });
  expect(
    voiceRuntimeSettings({ ...settings, speakers: { ...settings.speakers, supertonic: "M1" } }),
  ).not.toHaveProperty("voiceId");
  expect(voiceRuntimeSettings({ ...settings, engine: "voxcpm2" })).not.toHaveProperty("voiceId");
  localStorage.removeItem("bycoda.voice");
});

it("never forces the interface language on cloud dictation, which would translate speech", () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ dictationLanguage: "xx" }));
  const settings = loadVoiceSettings();
  expect(settings.dictationLanguage).toBe("auto");
  // Automatic: cloud providers detect the language; local Whisper keeps the hint.
  expect(dictationLanguage({ ...settings, dictationEngine: "xai" }, "en-US")).toBe("");
  expect(dictationLanguage({ ...settings, dictationEngine: "local" }, "en-US")).toBe("en");
  // A chosen language is sent to every recognizer.
  localStorage.setItem("bycoda.voice", JSON.stringify({ dictationLanguage: "tr" }));
  const chosen = loadVoiceSettings();
  expect(dictationLanguage({ ...chosen, dictationEngine: "xai" }, "en-US")).toBe("tr");
  expect(dictationLanguage({ ...chosen, dictationEngine: "local" }, "en-US")).toBe("tr");
});

it("parses the return call settings backward compatibly", async () => {
  const { loadVoiceSettings } = await import("./voiceSettings");
  const save = (value: unknown) => localStorage.setItem("bycoda.voice", JSON.stringify(value));
  localStorage.removeItem("bycoda.voice");
  expect(loadVoiceSettings().returnCall).toBeUndefined();
  save({ enabled: true });
  expect(loadVoiceSettings()).not.toHaveProperty("returnCall");
  save({ returnCall: true });
  expect(loadVoiceSettings()).toMatchObject({ returnCall: true });
  save({ returnCall: "yes" });
  expect(loadVoiceSettings()).not.toHaveProperty("returnCall");
});

it("defaults, validates and persists Windows dictation shortcut and targeting settings", () => {
  const initial = loadVoiceSettings();
  expect(initial).toMatchObject({
    dictationGlobal: false,
    dictationMode: "hold",
    dictationSendOnRelease: false,
    dictationDestination: "session",
    dictationIsland: "auto",
    dictationIslandPosition: "top",
    dictationHoldMs: 600,
  });
  expect(DICTATION_HOLD_TIMES).toContain(1000);
  expect(DICTATION_HOLD_TIMES).toContain(2000);
  expect(Math.max(...DICTATION_HOLD_TIMES)).toBe(2000);

  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({
      dictationGlobal: "yes",
      dictationMode: "invalid",
      dictationSendOnRelease: 1,
      dictationDestination: "clipboard",
      dictationIsland: "never",
      dictationIslandPosition: "left",
      dictationHoldMs: 2500,
    }),
  );
  expect(loadVoiceSettings()).toMatchObject({
    dictationGlobal: false,
    dictationMode: "hold",
    dictationSendOnRelease: false,
    dictationDestination: "session",
    dictationIsland: "auto",
    dictationIslandPosition: "top",
    dictationHoldMs: 600,
  });

  const beforeRuntime = voiceRuntimeSettings(initial);
  const beforeDictationRuntime = dictationRuntimeSettings(initial);
  for (const dictationMode of DICTATION_MODES) {
    for (const dictationDestination of DICTATION_DESTINATIONS) {
      for (const dictationIsland of DICTATION_ISLANDS) {
        for (const dictationIslandPosition of DICTATION_ISLAND_POSITIONS) {
          saveVoiceSettings({
            ...initial,
            dictationGlobal: true,
            dictationMode,
            dictationSendOnRelease: true,
            dictationDestination,
            dictationIsland,
            dictationIslandPosition,
            dictationHoldMs: 1000,
          });
          const saved = loadVoiceSettings();
          expect(saved).toMatchObject({
            dictationGlobal: true,
            dictationMode,
            dictationSendOnRelease: true,
            dictationDestination,
            dictationIsland,
            dictationIslandPosition,
            dictationHoldMs: 1000,
          });
          expect(voiceRuntimeSettings(saved)).toEqual(beforeRuntime);
          expect(dictationRuntimeSettings(saved)).toEqual(beforeDictationRuntime);
        }
      }
    }
  }
});

it("persists and normalizes automatic spoken notice preferences backward compatibly", () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true, replyMode: "auto" }));
  const legacy = loadVoiceSettings();
  expect(legacy.replyAutoSpeech).toBeUndefined();

  for (const invalid of [null, "auto", 1, true, ["started"]]) {
    localStorage.setItem("bycoda.voice", JSON.stringify({ replyAutoSpeech: invalid }));
    expect(loadVoiceSettings().replyAutoSpeech).toBeUndefined();
  }

  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({
      replyAutoSpeech: { started: true, progress: "yes", completed: false, extra: true },
    }),
  );
  expect(loadVoiceSettings().replyAutoSpeech).toEqual({
    started: true,
    progress: false,
    completed: false,
    attention: true,
  });

  const before = loadVoiceSettings();
  const beforeRuntime = voiceRuntimeSettings(before);
  const beforeDictationRuntime = dictationRuntimeSettings(before);
  const listener = vi.fn();
  const stop = subscribeVoiceSettings(listener);
  saveVoiceSettings({
    ...before,
    replyMode: "silent",
    replyAutoSpeech: { started: true, progress: true, completed: false, attention: true },
  });
  const saved = loadVoiceSettings();
  expect(saved.replyMode).toBe("silent");
  expect(saved.replyAutoSpeech).toEqual({
    started: true,
    progress: true,
    completed: false,
    attention: true,
  });
  expect(listener).toHaveBeenCalledOnce();
  expect(voiceRuntimeSettings(saved)).toEqual(beforeRuntime);
  expect(dictationRuntimeSettings(saved)).toEqual(beforeDictationRuntime);
  stop();
});

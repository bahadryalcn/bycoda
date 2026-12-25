import { describe, expect, it } from "vitest";
import { VOICE_SETTINGS_DEFAULTS } from "../../../voice/model/voiceSettings";
import {
  CLIP_COUNT,
  clipInput,
  clipLengthFits,
  clipNumber,
  clipSpeech,
  NEW_CLIP_DRAFT,
} from "./clipsModel";

describe("clipSpeech", () => {
  it("names a cloud provider only when dictation already uses it", () => {
    const cloudVoiceOnly = { ...VOICE_SETTINGS_DEFAULTS, mode: "openai" as const };
    expect(clipSpeech(cloudVoiceOnly, true).engine).toBe("local");
    expect(
      clipSpeech(
        {
          ...VOICE_SETTINGS_DEFAULTS,
          dictationEngine: "openai",
          dictationModels: { openai: "gpt-4o-transcribe" },
        },
        true,
      ),
    ).toEqual({ engine: "openai", model: "gpt-4o-transcribe" });
  });

  it("does not force the owner's dictation language on a video", () => {
    const speech = clipSpeech({ ...VOICE_SETTINGS_DEFAULTS, dictationLanguage: "tr" }, true);
    expect(speech).toMatchObject({ engine: "local" });
    expect(JSON.stringify(speech)).not.toContain('"tr"');
  });

  it("sends no path of this computer to another Host", () => {
    const settings = { ...VOICE_SETTINGS_DEFAULTS, dictationLocalModelPath: "C:/models/whisper" };
    expect(JSON.stringify(clipSpeech(settings, true))).toContain("C:/models/whisper");
    expect(clipSpeech(settings, false)).toEqual({ engine: "local" });
  });
});

describe("clipInput", () => {
  const source = { name: "Launch talk.mp4", uploadId: "u1" };
  const speech = { engine: "local" } as const;

  it("leaves out what was not chosen", () => {
    expect(clipInput(NEW_CLIP_DRAFT, source, speech)).toEqual({
      name: "Launch talk",
      source: { kind: "video", uploadId: "u1" },
      options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
      speech,
    });
  });

  it("makes no request from numbers the Host would refuse", () => {
    expect(clipInput({ ...NEW_CLIP_DRAFT, count: "11" }, source, speech)).toBeUndefined();
    expect(clipInput({ ...NEW_CLIP_DRAFT, maxSeconds: "" }, source, speech)).toBeUndefined();
    expect(clipNumber("2.5", CLIP_COUNT)).toBeUndefined();
  });
});

it("accepts 10 seconds to 2 hours, and leaves an unreadable length to the Host", () => {
  expect([9, 10, 7_200, 7_201, undefined].map(clipLengthFits)).toEqual([
    false,
    true,
    true,
    false,
    true,
  ]);
});

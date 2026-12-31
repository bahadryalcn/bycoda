import { expect, it } from "vitest";
import {
  DEFAULT_VOICE_AUTO_SPEECH,
  VOICE_UPDATE_EVENTS,
  isDefaultVoiceAutoSpeech,
  normalizeVoiceAutoSpeech,
  shouldSpeakVoiceUpdate,
} from "./voiceReplyPolicy";

it("evaluates spoken update notices across automatic defaults, custom choices, silent and always", () => {
  for (const settings of [undefined, null, {}, { replyMode: "auto" as const }]) {
    expect(shouldSpeakVoiceUpdate(settings, "started")).toBe(false);
    expect(shouldSpeakVoiceUpdate(settings, "progress")).toBe(false);
    expect(shouldSpeakVoiceUpdate(settings, "completed")).toBe(true);
    expect(shouldSpeakVoiceUpdate(settings, "attention")).toBe(true);
  }
  const inverted = { started: true, progress: true, completed: false, attention: false };
  expect(shouldSpeakVoiceUpdate({ replyMode: "auto", replyAutoSpeech: inverted }, "started")).toBe(
    true,
  );
  expect(shouldSpeakVoiceUpdate({ replyMode: "auto", replyAutoSpeech: inverted }, "progress")).toBe(
    true,
  );
  expect(
    shouldSpeakVoiceUpdate({ replyMode: "auto", replyAutoSpeech: inverted }, "completed"),
  ).toBe(false);
  expect(
    shouldSpeakVoiceUpdate({ replyMode: "auto", replyAutoSpeech: inverted }, "attention"),
  ).toBe(false);
  for (const event of VOICE_UPDATE_EVENTS) {
    expect(
      shouldSpeakVoiceUpdate(
        {
          replyMode: "silent",
          replyAutoSpeech: { started: true, progress: true, completed: true, attention: true },
        },
        event,
      ),
    ).toBe(false);
    expect(
      shouldSpeakVoiceUpdate(
        {
          replyMode: "always",
          replyAutoSpeech: { started: false, progress: false, completed: false, attention: false },
        },
        event,
      ),
    ).toBe(true);
  }
  expect(
    normalizeVoiceAutoSpeech({ started: true, completed: "no" as unknown as boolean }),
  ).toEqual({ ...DEFAULT_VOICE_AUTO_SPEECH, started: true });
  expect(isDefaultVoiceAutoSpeech(undefined)).toBe(true);
  expect(isDefaultVoiceAutoSpeech(DEFAULT_VOICE_AUTO_SPEECH)).toBe(true);
  expect(isDefaultVoiceAutoSpeech({ started: true })).toBe(false);
});

import { expect, it } from "vitest";
import {
  DEFAULT_VOICE_AUTO_SPEECH,
  VOICE_UPDATE_EVENTS,
  directVoiceCommand,
  isDefaultVoiceAutoSpeech,
  normalizeVoiceAutoSpeech,
  shouldSpeakVoiceUpdate,
  speakVoiceTurn,
} from "./voiceReplyPolicy";

it("keeps commands quiet but lets questions and blockers through in automatic mode", () => {
  for (const text of ["Testleri çalıştır.", "Projeyi aç", "Please fix login", "Dosyayı kaydet"]) {
    expect(speakVoiceTurn(text)).toBe(false);
    expect(speakVoiceTurn(text, "auto", true)).toBe(true);
    expect(speakVoiceTurn(text, "always")).toBe(true);
  }
  for (const text of ["Neden çalışmadı?", "Bana söyle", "How did it go?"]) {
    expect(speakVoiceTurn(text)).toBe(true);
    expect(speakVoiceTurn(text, "silent", true)).toBe(false);
  }
  expect(speakVoiceTurn("Sessizce düzelt", "always", true)).toBe(false);
  expect(speakVoiceTurn("Do this quietly", "always")).toBe(false);
});
it("only consumes standalone commands after normalization", () => {
  expect(directVoiceCommand("SESSİZ MODA GEÇ!")).toBe("silent");
  expect(directVoiceCommand("Tam ekrana geç.")).toBe("fullscreen");
  expect(directVoiceCommand("Sadece gerektiğinde konuş")).toBe("auto");
  for (const text of [
    "'sessiz moda geç'",
    "Tam ekrana geç ve aç",
    "Always speak?",
    "Sessiz çalış, vazgeçtim",
  ]) {
    expect(directVoiceCommand(text)).toBeUndefined();
  }
});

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

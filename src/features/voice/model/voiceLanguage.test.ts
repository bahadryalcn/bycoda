import { expect, it } from "vitest";
import { realtimeSession, voiceInstructions } from "./realtimeVoice";
import { voiceRelayInstructions } from "../../../shared/model/voice-realtime/voiceRelay";
import {
  voiceLanguageCode,
  voiceLanguageInstructions,
} from "../../../shared/model/voice-realtime/voiceLanguage";

it("normalizes the legacy Turkish language setting for provider transcription", () => {
  expect(voiceLanguageCode("turkish")).toBe("tr");
});

it("keeps automatic language flexible and omits the transcription lock", () => {
  expect(voiceLanguageInstructions()).toBe("");
  expect(voiceInstructions("en")).toContain("in the language the user speaks");
  expect(realtimeSession("openai", "model", "en").audio?.input).toMatchObject({
    transcription: { model: "gpt-4o-mini-transcribe" },
  });
  expect(JSON.stringify(realtimeSession("openai", "model", "en"))).not.toContain('"language":');
});
it("keeps automatic transcription independent of the interface locale", () => {
  const input = (ui: string) => realtimeSession("openai", "model", ui).audio?.input;
  for (const ui of ["tr-TR", "pt-BR", "de-DE", "zh-CN", "ja-JP", "it-IT"]) {
    expect(input(ui)).toEqual(input("en-US"));
  }
});

it.each(["pt_BR", " ko-KR ", "it_IT", "es-MX"])(
  "respects %s without giving the desktop or phone conflicting language instructions",
  (locale) => {
    const code = locale.trim().slice(0, 2);
    expect(voiceLanguageCode(locale)).toBe(code);
    expect(realtimeSession("openai", "m", "tr", undefined, "", locale).audio?.input).toMatchObject({
      transcription: { language: code },
    });
    for (const instructions of [voiceInstructions, voiceRelayInstructions]) {
      expect(instructions("tr", "", locale)).not.toContain("in the language the user speaks");
    }
  },
);

it("locks both speech and transcription to the owner's chosen language", () => {
  expect(voiceInstructions("en", "", "tr-TR")).toContain("Her zaman Türkçe konuş");
  expect(
    realtimeSession("openai", "model", "en", undefined, "", "tr-TR").audio?.input,
  ).toMatchObject({ transcription: { language: "tr" } });
  expect(realtimeSession("xai", "model", "en", undefined, "", "tr-TR").instructions).toContain(
    "Always answer only in Turkish",
  );
  expect(voiceLanguageCode("bad language!")).toBeUndefined();
});

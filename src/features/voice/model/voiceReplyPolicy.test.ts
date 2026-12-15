import { expect, it } from "vitest";
import { directVoiceCommand, speakVoiceTurn } from "./voiceReplyPolicy";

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

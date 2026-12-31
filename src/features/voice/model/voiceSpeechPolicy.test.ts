import { describe, expect, it } from "vitest";
import { shouldWaitForVoice, voicePauseKind } from "./voiceSpeechPolicy";

describe("voice speech policy", () => {
  it.each([
    "Dur!",
    "Lütfen dur.",
    "Dur, işi durdur.",
    // Recognizers often leave Turkish marks out.
    "Dur, isi durdur.",
    "Tamam, hepsini durdur",
    "Yaptığın işi durdur lütfen",
    "Stop",
    "Stop please",
    "No, stop it now",
    "Stop the work",
  ])("interrupts the current desktop turn for %s", (text) => {
    expect(voicePauseKind(text)).toBe("stop");
    expect(shouldWaitForVoice(text)).toBe(true);
  });
  it.each([
    "Wait",
    "Bekle.",
    "Lütfen bekle",
    "Hold on",
    "Bir saniye",
    "Bir dakika dur",
    "Dur bir saniye",
    "Dur bakayım",
  ])("only quiets the voice for %s", (text) => expect(voicePauseKind(text)).toBe("quiet"));
  it.each([
    "Sadece dinle.",
    "Stop talking.",
    "Durum",
    "Dur düğmesini bul.",
    "tamam",
    "Müziği durdur",
    "Dur, işi yarın yap",
    "Stop the music",
    "Stop the dev server",
    "bunu",
  ])("does not cancel desktop work for %s", (text) => {
    expect(voicePauseKind(text)).not.toBe("stop");
  });
  it("distinguishes wait from compound speech", () => {
    expect(shouldWaitForVoice("bir saniye düşünüyorum")).toBe(true);
    expect(shouldWaitForVoice("bir saniye, ekipleri aç")).toBe(false);
  });
  it.each([
    "Tamam, konuşma.",
    "Konuşmayı kes!",
    "Sadece dinle.",
    "Please stop talking.",
    "bir dakika dur",
    "biraz bekle",
    "dur bir saniye",
    "dur bakayım",
    "Hold on a sec.",
    "hold on a second",
  ])("waits on %s", (text) => expect(shouldWaitForVoice(text)).toBe(true));
  it.each([
    "dur bakayım ekipleri aç",
    "biraz bekle ve testleri çalıştır",
    "Konuşma geçmişini göster",
    "Tamam, konuşma ve testleri çalıştır",
  ])("does not wait on compound speech %s", (text) => expect(shouldWaitForVoice(text)).toBe(false));
});

import { expect, it } from "vitest";
import { isEchoOfSpeech } from "./localVoiceEcho";

const spoken = ["Bugün hava çok güzel, dışarı çıkmak için harika bir gün."];

it("recognizes the assistant's own words coming back through the microphone", () => {
  expect(isEchoOfSpeech("bugün hava çok güzel dışarı çıkmak için", spoken)).toBe(true);
  expect(isEchoOfSpeech("bugün hava çok güzel dışarı çıkmak için harika bir gün", spoken)).toBe(
    true,
  );
  expect(isEchoOfSpeech("Bugün hava çok GÜZEL, dışarı çıkmak için", spoken)).toBe(true);
});

it("keeps short replies and real interruptions", () => {
  expect(isEchoOfSpeech("dur", spoken)).toBe(false);
  expect(isEchoOfSpeech("hava çok güzel", spoken)).toBe(false);
  expect(isEchoOfSpeech("bugün hava çok güzel ama önce bunu durdur", spoken)).toBe(false);
  expect(isEchoOfSpeech("tamam şimdi testleri çalıştır", spoken)).toBe(false);
  expect(isEchoOfSpeech("dur bugün hava çok güzel", spoken)).toBe(false);
  expect(isEchoOfSpeech("bugün hava çok güzel değil", spoken)).toBe(false);
  expect(isEchoOfSpeech("don't run both checks now", ["Run both checks now"])).toBe(false);
});

it("works for any language and with nothing spoken", () => {
  expect(
    isEchoOfSpeech("the build finished without any errors today", [
      "The build finished without any errors today. Shall I commit it?",
    ]),
  ).toBe(true);
  expect(
    isEchoOfSpeech("今日 は とても いい 天気 です", ["今日 は とても いい 天気 です ね"]),
  ).toBe(true);
  expect(isEchoOfSpeech("bugün hava çok güzel dışarı", [])).toBe(false);
});

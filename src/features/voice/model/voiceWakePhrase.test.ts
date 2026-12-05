// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";
import {
  defaultWakePhrases,
  isSleepRequest,
  matchesSleepPhrase,
  matchesWakePhrase,
  normalizeWakeText,
  resolveWakePhrases,
} from "./voiceWakePhrase";

afterEach(() => localStorage.clear());

it.each([
  ["tr", "Hey Emir", "Görüşürüz"],
  ["en", "Hey Emir", "Goodbye"],
  ["de", "Hey Emir", "Tschüss"],
  ["fr", "Salut Emir", "Au revoir"],
  ["es", "Hola Emir", "Hasta luego"],
  ["pt", "Olá Emir", "Até logo"],
  ["ja", "ねえ Emir", "またね"],
  ["zh", "嘿 Emir", "再见"],
])("defaults for %s name the assistant", (language, wake, sleep) => {
  expect(defaultWakePhrases(language, "en", "Emir")).toEqual({ wake, sleep });
});

it("falls back to the interface language, then English, and to bycoda without a name", () => {
  expect(defaultWakePhrases("auto", "tr-TR", "")).toEqual({
    wake: "Hey bycoda",
    sleep: "Görüşürüz",
  });
  expect(defaultWakePhrases("ko", "ko", "Emir").sleep).toBe("Goodbye");
  expect(defaultWakePhrases(undefined, "zh-CN", "Emir").wake).toBe("嘿 Emir");
});

it("stores only owner-typed phrases so a language change moves the defaults", () => {
  saveVoiceSettings({ ...loadVoiceSettings(), wakeEnabled: true, sleepPhrase: "Hoşça kal" });
  const settings = loadVoiceSettings();
  expect(settings.wakePhrase).toBeUndefined();
  expect(resolveWakePhrases(settings, "en", "en", "Emir")).toEqual({
    wake: "Hey Emir",
    sleep: "Hoşça kal",
  });
  expect(resolveWakePhrases(settings, "tr", "en", "Emir").wake).toBe("Hey Emir");
  expect(resolveWakePhrases(settings, "de", "en", "Emir").wake).toBe("Hey Emir");
  expect(resolveWakePhrases({ wakePhrase: "Selam {name}" }, "fr", "en", "Emir").wake).toBe(
    "Selam Emir",
  );
});

it("parses settings compatibly and drops invalid phrase lengths", () => {
  localStorage.setItem("bycoda.voice", JSON.stringify({ enabled: true }));
  expect(loadVoiceSettings().wakeEnabled).toBeUndefined();
  localStorage.setItem(
    "bycoda.voice",
    JSON.stringify({ wakeEnabled: true, wakePhrase: "a", sleepPhrase: "x".repeat(41) }),
  );
  expect(loadVoiceSettings()).toMatchObject({ wakeEnabled: true });
  expect(loadVoiceSettings().wakePhrase).toBeUndefined();
  expect(loadVoiceSettings().sleepPhrase).toBeUndefined();
});

it("normalizes Turkish dotted and dotless i, accents and punctuation", () => {
  expect(normalizeWakeText("  İSTANBUL, ışık!  ")).toBe("istanbul isik");
  expect(normalizeWakeText("Görüşürüz.")).toBe("gorusuruz");
});

it("accepts the whole wake phrase with punctuation, case and one-edit slips", () => {
  expect(matchesWakePhrase("Hey, Bycoda!", "Hey bycoda")).toBe(true);
  expect(matchesWakePhrase("hey bycodo", "Hey bycoda")).toBe(true);
  expect(matchesWakePhrase("HEY EMİR.", "Hey Emir")).toBe(true);
  expect(matchesWakePhrase("ねえbycoda", "ねえ bycoda")).toBe(true);
});

it("rejects another name, a short-word slip, extra words and a phrase inside a sentence", () => {
  expect(matchesWakePhrase("hey alexa", "Hey bycoda")).toBe(false);
  expect(matchesWakePhrase("hay bycoda", "Hey bycoda")).toBe(false);
  expect(matchesWakePhrase("hey bycoda open the project", "Hey bycoda")).toBe(false);
  expect(matchesWakePhrase("I said hey bycoda", "Hey bycoda")).toBe(false);
  expect(matchesWakePhrase("bycoda", "Hey bycoda")).toBe(false);
  expect(matchesWakePhrase("hey bycxdq", "Hey bycoda")).toBe(false);
});

it("matches the sleep phrase as a whole utterance, optionally with the assistant name", () => {
  expect(matchesSleepPhrase("Görüşürüz.", "Görüşürüz", "Emir")).toBe(true);
  expect(matchesSleepPhrase("görüşürüz Emir", "Görüşürüz", "Emir")).toBe(true);
  expect(matchesSleepPhrase("Goodbye, bycoda", "Goodbye", "")).toBe(true);
  expect(matchesSleepPhrase("görüşürüz ama önce şunu yap", "Görüşürüz", "Emir")).toBe(false);
  expect(matchesSleepPhrase("görüşürüz Ali", "Görüşürüz", "Emir")).toBe(false);
});

it("requests sleep only while the owner enabled the phrases", () => {
  const profile = { name: "Emir", language: "tr-TR" };
  expect(isSleepRequest("görüşürüz", { wakeEnabled: true }, profile, "en")).toBe(true);
  expect(isSleepRequest("görüşürüz", {}, profile, "en")).toBe(false);
  expect(isSleepRequest("goodbye", { wakeEnabled: true }, profile, "en")).toBe(false);
  expect(
    isSleepRequest("hoşça kal", { wakeEnabled: true, sleepPhrase: "Hoşça kal" }, profile, "en"),
  ).toBe(true);
});

import { describe, expect, it } from "vitest";
import { isSameSpokenName, matchSpokenName } from "./voicePhoneticMatch";

const candidates = [
  "Bycoda",
  "ByPilot",
  "Google Chrome",
  "Spotify",
  "Visual Studio Code",
  "Firisbe",
  "Hesap Makinesi",
  "Slack",
].map((name) => ({ name }));

const best = (heard: string, language?: string) =>
  matchSpokenName(heard, candidates, language)?.candidate.name;

describe("matching a heard name to a live list", () => {
  it.each([
    ["Baykudağ", "Bycoda"],
    ["baykoda", "Bycoda"],
    ["Baykoda'yı", "Bycoda"],
    ["bay paylot", "ByPilot"],
    ["krom", "Google Chrome"],
    ["spotifay", "Spotify"],
    ["vizüel stüdyo kod", "Visual Studio Code"],
    ["firizbe", "Firisbe"],
    ["HESAP MAKİNESİ", "Hesap Makinesi"],
    ["slek", "Slack"],
  ])("hears the Turkish %s as %s", (heard, name) => {
    expect(best(heard, "tr-TR")).toBe(name);
  });

  it.each([
    ["by coda", "Bycoda"],
    ["bike oda", "Bycoda"],
    ["by pilot", "ByPilot"],
    ["chrome", "Google Chrome"],
    ["visual studio code", "Visual Studio Code"],
    ["spotify", "Spotify"],
  ])("hears the English %s as %s", (heard, name) => {
    expect(best(heard, "en")).toBe(name);
  });

  it.each([
    "bakalım",
    "bu kadar",
    "boyacı",
    "beyazda",
    "kapıda",
    "bay kapı",
    "tamam",
    "lütfen",
    "şimdi",
    "buy a soda",
    "big data",
    "back door",
    "be kind",
    "pilot",
    "please",
    "okay",
  ])("finds nothing for ordinary speech: %s", (heard) => {
    expect(matchSpokenName(heard, candidates, "tr")).toBeUndefined();
    expect(matchSpokenName(heard, candidates, "en")).toBeUndefined();
  });

  it("scores an exact name above a near one and reports a tie as ambiguous", () => {
    const exact = matchSpokenName("Bycoda", candidates, "en")!;
    expect(exact).toMatchObject({ score: 1, ambiguous: false });
    expect(matchSpokenName("Baykudağ", candidates, "tr")!.score).toBeLessThan(1);
    const windows = [
      { name: "main.ts - Visual Studio Code", id: 1 },
      { name: "app.ts - Visual Studio Code", id: 2 },
    ];
    expect(matchSpokenName("visual studio code", windows, "en")!.ambiguous).toBe(true);
    // An exact app name is not made ambiguous by a title that merely contains it.
    const chrome = [{ name: "Chrome" }, { name: "Google Chrome" }];
    expect(matchSpokenName("chrome", chrome, "en")).toMatchObject({
      candidate: { name: "Chrome" },
      ambiguous: false,
    });
  });

  it("returns the caller's own candidate and nothing for an empty name or list", () => {
    const project = { name: "Firisbe", id: "p1" };
    expect(matchSpokenName("firisbe", [project])!.candidate).toBe(project);
    expect(matchSpokenName("  ", candidates)).toBeUndefined();
    expect(matchSpokenName("Firisbe", [])).toBeUndefined();
  });

  it("needs short names exactly", () => {
    expect(matchSpokenName("oda", [{ name: "Ada" }], "tr")).toBeUndefined();
    expect(matchSpokenName("ada", [{ name: "Ada" }], "tr")!.score).toBe(1);
  });
});

describe("the same spoken name, strictly enough to act without asking", () => {
  it.each([
    ["Baykudağ", "Bycoda"],
    ["bay koda", "Bycoda"],
    ["by coda", "bycoda"],
    ["Baykota", "Bycoda"],
  ])("accepts %s for %s", (heard, name) => {
    expect(isSameSpokenName(heard, name)).toBe(true);
  });

  it.each([
    ["amir", "Emir"],
    ["bak oda", "Bycoda"],
    ["Baykal", "Bycoda"],
    ["Beykoz", "Bycoda"],
    ["baykuş", "Bycoda"],
    ["bay hoca", "Bycoda"],
    ["buddy", "Bycoda"],
    ["buy a soda", "Bycoda"],
    ["ömer", "Emir"],
    ["oda", "Ada"],
    ["", "Bycoda"],
  ])("rejects %s for %s", (heard, name) => {
    expect(isSameSpokenName(heard, name)).toBe(false);
  });
});

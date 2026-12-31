import { afterEach, describe, expect, it } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { keybindingActionLabel } from "./keybindingLabel";

// Fake translator: stands in for a locale catalog so the test does not depend on bundled strings.
const zhCN: Record<string, string> = {
  "App: Quick Composer": "应用：快速输入",
  "App: Search": "应用：搜索",
  App: "应用程序",
};
const translateZhCN = (message: string) => zhCN[message] ?? message;

describe("keybindingActionLabel", () => {
  afterEach(async () => {
    await setLanguagePreference("en");
  });

  it("strips the category with an ASCII colon", () => {
    expect(keybindingActionLabel("Voice: Dictate", () => "Voice: Dictate")).toBe("Dictate");
  });

  it("strips the category with a full-width colon (zh-CN)", () => {
    expect(keybindingActionLabel("App: Quick Composer", translateZhCN)).toBe("快速输入");
    expect(keybindingActionLabel("App: Search", translateZhCN)).toBe("搜索");
  });

  it("keeps the full label when a translation has no category separator", () => {
    expect(keybindingActionLabel("App: Search", () => "Suche")).toBe("Suche");
  });

  it("maps internal Settings command ids to page names by default", async () => {
    await setLanguagePreference("en");
    expect(keybindingActionLabel("Settings: Providers")).toBe("Accounts and defaults");
    expect(keybindingActionLabel("Settings: Workspace")).toBe("Files and navigation");
    expect(keybindingActionLabel("Settings: Connections")).toBe("Devices & sharing");
  });

  it("translates mapped Settings command ids in non-English locales", async () => {
    await setLanguagePreference("tr");
    expect(keybindingActionLabel("Settings: Providers")).toBe("Hesaplar ve varsayılanlar");
  });
});

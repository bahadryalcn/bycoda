// @vitest-environment happy-dom
import { act, createElement, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatDate,
  formatNumber,
  getLanguagePreference,
  getLocale,
  LANGUAGES,
  LANGUAGE_STORAGE_KEY,
  languageReady,
  resolveLocale,
  setLanguagePreference,
  t,
  useLocale,
  useT,
  sourceMessages,
  getDomainLanguagePreference,
  setDomainLanguagePreference,
  DOMAIN_LANGUAGE_STORAGE_KEYS,
} from "./index";
import { t as gitText, useLocale as useGitLocale, useT as useGitT } from "./git";
import englishSource from "./locales/en.json";
import englishOverrides from "./en-overrides.json";
import turkishOverrides from "./tr-overrides.json";
import { t as technicalText } from "./technical";
import {
  searchSettings,
  settingsSectionLabel,
  validateKeybindingShortcut,
} from "../../features/settings/model/settings";
import { LanguageSettings } from "../../features/settings/ui/LanguageSettings";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(async () => {
  await setLanguagePreference("en");
  await setDomainLanguagePreference("git", "en");
  await setDomainLanguagePreference("technical", "en");
  localStorage.clear();
});
describe("application language", () => {
  it("keeps only nonidentity English translations in the startup catalog", async () => {
    expect(englishOverrides).toEqual(
      Object.fromEntries(Object.entries(englishSource).filter(([key, value]) => key !== value)),
    );
    await setLanguagePreference("en");
    expect(t("Archive settings")).toBe("Archive");
    expect(sourceMessages("Archive")).toContain("Archive settings");
    expect(sourceMessages("Cancel")).toContain("Cancel");
    await setLanguagePreference("tr");
    expect(sourceMessages("İptal")).toContain("Cancel");
  });

  it("applies only Turkish editorial corrections whose source key still exists", () => {
    const orphanKeys = Object.keys(turkishOverrides).filter((key) => !(key in englishSource));
    expect(orphanKeys).toEqual([]);
  });

  it.each(LANGUAGES.filter(({ value }) => value !== "en"))(
    "translates the Inbox prompt, device empty state and session fallback in $value",
    async ({ value }) => {
      await setLanguagePreference(value);
      // #276, #567 and #616 ship these messages without falling back to English.
      expect(t("Explore this item with your agent.")).not.toBe(
        "Explore this item with your agent.",
      );
      expect(t("No devices found")).not.toBe("No devices found");
      expect(t("This session could not be loaded.")).not.toBe("This session could not be loaded.");
    },
  );

  it("invalidates memoized labels when app and Git languages change independently", async () => {
    await setLanguagePreference("en");
    const container = document.createElement("div");
    const root = createRoot(container);
    function Labels() {
      const translate = useT();
      const gitTranslate = useGitT();
      // Mirrors the compiler's cached expression depending on the bound translator.
      const label = useMemo(() => translate("Cancel"), [translate]);
      const gitLabel = useMemo(() => gitTranslate("Cancel"), [gitTranslate]);
      return createElement("div", null, `${label}|${gitLabel}`);
    }
    try {
      await act(async () => root.render(createElement(Labels)));
      expect(container.textContent).toBe("Cancel|Cancel");
      await act(async () => setLanguagePreference("tr"));
      expect(container.textContent).toBe("İptal|Cancel");
      await act(async () => setDomainLanguagePreference("git", "app"));
      expect(container.textContent).toBe("İptal|İptal");
      await act(async () => setLanguagePreference("en"));
      expect(container.textContent).toBe("Cancel|Cancel");
    } finally {
      await act(async () => root.unmount());
    }
  });
  it("names task conversation links and local host activity in Turkish", async () => {
    await setLanguagePreference("tr");
    expect(t("Open worker session")).toBe("Çalışan oturumunu aç");
    expect(t("Open review session")).toBe("İnceleme oturumunu aç");
    expect(
      t(
        "This conversation is running in the background on this computer. New messages appear automatically.",
      ),
    ).toBe(
      "Bu konuşma bu bilgisayarda arka planda devam ediyor. Yeni mesajlar otomatik olarak görünür.",
    );
  });
  it("defaults Git and technical controls to English independently of the application", async () => {
    await languageReady;
    await setLanguagePreference("tr");
    expect(getDomainLanguagePreference("git")).toBe("en");
    expect(getDomainLanguagePreference("technical")).toBe("en");
    expect(t("Cancel")).toBe("İptal");
    expect(gitText("Cancel")).toBe("Cancel");
    expect(technicalText("Cancel")).toBe("Cancel");
    await setDomainLanguagePreference("git", "app");
    await setDomainLanguagePreference("technical", "ja");
    expect(gitText("Cancel")).toBe("İptal");
    expect(getLocale("technical")).toBe("ja");
    await setLanguagePreference("de");
    expect(gitText("Cancel")).toBe(t("Cancel"));
    expect(getLocale("technical")).toBe("ja");
    expect(document.documentElement.lang).toBe("de");
    expect(localStorage.getItem(DOMAIN_LANGUAGE_STORAGE_KEYS.git)).toBe("app");
    expect(localStorage.getItem(DOMAIN_LANGUAGE_STORAGE_KEYS.technical)).toBe("ja");
  });
  it("synchronizes domain choices across windows and defaults cleared preferences to English", async () => {
    localStorage.setItem(DOMAIN_LANGUAGE_STORAGE_KEYS.git, "tr");
    window.dispatchEvent(new StorageEvent("storage", { key: DOMAIN_LANGUAGE_STORAGE_KEYS.git }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gitText("Cancel")).toBe("İptal");
    localStorage.removeItem(DOMAIN_LANGUAGE_STORAGE_KEYS.git);
    window.dispatchEvent(new StorageEvent("storage", { key: DOMAIN_LANGUAGE_STORAGE_KEYS.git }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gitText("Cancel")).toBe("Cancel");
  });
  it("resolves regional and unsupported system languages", () => {
    expect(resolveLocale(["tr-TR", "en-US"])).toBe("tr");
    expect(resolveLocale(["pt-BR"])).toBe("pt");
    expect(resolveLocale(["zh-Hans-CN"])).toBe("zh-CN");
    expect(resolveLocale(["ko-KR", "ja-JP"])).toBe("ja");
    expect(resolveLocale(["xx"])).toBe("en");
  });
  it("loads every bundled catalog and persists the selected language", async () => {
    await languageReady;
    for (const language of LANGUAGES) {
      await setLanguagePreference(language.value);
      expect(getLocale()).toBe(language.value);
      expect(document.documentElement.lang).toBe(language.value);
      expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe(language.value);
      expect(t("General").length).toBeGreaterThan(0);
    }
    await setLanguagePreference("tr");
    expect(t("Settings")).toBe("Ayarlar");
    expect(settingsSectionLabel("general")).toBe("Genel");
    await setLanguagePreference("de");
    expect(searchSettings("Sperrpasswort festlegen").map((result) => result.settingId)).toContain(
      "group-lock-password",
    );
    expect(() => validateKeybindingShortcut("Tab: Activate 1–8", "Control+KeyM")).toThrow(
      "benötigt eine Zifferntaste",
    );
    await setLanguagePreference("tr");
    expect(searchSettings("dil").map((result) => result.settingId)).toEqual(
      expect.arrayContaining(["interface-language", "git-language", "technical-language"]),
    );
  });
  it("names the provider in reconnect and retry notices in every language", async () => {
    for (const language of LANGUAGES) {
      await setLanguagePreference(language.value);
      for (const message of ["Reconnecting to {p0}", "{p0} is retrying"]) {
        const label = t(message, { p0: "Codex" });
        expect(label, language.value).toContain("Codex");
        expect(label, language.value).not.toMatch(/\{(?:provider|p0)\}/);
      }
    }
    await setLanguagePreference("en");
    expect(t("Reconnecting to {p0}", { p0: "Codex" })).toBe("Reconnecting to Codex");
    await setLanguagePreference("tr");
    expect(t("Reconnecting to {p0}", { p0: "Codex" })).toBe("Codex bağlantısı yeniden kuruluyor");
  });
  it("preserves values, braces and unknown provider text", async () => {
    await setLanguagePreference("tr");
    const value = "C:\\work\\{p1} <script> literal";
    expect(t("Ask · {p0}", { p0: value })).toContain(value);
    expect(t("An unknown provider message")).toBe("An unknown provider message");
    expect(t("Ask · {p0}")).toContain("{p0}");
    expect(formatNumber(1234.5)).toBe(new Intl.NumberFormat("tr").format(1234.5));
    expect(formatDate(new Date(2026, 9, 8), { month: "long" })).toBe("Ekim");
  });
  it("updates another window's language preference", async () => {
    await setLanguagePreference("en");
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "tr");
    window.dispatchEvent(
      new StorageEvent("storage", { key: LANGUAGE_STORAGE_KEY, newValue: "tr" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getLanguagePreference()).toBe("tr");
    expect(getLocale()).toBe("tr");
  });
  it("changes labels without remounting an edited input", async () => {
    await setLanguagePreference("en");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    let mounted = 0;
    function Draft() {
      useLocale();
      useGitLocale();
      const [draft] = useState(() => {
        mounted++;
        return "My unsent draft";
      });
      return createElement(
        "div",
        null,
        createElement("input", { defaultValue: draft }),
        createElement("button", null, t("Cancel")),
        createElement("span", { "data-testid": "git-label" }, gitText("Cancel")),
        createElement(LanguageSettings),
      );
    }
    try {
      await act(async () => root.render(createElement(Draft)));
      const input = container.querySelector("input")!;
      input.value = "Türkçe taslak {p0}";
      await act(async () => {
        await setLanguagePreference("tr");
      });
      expect(container.querySelector("input")).toBe(input);
      expect(input.value).toBe("Türkçe taslak {p0}");
      expect(container.textContent).toContain("İptal");
      expect(container.querySelector('[data-setting-id="interface-language"]')).not.toBeNull();
      expect(mounted).toBe(1);
      expect(container.querySelector('[data-testid="git-label"]')?.textContent).toBe("Cancel");
      await act(async () => {
        await setDomainLanguagePreference("git", "tr");
      });
      expect(container.querySelector('[data-testid="git-label"]')?.textContent).toBe("İptal");
      expect(container.querySelector("input")).toBe(input);
      expect(input.value).toBe("Türkçe taslak {p0}");
      expect(mounted).toBe(1);
      expect(container.querySelector('[data-setting-id="git-language"]')).not.toBeNull();
      expect(container.querySelector('[data-setting-id="technical-language"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

it("shows the new CI parity copy in Turkish", async () => {
  await setLanguagePreference("tr");
  expect(t("Pipeline commit {p0}, source commit {p1}", { p0: "abc", p1: "def" })).toBe(
    "Pipeline commit abc, kaynak commit def",
  );
  expect(t("Failure allowed")).toBe("Hata kabul edilebilir");
  expect(t("Open {p0} check", { p0: "build" })).toBe("build kontrolünü aç");
  expect(t("Account changed; reload checks before repairing.")).toBe(
    "Hesap değişti; düzeltmeden önce kontrolleri yeniden yükleyin.",
  );
});

it("keeps the duplicate sign-in warning as one sentence with the account name as a placeholder", async () => {
  // Regression for #1019: the label must not be spliced between two fragments,
  // so translators can move it.
  const key = "Same sign-in as {p0}. Remove this account if you do not need it separately.";
  await setLanguagePreference("tr");
  expect(t(key, { p0: "Max A" })).toBe(
    "Max A ile aynı oturum açma. Ayrı olarak ihtiyacınız yoksa bu hesabı kaldırın.",
  );
  await setLanguagePreference("en");
  expect(t(key, { p0: "Max A" })).toBe(
    "Same sign-in as Max A. Remove this account if you do not need it separately.",
  );
});

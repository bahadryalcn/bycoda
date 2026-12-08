import { expect, test } from "@playwright/test";
test.setTimeout(180_000);

test("switches all supported languages and preserves an unsent draft", async ({ page }) => {
  await page.goto("/tests/browser/settings/localization.html");
  const draft = page.getByTestId("draft");
  await draft.fill("Türkçe taslak: ğüşiöç — 日本語 {p0}");
  const languages = [
    ["tr", "Türkçe", "Ayarlar"],
    ["de", "Deutsch", "Einstellungen"],
    ["fr", "Français", "Paramètres"],
    ["es", "Español", "Configuración"],
    ["es-419", "Español (Latinoamérica)", "Configuración"],
    ["pt", "Português", "Configurações"],
    ["pt-BR", "Português (Brasil)", "Configurações"],
    ["zh-CN", "简体中文", "设置"],
    ["zh-Hant", "繁體中文", "設定"],
    ["ja", "日本語", "設定"],
    ["nl", "Nederlands", "Instellingen"],
    ["ko", "한국어", "설정"],
    ["ru", "Русский", "Настройки"],
    ["uk", "Українська", "Налаштування"],
    ["vi", "Tiếng Việt", "Cài đặt"],
    ["ar", "العربية", "الإعدادات"],
    ["id", "Bahasa Indonesia", "Pengaturan"],
    ["it", "Italiano", "Impostazioni"],
    ["hi", "हिन्दी", "सेटिंग्स"],
    ["pl", "Polski", "Ustawienia"],
    ["en", "English", "Settings"],
  ];
  for (const [locale, nativeName, heading] of languages) {
    await page
      .locator('[data-setting-id="interface-language"] button[aria-haspopup="listbox"]')
      .click();
    await page.getByRole("option", { name: nativeName, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", locale, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(draft).toHaveValue("Türkçe taslak: ğüşiöç — 日本語 {p0}");
    await expect(page.getByTestId("git-control")).toHaveText("Cancel");
    await expect(page.getByTestId("technical-control")).toHaveText("Cancel");
  }
});

for (const [locale, name, heading, direction] of [
  ["ar", "العربية", "الإعدادات", "rtl"],
  ["it", "Italiano", "Impostazioni", "ltr"],
  ["hi", "हिन्दी", "सेटिंग्स", "ltr"],
]) {
  test(`keeps ${name} settings readable in a narrow window`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 460, height: 800 });
    await page.goto("/tests/browser/settings/localization.html");
    await page
      .locator('[data-setting-id="interface-language"] button[aria-haspopup="listbox"]')
      .click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("dir", direction);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: testInfo.outputPath(`localization-${locale}-narrow.png`) });
  });
}

test("chooses Git and technical languages independently and persists them", async ({ page }) => {
  await page.goto("/tests/browser/settings/localization.html");
  const select = async (id: string, name: string) => {
    await page.locator(`[data-setting-id="${id}"] button[aria-haspopup="listbox"]`).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await select("interface-language", "Türkçe");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ayarlar");
  await select("git-language", "Uygulama dilini takip et");
  await expect(page.getByTestId("git-control")).toHaveText("İptal");
  await select("technical-language", "English");
  await expect(page.getByTestId("technical-control")).toHaveText("Cancel");
  await page.reload();
  await expect(page.getByTestId("git-control")).toHaveText("İptal");
  await expect(page.getByTestId("technical-control")).toHaveText("Cancel");
  await select("git-language", "English");
  await expect(page.getByTestId("git-control")).toHaveText("Cancel");
  await expect(page.locator("html")).toHaveAttribute("lang", "tr");
});

test("persists Turkish and fits a narrow Japanese settings page", async ({ page }, testInfo) => {
  await page.goto("/tests/browser/settings/localization.html");
  await page
    .locator('[data-setting-id="interface-language"] button[aria-haspopup="listbox"]')
    .click();
  await page.getByRole("option", { name: "Türkçe", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "tr", { timeout: 30_000 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ayarlar");
  await page.getByRole("button", { name: "Ayarları ara", exact: true }).click();
  await page.getByRole("combobox", { name: "Ayarları ara", exact: true }).fill("dil");
  await expect(page.getByRole("option", { name: /Uygulama dili/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.screenshot({ path: testInfo.outputPath("localization-turkish.png") });
  await page.setViewportSize({ width: 460, height: 800 });
  await page
    .locator('[data-setting-id="interface-language"] button[aria-haspopup="listbox"]')
    .click();
  await page.getByRole("option", { name: "日本語", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja", { timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("localization-japanese-narrow.png") });
});

import { mkdirSync } from "node:fs";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";
import { spotlightId, storyId } from "./snapchat-data";

type FixtureCall = { command: string; args: { params?: { action?: string; input?: unknown } } };

/** The alert owns one plain sentence; the raw provider text sits behind its Details link. */
async function expectErrorDetails(page: Page, detail: string | RegExp) {
  await page
    .getByRole("alert")
    .getByRole("button", { name: /^(Ayrıntılar|Details)/ })
    .first()
    .click();
  await expect(page.getByLabel(/^(Hata ayrıntıları|Error details)$/)).toContainText(detail);
  await page.keyboard.press("Escape");
}

/** Inputs of every `social.request` the fixture received for one action, in order. */
function requests(page: Page, action: string) {
  return page.evaluate(
    (name) =>
      (window as unknown as { socialFixtureCalls: FixtureCall[] }).socialFixtureCalls
        .filter((call) => call.args.params?.action === name)
        .map((call) => call.args.params?.input ?? {}),
    action,
  );
}

async function openSocial(page: Page, query = "") {
  await page.goto(`/tests/browser/social/social.html${query ? `?${query}` : ""}`);
  await expect(page.getByRole("tab", { name: "Genel bakış", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

const sections = (page: Page) => page.getByRole("tablist", { name: "Sosyal Medya bölümleri" });

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`Reddit campaign keeps target and title ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?reddit-delete&reddit-campaign");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Yeni gönderi" });
    await platformEditorAccount(page, /Fixture Reddit/);
    await editor.getByRole("textbox", { name: "Gönderi", exact: true }).fill("Campaign body");
    await editor
      .getByRole("textbox", { name: "Topluluk veya profil", exact: true })
      .fill("u/bycoda");
    const save = editor.getByRole("button", { name: "Taslağı kaydet" });
    const publish = editor.getByRole("button", { name: "Yayımla", exact: true });
    await expect(save).toBeEnabled();
    await expect(publish).toBeDisabled();
    await editor.getByRole("textbox", { name: "Başlık", exact: true }).fill("Release notes");
    const preview = editor.getByRole("article").filter({ hasText: "Release notes" });
    await expect(preview.getByText("u/bycoda", { exact: true })).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(publish).toBeEnabled();
    await editor.getByRole("textbox", { name: "Başlık", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/social-platform-acceptance/reddit-campaign-${theme}-${width}.png`,
      animations: "disabled",
    });
    await save.click();
    await expect(editor).toBeHidden();
    expect(await requests(page, "campaigns.create")).toEqual([
      expect.objectContaining({
        variants: [
          expect.objectContaining({
            accountId: "fixture-reddit",
            reddit: { subreddits: ["u_bycoda"], title: "Release notes", kind: "self" },
          }),
        ],
      }),
    ]);
    await page.getByRole("radio", { name: "Liste", exact: true }).check();
    await page.getByRole("button", { name: /^Reddit Campaign body/ }).click();
    await page.getByRole("button", { name: "Gönderiyi düzenle", exact: true }).first().click();
    const reopened = page.getByRole("dialog");
    await reopened.getByRole("tab", { name: /Fixture Reddit/ }).click();
    await expect(reopened.getByRole("textbox", { name: "Başlık", exact: true })).toHaveValue(
      "Release notes",
    );
    await expect(
      reopened.getByRole("textbox", { name: "Topluluk veya profil", exact: true }),
    ).toHaveValue("u/bycoda");
  });
}

async function platformEditorAccount(page: Page, name: RegExp) {
  const editor = page.getByRole("dialog", { name: /^(Yeni gönderi|New post)$/ });
  await editor.locator('[data-editor-field="accounts"]').click();
  const picker = page.getByRole("dialog", { name: /^(Hesaplar|Accounts)$/ });
  await picker.getByRole("checkbox", { name }).check();
  await page.keyboard.press("Escape");
  await editor.getByRole("tab", { name }).click();
}

async function platformTask(scope: import("@playwright/test").Locator, name: string | RegExp) {
  const tools = scope.getByRole("tab", { name: /^(Tools|Araçlar)$/ });
  if (await tools.isVisible()) await tools.click();
  const index = scope.locator(".social-tool-index");
  const back = index.locator(".social-tool-head").getByRole("button", { name: /^(Back|Geri)$/ });
  if (await back.isVisible()) await back.click();
  await index.locator(".social-tool-list").getByRole("button", { name, exact: true }).click();
}

/** Opens one answer of the account detail, such as "Connection". */
async function detailRow(scope: Locator, label: RegExp) {
  await scope.locator(".social-detail-rows summary").filter({ hasText: label }).click();
}

/** Connect account, one platform, then the way to a new account there. */
async function openSignup(page: Page, platform: string, accountType?: string) {
  await page.getByRole("button", { name: "Hesap bağla", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: platform, exact: true }).click();
  if (accountType) {
    await page.getByRole("button", { name: /^Hesap türü:/ }).click();
    await page.getByRole("option", { name: accountType, exact: true }).click();
  }
  await page.getByRole("button", { name: /^(Create one|Hesap oluştur)$/ }).click();
}

test("social YouTube management confirms video edits and shows provider failures", async ({
  page,
}) => {
  await page.goto("/tests/browser/social/social.html?youtube-management");
  await sections(page)
    .getByRole("tab", { name: /^Hesaplar/ })
    .click();
  await page.getByRole("button", { name: /YouTube fixture/ }).click();
  await platformTask(page.getByRole("dialog"), "Videolar");
  await page.getByRole("button", { name: /^Summer release/ }).click();
  await page.getByRole("textbox", { name: "Başlık", exact: true }).fill("Renamed in fixture");
  await page.getByRole("button", { name: "Videoyu düzenle", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Videoyu düzenle" });
  await expect(edit.getByText("Renamed in fixture")).toBeVisible();
  expect(await requests(page, "youtube.video.update")).toEqual([]);
  await edit.getByRole("button", { name: "Videoyu düzenle" }).click();
  await expect
    .poll(() => requests(page, "youtube.video.update"))
    .toEqual([
      {
        accountId: "youtube-api",
        videoId: "shortDemo01",
        patch: { title: "Renamed in fixture" },
      },
    ]);
  await expect(edit).toBeHidden();
  await page.getByRole("button", { name: /^Eylemler:/ }).click();
  await page.getByRole("option", { name: "Videoyu sil", exact: true }).click();
  await page.getByRole("button", { name: "Videoyu sil", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Videoyu sil" })
    .getByRole("button", { name: "Videoyu sil" })
    .click();
  await expectErrorDetails(page, "Fixture YouTube deletion denied.");
  expect(await requests(page, "youtube.video.delete")).toEqual([
    {
      accountId: "youtube-api",
      videoId: "shortDemo01",
      confirm: true,
    },
  ]);
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social YouTube Community management ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?youtube-management");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const capture = (surface: string) =>
      page.screenshot({
        path: `temp/verification/social-youtube/community-${surface}-${theme}-${width}.png`,
        animations: "disabled",
      });
    const action = async (name: string) => {
      await page.getByRole("button", { name: /^Eylemler:/ }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const studio = "youtube-browser";
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Studio fixture/ }).click();
    await platformTask(page.getByRole("dialog"), "Topluluk gönderileri");
    await page.getByRole("button", { name: /^Biçim:/ }).click();
    await page.getByRole("option", { name: "Metin", exact: true }).click();
    await page.getByRole("textbox", { name: "Gönderi metni" }).fill("Fixture Community release");
    await page.getByRole("button", { name: "Yayın zamanı", exact: true }).click();
    const calendar = page.getByRole("dialog", { name: "Yayın zamanı" });
    const date = calendar.getByRole("textbox", { name: "Tarih ve saat" });
    await date.fill("2026-12-01 12:30");
    await date.press("Enter");
    await calendar.getByRole("button", { name: "Uygula" }).click();
    const scheduleName = "Topluluk gönderisini planla";
    await capture("schedule");
    await page.getByRole("button", { name: scheduleName, exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: scheduleName });
    expect(await requests(page, "youtube.community.publish")).toEqual([]);
    await confirmation.getByRole("button", { name: scheduleName }).click();
    const publishAt = await page.evaluate(() => new Date("2026-12-01T12:30:00").toISOString());
    await expect
      .poll(() => requests(page, "youtube.community.publish"))
      .toEqual([{ accountId: studio, kind: "text", text: "Fixture Community release", publishAt }]);
    await expect(confirmation).toBeHidden();
    await page.getByRole("button", { name: /^Durum:/ }).click();
    await page.getByRole("option", { name: "Planlandı", exact: true }).click();
    await page.getByRole("button", { name: "Yükle", exact: true }).click();
    await page.getByRole("button", { name: /^Fixture Community release/ }).click();
    const editName = "Topluluk gönderisini düzenle";
    const editor = page.getByRole("textbox", { name: "Gönderi metni" });
    await expect(editor).toHaveValue("Fixture Community release");
    await editor.fill("Edited Community release");
    await capture("edit");
    await page.getByRole("button", { name: editName, exact: true }).click();
    await page
      .getByRole("dialog", { name: editName })
      .getByRole("button", { name: editName })
      .click();
    await expect
      .poll(() => requests(page, "youtube.community.edit"))
      .toEqual([
        {
          accountId: studio,
          postId: "UgFixturePost001",
          status: "scheduled",
          editedText: "Edited Community release",
        },
      ]);
    const deleteName = "Topluluk gönderisini sil";
    await action(deleteName);
    await page.getByRole("button", { name: deleteName, exact: true }).click();
    const deletion = page.getByRole("dialog", { name: deleteName });
    await expect(deletion).toBeVisible();
    expect(await requests(page, "youtube.community.delete")).toEqual([]);
    await capture("delete");
    await deletion.getByRole("button", { name: deleteName }).click();
    await expect
      .poll(() => requests(page, "youtube.community.delete"))
      .toEqual([
        { accountId: studio, postId: "UgFixturePost001", status: "scheduled", confirm: true },
      ]);
  });

  test(`social YouTube management ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?youtube-management");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const capture = (surface: string) =>
      page.screenshot({
        path: `temp/verification/social-youtube/${surface}-${theme}-${width}.png`,
        animations: "disabled",
      });
    const chooseSection = (name: string) => platformTask(page.getByRole("dialog"), name);
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Yeni gönderi" });
    await platformEditorAccount(page, /YouTube fixture/);
    await editor.getByRole("group", { name: "YouTube" }).getByText("Diğer seçenekler").click();
    await editor.getByRole("button", { name: /^Biçim:/ }).click();
    await page.getByRole("option", { name: "Short", exact: true }).click();
    await capture("shorts");
    await editor.getByRole("button", { name: "Kapat" }).click();
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /YouTube fixture/ }).click();
    await chooseSection("Videolar");
    await expect(page.getByText("Summer release")).toBeVisible();
    await capture("videos");
    await chooseSection("Kanal profili");
    await expect(page.getByText("@fixture")).toBeVisible();
    await capture("profile");
    await chooseSection("Yayınlar");
    await expect(page.getByText("Friday livestream")).toBeVisible();
    await capture("live");
    await chooseSection("Kota kullanımı");
    await expect(page.getByText("Data API kota birimleri")).toBeVisible();
    await capture("analytics");
    await chooseSection("Yorumlar");
    await expect(page.getByText(/Gösterilecek yorum yok/)).toBeVisible();
    await capture("comments");
    await chooseSection("Abonelikler");
    await expect(page.getByText("Fixture subscriber")).toBeVisible();
    await capture("subscriptions");
    await chooseSection("İnceleme bekliyor");
    await expect(page.getByRole("button", { name: "İncele", exact: true })).toBeVisible();
    await capture("review");
    await page.getByRole("dialog").getByRole("button", { name: "Kapat" }).click();
    await page.getByRole("button", { name: /Studio fixture/ }).click();
    await chooseSection("Videolar");
    await page.getByRole("button", { name: "Yükle", exact: true }).click();
    await page.getByRole("button", { name: /^Studio test Short/ }).click();
    await page.getByRole("button", { name: "Videoyu sil", exact: true }).click();
    const studioDelete = page.getByRole("dialog", { name: "Videoyu sil" });
    await expect(studioDelete.getByText("shortDemo01")).toBeVisible();
    await expect(studioDelete.getByText("Studio test Short", { exact: true })).toBeVisible();
    await expect(studioDelete.getByText("Bu işlem geri alınamaz.")).toBeVisible();
    expect(await requests(page, "youtube.video.delete")).toEqual([]);
    await capture("studio-delete-confirm");
    await studioDelete.getByRole("button", { name: "Videoyu sil", exact: true }).click();
    await expect
      .poll(() => requests(page, "youtube.video.delete"))
      .toEqual([{ accountId: "youtube-browser", videoId: "shortDemo01", confirm: true }]);
    await expect(page.getByText("Studio test Short")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Videoyu sil", exact: true })).toBeDisabled();
    await capture("studio-delete-complete");
    await chooseSection("Topluluk gönderileri");
    await capture("community");
    await chooseSection("Para kazanma");
    await page.getByRole("button", { name: "Yükle", exact: true }).click();
    await expect(page.getByText(/YouTube işlem yapmanızı bekliyor/)).toBeVisible();
    await capture("needs-human");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`Instagram deletion review ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      "/tests/browser/social/social.html?instagram-surface=browser&instagram-delete-review",
    );
    const frame = page.locator("[data-instagram-surface]");
    const openTools = async () => {
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await expect(frame.locator(".social-tool-index")).toBeVisible();
    };
    const tab = (name: RegExp) => platformTask(frame, name);
    const input = frame.getByRole("textbox", {
      name: /^(Instagram post URL|Instagram gönderi bağlantısı)$/i,
    });
    const deleteName = /^(Delete Instagram post|Instagram gönderisini sil)$/i;
    const remove = frame.getByRole("button", { name: deleteName });
    await openTools();
    await tab(/^(Posts|Gönderiler)$/);
    await input.fill("https://www.instagram.com/p/FixtureDelete/");
    await expect(remove).toBeEnabled();
    await remove.click();
    await page.getByRole("dialog").getByRole("button", { name: deleteName }).click();
    await expect(frame.getByText(/^(Needs review|İnceleme gerekli)$/)).toBeVisible();
    await expect(remove).toBeDisabled();
    await expect(frame.getByRole("button", { name: /^(Open post|Gönderiyi aç)$/ })).toBeVisible();
    const capture = (surface: string) =>
      page.screenshot({
        path: `temp/verification/social-instagram-followup/delete-${surface}-${theme}-${width}.png`,
        fullPage: true,
        animations: "disabled",
      });
    await capture("post");
    await page.reload();
    await openTools();
    await tab(/^(Requests|İstekler)$/);
    await expect(
      frame.getByText(
        /This change may already be on Instagram|Bu değişiklik Instagram'da zaten olabilir/,
      ),
    ).toBeVisible();
    await expect(
      frame.getByRole("button", { name: /Review and apply|İncele ve uygula/ }),
    ).toHaveCount(0);
    await expect(frame.getByRole("button", { name: /^(Open post|Gönderiyi aç)$/ })).toBeVisible();
    await capture("request");
    await tab(/^(Posts|Gönderiler)$/);
    await input.fill("https://www.instagram.com/reel/FixtureDelete/");
    await expect(frame.getByText(/^(Needs review|İnceleme gerekli)$/)).toBeVisible();
    await expect(remove).toBeDisabled();
  });

  test(`Instagram surfaces ${theme} ${width}`, async ({ page }) => {
    for (const surface of ["publishing", "story", "inbox", "browser", "insights"]) {
      await page.setViewportSize({
        width,
        height: surface === "browser" ? 2200 : surface === "inbox" ? 1100 : 900,
      });
      await page.goto(`/tests/browser/social/social.html?instagram-surface=${surface}`);
      const frame = page.locator("[data-instagram-surface]");
      await expect(frame).toBeVisible();
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      if (surface === "browser" || surface === "insights") {
        const tool = (name: RegExp) => platformTask(frame, name);
        if (surface === "browser") {
          await tool(/^(Edit profile|Profili düzenle)$/);
          await frame
            .getByRole("button", { name: /^(Read Instagram profile|Instagram profilini oku)$/i })
            .click();
          await tool(/^(Live Producer|Canlı Yayın Yapımcısı)$/);
          await frame
            .getByRole("button", {
              name: /^(Open Instagram Live Producer|Instagram Canlı Yayın Yapımcısı’nı aç)$/i,
            })
            .click();
          await tool(/^(Earnings|Kazançlar)$/);
          await frame
            .getByRole("button", {
              name: /^(Read Instagram earnings|Instagram kazançlarını oku)$/i,
            })
            .click();
          await expect(frame.getByText(/€321\.40/)).toBeVisible();
          await tool(/^(Highlights|Öne çıkanlar)$/);
          await frame
            .getByRole("button", {
              name: /^(Read Instagram Highlights|Instagram Öne Çıkanlar’ı oku)$/i,
            })
            .click();
          await frame.getByRole("button", { name: "Studio Stories", exact: true }).click();
          await expect(
            frame.getByRole("textbox", { name: /^(Highlight name|Öne Çıkanlar öğesinin adı)$/i }),
          ).toHaveValue("Studio Stories");
        } else {
          await tool(/^(Insights|İstatistikler)$/);
          await frame
            .getByRole("button", {
              name: /^(Read Instagram insights|Instagram istatistiklerini oku)$/i,
            })
            .click();
        }
      } else if (surface === "inbox") {
        await frame.getByText(/^(Instagram comment actions|Instagram yorum işlemleri)$/i).click();
        await expect(
          frame.getByText(/Send privately on Instagram|Instagram'da özelden yanıtla/),
        ).toBeVisible();
        await frame
          .getByRole("button", {
            name: /^(Review Instagram moderation requests|Instagram moderasyon isteklerini incele)$/i,
          })
          .click();
        await expect(
          frame.getByText("When is the next live stream?", { exact: true }),
        ).toBeVisible();
        await frame
          .locator("summary")
          .filter({ hasText: /Instagram attachment|Instagram eki/i })
          .click();
        await frame
          .getByRole("button", { name: /^(Instagram attachment|Instagram eki):/i })
          .click();
        await page.getByRole("option", { name: /^(Audio|Ses)$/i }).click();
        await expect(frame.getByText(/^(Local file|Yerel dosya)$/i)).toBeVisible();
      }
      await page.screenshot({
        path: `temp/verification/social-instagram-followup/${surface}-${theme}-${width}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
  });
}

async function openSnapchatFixture(page: Page, theme = "light", width = 1280) {
  await page.setViewportSize({ width, height: 1000 });
  await page.goto("/tests/browser/social/social.html?snapchat-ui");
  await page.evaluate(
    (light) => document.documentElement.classList.toggle("theme-light", light),
    theme === "light",
  );
  await expect(page.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`Snapchat routed panels ${theme} ${width}`, async ({ page }) => {
    await openSnapchatFixture(page, theme, width);
    const shot = (surface: string) =>
      page.screenshot({
        path: `temp/verification/social-snapchat/${surface}-${theme}-${width}.png`,
        animations: "disabled",
      });
    await page.getByRole("tab", { name: "Posts", exact: true }).click();
    await page.getByRole("tab", { name: "Results", exact: true }).click();
    await page.getByText("Snapchat insights", { exact: true }).click();
    await page.getByText("Insights", { exact: true }).click();
    await page.getByRole("button", { name: "Read insights" }).click();
    await expect(page.getByText("SUBSCRIBERS 2,345")).toBeVisible();
    await expect(page.getByText("Some Snapchat results are unavailable.")).toBeVisible();
    await page.getByText("Creator earnings", { exact: true }).click();
    await page.getByRole("button", { name: "Read earnings" }).click();
    const earnings = page.getByText(/12\.345.*SPOTLIGHT/);
    await earnings.scrollIntoViewIfNeeded();
    await expect(earnings).toBeInViewport();
    await expect(page.getByText(/Data through .*UTC/)).toBeVisible();
    await shot("results");

    await page.getByText("Snapchat publications", { exact: true }).click();
    await page.getByRole("button", { name: "Read publications" }).click();
    await expect(page.getByText("Fixture launch clip")).toBeVisible();
    await page.getByText("Fixture launch clip").click();
    await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
    await shot("content");

    await page.getByRole("tab", { name: /^Accounts/ }).click();
    await page.getByRole("button", { name: /Fixture Snapchat Browser/ }).click();
    const account = page.getByRole("dialog", { name: "Fixture Snapchat Browser" });
    await platformTask(account, "Snapchat Public Profile");
    await account.getByRole("button", { name: "Read profile", exact: true }).click();
    await expect(account.getByLabel("Profile name", { exact: true })).toHaveValue("Fixture Studio");

    await account
      .getByRole("button", { name: "Save changes", exact: true })
      .scrollIntoViewIfNeeded();
    await shot("account-profile");
    await platformTask(account, "Public Story");
    await account.getByLabel("Public Story ID").fill(storyId);
    await account.getByRole("button", { name: "Delete", exact: true }).click();
    const storyConfirm = page.getByRole("dialog", { name: "Delete this Snapchat publication?" });
    const confirmStory = storyConfirm.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmStory).toBeDisabled();
    await storyConfirm.getByRole("textbox").fill(storyId);
    await shot("account-story-confirmation");
    await confirmStory.click();
    await expect(account.getByText("Public Story deleted.")).toBeVisible();
    await platformTask(account, "Snapchat reviews");
    await account.getByRole("button", { name: "Load reviews" }).click();
    await expect(account.getByText("Save changes?", { exact: true })).toBeVisible();
    await expect(account.getByText(/New behind-the-scenes series/)).toBeVisible();
    await shot("account-reviews");
    await platformTask(account, "Monetization");
    await page.getByRole("button", { name: "Snapchat monetization status" }).click();
    await expect(page.getByText("Daily rewards: Eligible")).toBeVisible();
    await page.keyboard.press("Escape");

    await page
      .locator(".social-shell-nav")
      .getByRole("tab", { name: /^Inbox/ })
      .click();
    await page.getByRole("button", { name: /^Project:/ }).click();
    await page.getByRole("option", { name: "Demo project" }).click();
    await page.getByRole("button", { name: "Inbox options" }).click();
    await page.getByRole("menuitem", { name: "New Snapchat chat" }).click();
    await page.getByRole("button", { name: "Read Snapchat friends" }).click();
    await page.getByRole("button", { name: /^Snapchat friends:/ }).click();
    await page.getByRole("option", { name: "@fixture.friend", exact: true }).click();
    await expect(page.getByLabel("Friend’s Snapchat username")).toHaveValue("fixture.friend");
    await page.getByLabel("Message", { exact: true }).fill("Fixture message draft");
    await shot("inbox-new-chat");
    await page.keyboard.press("Escape");

    await page.getByRole("tab", { name: "Posts", exact: true }).click();
    await page.getByRole("tab", { name: "Calendar", exact: true }).click();
    await page.getByRole("button", { name: "New post", exact: true }).click();
    const composer = page.getByRole("dialog", { name: "New post" });
    await platformEditorAccount(page, /Fixture Snapchat API/);
    for (const [format, field, file] of [
      ["Spotlight", "Spotlight locale", "spotlight"],
      ["Public Story", "Story expiry", "public-story"],
      ["Saved Story", "Saved Story source IDs", "saved-story"],
    ]) {
      await composer.getByRole("button", { name: /^Snapchat publishing format:/ }).click();
      await page.getByRole("option", { name: format, exact: true }).click();
      if (field === "Story expiry")
        await composer.getByRole("group", { name: "Snapchat" }).getByText("More options").click();
      const optionsField =
        field === "Story expiry"
          ? composer.getByRole("button", { name: /^Story expiry:/ })
          : composer.getByLabel(field, { exact: true });
      await optionsField.scrollIntoViewIfNeeded();
      await shot(`composer-${file}`);
    }
    await page.keyboard.press("Escape");

    await page.getByRole("tab", { name: /^Accounts/ }).click();
    await page.getByRole("button", { name: "Connect account", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Snapchat", exact: true }).click();
    await page.getByRole("button", { name: "Create one", exact: true }).click();
    const signup = page.getByRole("dialog", { name: "Create a Snapchat account" });
    await shot("signup-start");
    await signup.getByRole("button", { name: "Open sign-up window" }).click();
    await expect(signup.getByLabel("Phone number")).toBeVisible();
    await expect(signup.locator('input[type="password"]')).toHaveCount(0);
    expect(await requests(page, "accounts.create")).toEqual([
      expect.objectContaining({
        platform: "snapchat",
        accountType: "member",
        connection: "browser",
        name: expect.stringMatching(/Snapchat/),
      }),
    ]);
    await shot("signup-fields");
  });

test("Snapchat routed loading, project permission, empty, denied and exact deletion", async ({
  page,
}) => {
  await openSnapchatFixture(page);
  await page.getByRole("button", { name: /^Project:/ }).click();
  await page.getByRole("option", { name: "Demo project" }).click();
  await page.getByRole("tab", { name: "Posts", exact: true }).click();
  await page.getByRole("tab", { name: "Results", exact: true }).click();
  const resultsAccount = page
    .locator(".social-posts-bar")
    .getByRole("button", { name: /^Account:/ });
  await resultsAccount.click();
  await page.getByRole("option", { name: "Fixture Snapchat Read Only" }).click();
  await page.getByText("Snapchat insights", { exact: true }).click();
  const snapchatAccount = (panel: string) =>
    page
      .locator("details[open]")
      .filter({ has: page.locator("summary").filter({ hasText: panel }) })
      .getByRole("button", { name: /^Account:/ });
  await expect(snapchatAccount("Snapchat insights")).toHaveCount(0);
  await page.getByText("Creator earnings", { exact: true }).click();
  await page.getByRole("button", { name: "Read earnings" }).click();
  await expectErrorDetails(page, /Fixture creator access denied/);
  await expect(page.getByText("No Snapchat earnings found.")).toHaveCount(0);
  await page.getByText("Snapchat insights", { exact: true }).click();
  await resultsAccount.click();
  await page.getByRole("option", { name: "All accounts" }).click();

  await page.getByText("Snapchat publications", { exact: true }).click();
  await page.evaluate(() =>
    (window as unknown as { socialFixtureHold(action: string): void }).socialFixtureHold(
      "snapchat.content.list",
    ),
  );
  const read = page.getByRole("button", { name: "Read publications" });
  await read.click();
  await expect(read).toHaveAttribute("aria-busy", "true");
  await expect.poll(() => requests(page, "snapchat.content.list")).toHaveLength(1);
  await page.evaluate(() =>
    (window as unknown as { socialFixtureRelease(): void }).socialFixtureRelease(),
  );
  await expect(page.getByText("Fixture launch clip")).toBeVisible();
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(page.getByText("Fixture studio tour")).toBeVisible();
  await page.getByText("Fixture launch clip").click();
  const remove = page.getByRole("button", { name: "Delete", exact: true });
  await remove.click();
  const confirmation = page.getByRole("dialog", { name: "Delete this Snapchat publication?" });
  const confirm = confirmation.getByRole("button", { name: "Delete", exact: true });
  await expect(confirm).toBeDisabled();
  await confirmation.getByRole("textbox").fill(spotlightId);
  await confirm.click();
  await expect(page.getByText("Fixture launch clip")).toHaveCount(0);
  expect(await requests(page, "snapchat.content.delete")).toEqual([
    { accountId: "snapchat-api", target: "spotlight", id: spotlightId, confirmId: spotlightId },
  ]);

  await snapchatAccount("Snapchat publications").click();
  await page.getByRole("option", { name: "Fixture Snapchat Read Only" }).click();
  await page.getByRole("button", { name: "Read publications" }).click();
  await page.getByText("Fixture launch clip").click();
  await expect(remove).toBeDisabled();
  await page.getByRole("button", { name: /^Format:/ }).click();
  await page.getByRole("option", { name: "Public Stories" }).click();
  await page.getByRole("button", { name: "Read publications" }).click();
  await expect(page.getByText("No Snapchat publications found.")).toBeVisible();
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`LinkedIn Live comments panel ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?linkedin-live-comments");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture LinkedIn Live Page/ }).click();
    await platformTask(page.getByRole("dialog"), "Canlı yayın yorumları");
    const comments = page.getByRole("group", { name: "LinkedIn Live yorumları" });
    await comments.getByLabel("LinkedIn etkinlik kimliği").fill("7246559654799892480");
    await comments.getByRole("button", { name: "Yorumları yükle" }).click();
    await expect(page.getByText("Bir ürün demosu olacak mı?")).toBeVisible();
    await page.getByRole("button", { name: "Yanıt", exact: true }).click();
    await page.getByRole("textbox", { name: "Yanıt", exact: true }).fill("Evet, yayın sonunda.");
    await page.getByRole("button", { name: "Değişikliği incele" }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/social-linkedin/live-comments-${theme}-${width}.png`,
      animations: "disabled",
    });
    expect(await requests(page, "linkedin.management.submit")).toEqual([]);
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`LinkedIn desktop surfaces ${theme} ${width}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?linkedin-support");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const shot = (name: string) =>
      page.screenshot({
        path: `temp/verification/social-linkedin/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture LinkedIn API/ }).click();
    await platformTask(page.getByRole("dialog"), "Analiz");
    await page.getByRole("button", { name: "Analizleri oku", exact: true }).click();
    await expect(page.getByText(/Gösterimler/)).toBeVisible();
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture LinkedIn API/ }).click();
    await platformTask(page.getByRole("dialog"), "LinkedIn gönderilerini yönet");
    await platformTask(page.getByRole("dialog"), "Mevcut bir incelemeyi aç");
    await expect(page.getByLabel("LinkedIn inceleme kimliği")).toBeVisible();
    await shot("api-account");
    await platformTask(page.getByRole("dialog"), /^(Stream setup|Yayın kurulumu)$/);
    // By role: a retained hidden copy of the screen must not make the visible button ambiguous.
    await expect(
      page.getByRole("button", { name: "Live Studio’yu aç", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Yayın bilgilerini kaydet", exact: true })
      .scrollIntoViewIfNeeded();
    await shot("live-credentials");
    await page.getByRole("dialog").getByRole("button", { name: "Kapat", exact: true }).click();
    await page.getByRole("button", { name: /Fixture LinkedIn Browser/ }).click();
    await platformTask(page.getByRole("dialog"), "Profili düzenle");
    await page.getByRole("button", { name: "Oku", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Profil başlığı" })).toHaveValue(
      "Fixture product studio",
    );
    await shot("browser-profile");
    await platformTask(page.getByRole("dialog"), "Bağlantılar");
    await page.getByRole("button", { name: "Yenile", exact: true }).click();
    await expect(page.getByRole("button", { name: "Ada Fixture" })).toBeVisible();
    await shot("network");
    await platformTask(page.getByRole("dialog"), "Makaleler ve bültenler");
    await page
      .getByRole("button", { name: "Taslak hazırla", exact: true })
      .scrollIntoViewIfNeeded();
    await shot("creator");
    await page.getByRole("dialog").getByRole("button", { name: "Kapat", exact: true }).click();
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Yeni gönderi" });
    await platformEditorAccount(page, /Fixture LinkedIn API/);
    await editor.getByRole("button", { name: /^Gönderi biçimi/ }).click();
    await page.getByText("Anket", { exact: true }).click();
    await editor.getByLabel("Anket sorusu").fill("Hangi özelliği önce çıkaralım?");
    await editor.getByLabel("1. seçenek").fill("Analizler");
    await editor.getByLabel("2. seçenek").fill("Yayın");
    await expect(editor.getByRole("button", { name: "Taslağı kaydet" })).toBeEnabled();
    await editor.getByRole("button", { name: /^Anket süresi/ }).scrollIntoViewIfNeeded();
    await shot("poll-composer");
    expect(errors).toEqual([]);
  });
}

// Starts dark so the kept pairs include dark 800, the one that carries the review branch.
for (const { theme, width } of themeByWidth([800, 1280], "dark")) {
  for (const [name, platform, postId] of [
    ["Reddit", "reddit", "t3_qa123"],
    ["Telegram", "telegram", "-1001234567890:7"],
  ] as const)
    test(`${name} published post deletion ${theme} ${width}`, async ({ page }) => {
      const review = theme === "dark" && width === 800;
      const profileTarget = platform === "reddit" && width === 800;
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/social/social.html?${platform}-delete${review ? "&delete-review" : ""}${profileTarget ? "&profile-target" : ""}`,
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await sections(page)
        .getByRole("tab", { name: /^Hesaplar/ })
        .click();
      await page.getByRole("button", { name: new RegExp(`Fixture ${name}`) }).click();
      const detail = page.getByRole("dialog", { name: `Fixture ${name}` });
      await platformTask(detail, /^(Manage posts|Gönderileri yönet)$/);
      await detail.getByRole("button", { name: "Gönderilerimi yükle" }).click();
      const remove = detail.getByRole("button", { name: "Gönderiyi sil", exact: true });
      await expect(remove).toBeDisabled();
      await detail.getByRole("button", { name: /Gönderi seçin/ }).click();
      const title =
        platform === "reddit"
          ? `${profileTarget ? "u/bycoda" : "r/bycodatest"}, Test yayını`
          : "Test yayını";
      await page.getByRole("option", { name: title, exact: true }).click();
      await page.screenshot({
        path: `temp/verification/social-platform-acceptance/${platform}-delete-form-${theme}-${width}.png`,
        animations: "disabled",
      });
      await remove.click();
      const confirmation = page.getByRole("dialog", { name: "Gönderiyi sil" });
      await expect(confirmation.getByText(postId, { exact: true })).toBeVisible();
      await page.screenshot({
        path: `temp/verification/social-platform-acceptance/${platform}-delete-confirm-${theme}-${width}.png`,
        animations: "disabled",
      });
      await confirmation.getByRole("button", { name: "İptal", exact: true }).click();
      expect(await requests(page, `${platform}.post.delete`)).toEqual([]);
      await remove.click();
      await confirmation.getByRole("button", { name: "Sil", exact: true }).click();
      await expect(
        detail.getByText(review ? "İnceleme gerekli" : "Silindi", { exact: true }),
      ).toBeVisible();
      await expect(detail.getByRole("button", { name: "Gönderiyi aç" })).toHaveCount(
        review ? 1 : 0,
      );
      await expect(remove).toBeDisabled();
      expect(await requests(page, `${platform}.post.delete`)).toEqual([
        {
          accountId: `fixture-${platform}`,
          jobId: `${platform}-qa`,
          postId,
          confirm: `DELETE_${platform.toUpperCase()}_POST`,
        },
      ]);
    });
  test(`Facebook browser post deletion ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?facebook-page&facebook-browser");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture Facebook Page/ }).click();
    const detail = page.getByRole("dialog", { name: "Fixture Facebook Page" });
    await platformTask(detail, /^(Manage posts|Gönderileri yönet)$/);
    const link = detail.getByRole("textbox", { name: "Bağlantı", exact: true });
    const remove = detail.getByRole("button", { name: "Gönderiyi sil", exact: true });
    const postId = "https://www.facebook.com/permalink.php?story_fbid=789&id=123";
    await expect(remove).toBeDisabled();
    await link.fill(postId);
    await page.screenshot({
      path: `temp/verification/social-platform-acceptance/facebook-delete-form-${theme}-${width}.png`,
      animations: "disabled",
    });
    await remove.click();
    const confirmation = page.getByRole("dialog", { name: "Gönderiyi sil" });
    await expect(confirmation.getByText(postId, { exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/social-platform-acceptance/facebook-delete-confirm-${theme}-${width}.png`,
      animations: "disabled",
    });
    await confirmation.getByRole("button", { name: "İptal", exact: true }).click();
    await expect(link).toHaveValue(postId);
    expect(await requests(page, "facebook.post.delete")).toEqual([]);
    await remove.click();
    await confirmation.getByRole("button", { name: "Sil", exact: true }).click();
    await expect(detail.getByText("Silindi", { exact: true })).toBeVisible();
    expect(await requests(page, "facebook.post.delete")).toEqual([
      { accountId: "fixture-facebook", postId, confirm: "DELETE_FACEBOOK_POST" },
    ]);
  });
  test(`Facebook Page controls ${theme} ${width}`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?facebook-page");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture Facebook Page/ }).click();
    const detail = page.getByRole("dialog", { name: "Fixture Facebook Page" });
    const capture = (name: string) =>
      page.screenshot({
        path: `temp/verification/social-facebook/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    await platformTask(detail, "Profili düzenle");
    await detail.getByRole("button", { name: "Profili oku", exact: true }).click();
    await expect(detail.getByText(/@fixturepage/)).toBeVisible();
    await capture("profile");
    await detail
      .getByRole("button", { name: "Profili kaydet", exact: true })
      .scrollIntoViewIfNeeded();
    await capture("profile-settings");
    await platformTask(detail, /^(Manage posts|Gönderileri yönet)$/);
    await detail.getByRole("button", { name: "Gönderileri yükle" }).click();
    await expect(detail.getByText("Fixture studio announcement")).toBeVisible();
    await platformTask(detail, "Sayfa istatistikleri");
    await detail.getByRole("button", { name: "Analizleri oku" }).click();
    await expect(detail.getByText(/240/)).toBeVisible();
    await capture("posts");
    await platformTask(detail, "Canlı video");
    await detail.getByRole("button", { name: "Canlı videoyu yükle" }).click();
    await detail.getByRole("button", { name: "Canlı yayın yorumları" }).click();
    await expect(detail.getByText(/When does it begin/)).toBeVisible();
    await capture("live");
    await platformTask(detail, "Kazançlar");
    await detail.getByRole("button", { name: "Tahmini kazançları oku" }).click();
    await expect(
      detail.getByText("Facebook para kazanma verisi döndürmedi.", { exact: true }),
    ).toBeVisible();
    await capture("monetization");
    await platformTask(detail, "Bahsetmeler");
    await detail.getByRole("button", { name: "Bahsetmeleri yükle" }).click();
    await expect(
      detail.getByRole("region", { name: "Bahsetmeler" }).getByText("Fixture studio announcement"),
    ).toBeVisible();
    await capture("mentions");
    await platformTask(detail, "Facebook istekleri");
    const proposals = detail.getByRole("region", { name: "Facebook istekleri" });
    await proposals.getByRole("button", { name: "Yenile" }).click();
    await expect(proposals.getByText(/More studio workshops/)).toBeVisible();
    await capture("requests");
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();

    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Yeni gönderi" });
    await platformEditorAccount(page, /Fixture Facebook Page/);
    await editor
      .getByRole("region", { name: /Fixture Facebook Page/ })
      .getByText("Diğer seçenekler")
      .click();
    await expect(editor.getByLabel("Facebook yayın zamanı")).toBeVisible();
    await capture("composer");
    const destination = editor.getByRole("button", { name: /^Facebook hedefi:/ });
    await destination.click();
    await page.getByRole("option", { name: "Video", exact: true }).click();
    await capture("composer-video");
    await destination.click();
    await page.getByRole("option", { name: "Hikâye", exact: true }).click();
    await expect(editor.getByLabel("Facebook yayın zamanı")).toHaveCount(0);
    await capture("composer-story");
    await page.keyboard.press("Escape");
    await sections(page)
      .getByRole("tab", { name: /^Gelen kutusu/ })
      .click();
    await page.getByRole("button", { name: /Fixture viewer/ }).click();
    await page
      .locator("summary")
      .filter({ hasText: /^Yorum moderasyonu$/ })
      .click();
    await expect(page.getByRole("checkbox", { name: "Özel yanıt gönder" })).toBeVisible();
    await capture("moderation");

    await page.goto(
      "/tests/browser/social/social.html?facebook-page&facebook-browser&signup-create",
    );
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture Facebook Page/ }).click();
    await platformTask(detail, "Profili düzenle");
    const profileName = detail.getByLabel("Profil adı", { exact: true });
    await profileName.fill("Fixture Studio");
    await detail.getByLabel("Kullanıcı adı", { exact: true }).fill("fixture.studio");
    await expect(profileName).toHaveValue("Fixture Studio");
    await capture("browser-profile");
    await page.keyboard.press("Escape");
    await openSignup(page, "Facebook", "Sayfa");
    await expect(page.getByRole("dialog").getByLabel("Hakkında", { exact: true })).toBeVisible();
    await capture("signup");
  });
  test(`Facebook profile uploads and chat approval ${theme} ${width}`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const open = async (member: boolean) => {
      await page.goto(
        `/tests/browser/social/social.html?facebook-page&facebook-profile-controls${member ? "&facebook-member" : ""}`,
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await sections(page)
        .getByRole("tab", { name: /^Hesaplar/ })
        .click();
      const name = member ? "Fixture Facebook Profile" : "Fixture Facebook Page";
      await page.getByRole("button", { name: new RegExp(name) }).click();
      return page.getByRole("dialog", { name });
    };
    const capture = (name: string) =>
      page.screenshot({
        path: `temp/verification/social-facebook/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    const photo = {
      name: "owner-cover.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zlll1sAAAAASUVORK5CYII=",
        "base64",
      ),
    };
    const detail = await open(false);
    await platformTask(detail, "Facebook profil fotoğrafları");
    await detail.getByRole("button", { name: /Facebook fotoğraf türü/ }).click();
    await page.getByRole("option", { name: "Facebook kapak fotoğrafı" }).click();
    await detail.locator('input[type="file"]').setInputFiles(photo);
    await expect(detail.getByText(photo.name)).toBeVisible();
    await capture("page-photo-upload");
    await detail.getByRole("button", { name: "Kaydet", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Facebook kapak fotoğrafı" })
      .getByRole("button", { name: "Kaydet", exact: true })
      .click();
    await expect
      .poll(() => requests(page, "facebook.page.uploadPhoto"))
      .toEqual([
        {
          accountId: "fixture-facebook",
          kind: "cover",
          uploadId: "fixture-image-1",
          confirm: "UPLOAD_FACEBOOK_PAGE_PHOTO",
        },
      ]);
    await platformTask(detail, "Facebook istekleri");
    await detail.getByRole("button", { name: "Yenile" }).click();
    await detail.getByRole("button", { name: "Sohbet için onayla" }).click();
    await page
      .getByRole("dialog", { name: "Gönderiyi düzenle" })
      .getByRole("button", { name: "Sohbet için onayla" })
      .click();
    await expect(
      detail.getByText("Bu Facebook değişikliğini uygulamak için sohbete dönün."),
    ).toBeVisible();
    await capture("chat-approval");
    const member = await open(true);
    await platformTask(member, "Profili düzenle");
    const fields = member.getByRole("button", { name: /Profil bilgileri/ });
    await fields.click();
    await page.getByRole("option", { name: "Profil adı" }).click();
    await member.getByLabel("Facebook'taki ikinci ad").fill("Deniz");
    await capture("personal-name");
    await fields.click();
    await page.getByRole("option", { name: "Web sitesi", exact: true }).click();
    await member
      .locator("summary")
      .filter({ hasText: "Facebook'ta zaten bulunan bir değeri değiştir" })
      .click();
    await expect(member.getByLabel(/Facebook’taki mevcut değer/)).toBeVisible();
    await capture("personal-website");
    await fields.click();
    await page.getByRole("option", { name: "Facebook tanıtım bilgileri" }).click();
    await member.getByLabel("Facebook’taki bilgi etiketi").fill("Ankara’da yaşıyor");
    await capture("personal-intro-details");
    await platformTask(member, "Facebook profil fotoğrafları");
    await member
      .locator('input[type="file"]')
      .setInputFiles({ ...photo, name: "owner-avatar.png" });
    await expect(member.getByText("owner-avatar.png")).toBeVisible();
    await capture("personal-photo-upload");
    await member.getByRole("button", { name: "Kaydet", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Facebook profil resmi" })
      .getByRole("button", { name: "Kaydet", exact: true })
      .click();
    await expect(member.getByText("Kaydedildi", { exact: true })).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social audience shared surfaces ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?extra-seeded&audience-surfaces");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const phase = process.env.SOCIAL_FRAME_PHASE ?? "after";
    await expect(page.locator(".overview-section .social-activity-row")).toHaveCount(2);
    await page.screenshot({
      path: `temp/verification/social-frames/${phase}-activity-${theme}-${width}.png`,
      animations: "disabled",
    });
    await sections(page)
      .getByRole("tab", { name: /^(Kişiler|People|Hedef kitle)$/ })
      .click();
    await expect(page.locator('.social-platform-mark[data-size="xs"]')).toBeVisible();
    const toolbar = await page.locator(".audience-toolbar").boundingBox();
    const search = await page.getByPlaceholder("Ada göre ara").boundingBox();
    const table = await page.locator(".audience-main").getByRole("table").boundingBox();
    expect(toolbar).not.toBeNull();
    expect(search).not.toBeNull();
    expect(table!.y - (toolbar!.y + toolbar!.height)).toBeLessThanOrEqual(24);
    await page.screenshot({
      path: `temp/verification/social-frames/${phase}-people-${theme}-${width}.png`,
      animations: "disabled",
    });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social inbox shared surfaces ${theme} ${width}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?extra-seeded&inbox-surfaces");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page)
      .getByRole("tab", { name: /^Gelen kutusu/ })
      .click();
    const badge = page.locator(".social-avatar-platform").first();
    await expect(badge).toBeVisible();
    // Chromium rounds the 1.5px cutout to a physical CSS pixel at device scale 1.
    await expect(badge).toHaveCSS("border-top-width", "1px");
    await page
      .getByRole("list", { name: "Konuşmalar" })
      .getByRole("button", { name: /Demo ürün sorusu/ })
      .click();
    // Shared MessageTimeline: borderless bubbles, own messages end-aligned, day separators.
    const own = page.locator('[data-message-id][data-own="true"] > div').first();
    await expect(own).toHaveCSS("border-top-width", "0px");
    await expect(page.locator("[data-message-id]:not([data-own]) > div").first()).toHaveCSS(
      "border-top-width",
      "0px",
    );
    await expect(page.getByRole("separator").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
    await page.screenshot({
      path: `temp/verification/social-frames/${process.env.SOCIAL_FRAME_PHASE ?? "after"}-inbox-${theme}-${width}.png`,
      animations: "disabled",
    });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social calendar shared surfaces ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?extra-seeded&calendar-seeded");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    const phase = process.env.SOCIAL_FRAME_PHASE ?? "after";
    for (const view of ["week", "month"]) {
      if (view === "month") await page.getByText("Ay", { exact: true }).click();
      await expect(page.locator(`.content-calendar[data-view="${view}"]`)).toBeVisible();
      const cells = page.locator(".content-day");
      expect(await cells.count()).toBeGreaterThanOrEqual(7);
      // Below 56rem the days stack in one column: each keeps only its top edge.
      const stacked = await page
        .locator(".content-calendar-grid")
        .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length === 1);
      for (let index = 0; index < (await cells.count()); index++) {
        await expect(cells.nth(index)).toHaveCSS(
          "border-inline-start-width",
          !stacked && index % 7 ? "1px" : "0px",
        );
        await expect(cells.nth(index)).toHaveCSS(
          "border-block-start-width",
          (stacked ? index > 0 : index >= 7) ? "1px" : "0px",
        );
      }
      const today = page.locator(".content-day[data-today]");
      await expect(today).toHaveCount(1);
      const colors = await today.evaluate((node) => {
        const probe = document.createElement("span");
        node.append(probe);
        probe.style.background = "var(--ui-surface-inset, var(--ui-surface-muted))";
        const ground = getComputedStyle(probe).backgroundColor;
        probe.style.background = "var(--ui-tone-accent-solid)";
        const number = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { ground, number };
      });
      // Today is the inset surface role (muted ground), not a custom tint.
      await expect(today).toHaveCSS("background-color", colors.ground);
      await expect(today.locator(".content-day-number")).toHaveCSS(
        "background-color",
        colors.number,
      );
      const calendar = page.locator(".content-calendar");
      await expect(page.locator(".content-chip-host")).toHaveCount(1);
      await expect(calendar.getByText("Demo takvim gönderisi", { exact: true })).toBeVisible();
      expect(await calendar.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({
        path: `temp/verification/social-frames/${phase}-calendar-${view}-${theme}-${width}.png`,
        animations: "disabled",
      });
    }
  });
  test(`social shared frame contracts ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?extra-seeded");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const overviewSections = page.locator(".overview-section");
    await expect(overviewSections.first()).toBeVisible();
    await expect(page.getByRole("region", { name: "Etkinlik" })).toBeVisible();
    const overviewBodies = page.locator(".overview-section > :not(header)");
    await expect(overviewBodies.first()).toBeVisible();
    for (const body of await overviewBodies.all()) {
      await expect(body).toHaveCSS("border-top-width", "0px");
    }
    const phase = process.env.SOCIAL_FRAME_PHASE ?? "after";
    await page.screenshot({
      path: `temp/verification/social-frames/${phase}-command-${theme}-${width}.png`,
      animations: "disabled",
    });
    // Report moved from Overview to Posts > Results; verify it still opens and loads there.
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("tab", { name: /^(Sonuçlar|Results)$/ }).click();
    await page.getByRole("button", { name: /^(Rapor oluştur|Create report)$/ }).click();
    const reportDialog = page.getByRole("dialog", { name: /^(Rapor|Report)$/ });
    await expect(reportDialog).toBeVisible();
    await reportDialog.getByRole("button", { name: /^(Rapor oluştur|Create report)$/ }).click();
    await expect(reportDialog.getByText("Demo görev tamamlandı")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reportDialog).toHaveCount(0);
    await sections(page)
      .getByRole("tab", { name: /^(Kişiler|People|Hedef kitle)$/ })
      .click();
    await page.getByText("Demo kişi", { exact: true }).click();
    const panelSections = page.locator(".audience-panel-body > .audience-panel-section");
    await expect(panelSections).toHaveCount(5);
    await expect(panelSections.first()).toHaveCSS("border-top-width", "0px");
    for (const section of (await panelSections.all()).slice(1)) {
      await expect(section).toHaveCSS("border-top-width", "1px");
    }
    await page.screenshot({
      path: `temp/verification/social-frames/${phase}-person-${theme}-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(panelSections).toHaveCount(0);
  });
}

{
  const theme = "dark";
  const width = 1280;
  const capture = async (page: Page, surface: string) => {
    await page.screenshot({
      path: `temp/verification/social-tiktok/${surface}-${theme}-${width}.png`,
      animations: "disabled",
    });
  };
  const toggleTheme = (page: Page) =>
    page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      false,
    );

  test(`TikTok composer visual fixture ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?tiktok");
    await toggleTheme(page);
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Yeni gönderi" });
    await platformEditorAccount(page, /Demo TikTok/);
    await editor.getByRole("button", { name: /TikTok gönderi biçimi|TikTok post format/ }).click();
    await page.getByRole("option", { name: /^(Fotoğraflar|Photos)$/ }).click();
    await editor.getByRole("button", { name: /^(Ekle|Add)$/ }).click();
    await page.getByRole("menuitem", { name: /From a web address|Web adresinden/i }).click();
    const media = page
      .getByRole("dialog")
      .filter({
        has: page.getByRole("textbox", { name: /Public media URL|Herkese açık medya bağlantısı/ }),
      })
      .last();
    await media
      .getByRole("textbox", { name: /Public media URL|Herkese açık medya bağlantısı/ })
      .fill("https://example.com/tiktok-photo.jpg");
    await media.getByRole("button", { name: /^(Attach|Ekle|İliştir)$/ }).click();
    await editor
      .getByRole("group", { name: "TikTok", exact: true })
      .getByText("Diğer seçenekler")
      .click();
    const cover = editor.getByText(/TikTok kapak fotoğrafı|TikTok cover photo/);
    await expect(cover).toBeVisible();
  });

  test(`TikTok account visual fixture ${theme} ${width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?tiktok-browser");
    await toggleTheme(page);
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Demo TikTok/ }).click();
    const detail = page.getByRole("dialog", { name: "Demo TikTok" });
    const select = (name: RegExp) => platformTask(detail, name);
    await select(/^(Edit profile|Profili düzenle)$/);
    const expose = async (button: RegExp, result: string | RegExp, surface: string) => {
      await detail.getByRole("button", { name: button }).click();
      const value = detail
        .getByText(result, { exact: typeof result === "string" })
        .filter({ visible: true });
      await expect(value).toBeVisible();
      await value.scrollIntoViewIfNeeded();
      await capture(page, surface);
    };
    await detail.getByRole("button", { name: /Profili oku|Read profile/i }).click();
    await expect(detail.getByRole("textbox", { name: /Kullanıcı adı|Username/i })).toHaveValue(
      "demo.creator",
    );
    await select(/^(Gizlilik|Privacy)$/);
    await detail
      .getByRole("button", { name: /Gizlilik ayarlarını oku|Read privacy settings/ })
      .click();
    await expect(
      detail.getByRole("checkbox", { name: /Gizli hesap|Private account/ }),
    ).toBeVisible();
    await select(/^(Analiz|Analytics)$/);
    await expose(/Analizleri oku|Read analytics/, "128.450", "analytics");
    await select(/^(Kazançlar|Earnings)$/);
    await expose(/Kazançları oku|Read earnings/, "₺ 450,50", "earnings");
    await select(/^(Yorumlar|Comments)$/);
    await expose(/Yorumları oku|Read comments/, "Yeni video ne zaman geliyor?", "comments");
    await select(/^(Bahsetmeler|Bahsedilenler|Mentions)$/);
    await expose(/Bahsetmeleri oku|Read mentions/, "Yeni video ne zaman geliyor?", "mentions");
    await select(/^(Doğrudan mesajlar|Direct messages)$/i);
    await expose(
      /Doğrudan mesajları oku|Read direct messages/,
      "Yeni video ne zaman geliyor?",
      "messages",
    );
    await select(/^(Takipçiler|Followers)$/);
    await expose(/Hedef kitleyi oku|Read audience/, "@demo.fan", "audience");
    await detail.getByRole("button", { name: /^(Takip et|Follow)$/ }).click();
    await detail.getByRole("button", { name: /İnceleme için kuyruğa al|Queue for review/ }).click();
    await expect(detail.getByText(/Onay bekliyor|Awaiting approval/)).toBeVisible();
    expect(await requests(page, "tiktok.changes.apply")).toEqual([]);
    await detail.getByRole("button", { name: /İncele ve uygula|Review and apply/ }).click();
    const exactReview = page.getByRole("dialog", { name: /^(Takip et|Follow)$/ });
    await expect(exactReview.getByText("@demo.fan", { exact: true })).toBeVisible();
    await exactReview.getByRole("button", { name: /^(Takip et|Follow)$/ }).click();
    await expect
      .poll(() => requests(page, "tiktok.changes.apply"))
      .toEqual([{ accountId: "tiktok", reviewId: "review-1", confirm: true }]);
    await select(/^TikTok LIVE$/);
    await expose(
      /Yayın anahtarını kaydet|Save stream key/,
      /Yayın anahtarı bu bilgisayara kaydedildi|Stream key saved on this computer/,
      "live",
    );
    await detail.getByRole("tab", { name: /^(Account|Hesap)$/ }).click();
    await detail
      .locator("summary")
      .filter({ hasText: /^(Connection|Bağlantı)/ })
      .click();
    await expose(
      /Business API erişimini kontrol et|Check Business API access/,
      /TikTok Business API erişimi bu bilgisayarda kullanılamıyor|TikTok Business API access unavailable/,
      "business",
    );
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`Reddit Chat uses the selected browser account ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?reddit-delete&reddit-chat");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Fixture Reddit/ }).click();
    const account = page.getByRole("dialog", { name: "Fixture Reddit" });
    await platformTask(account, "Doğrudan mesajlar");
    const open = account.getByRole("button", { name: "Tarayıcıda aç", exact: true });
    await open.click();
    const status = account.getByText("Reddit Chat’te devam edin.", { exact: true });
    await expect(status).toBeVisible();
    await expect(open).toBeDisabled();
    await account.getByRole("button", { name: "Kapat", exact: true }).click();
    await expect(account).toBeHidden();
    await page.getByRole("button", { name: /Fixture Reddit/ }).click();
    await platformTask(account, "Doğrudan mesajlar");
    await expect(status).toBeVisible({ timeout: 3_000 });
    await expect(open).toBeDisabled();
    await status.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/social-platform-acceptance/reddit-chat-${theme}-${width}.png`,
      animations: "disabled",
    });
    await account.getByRole("button", { name: "İptal", exact: true }).click();
    await expect(account.getByText("İptal edildi", { exact: true })).toBeVisible();
    await expect(open).toBeEnabled();
    expect(
      await page.evaluate(() => {
        const { socialFixtureCalls } = window as unknown as {
          socialFixtureCalls: { args: { method?: string; params?: unknown } }[];
        };
        return socialFixtureCalls
          .filter(({ args }) =>
            ["social.browser.workflow.begin", "social.browser.workflow.cancel"].includes(
              args.method ?? "",
            ),
          )
          .map(({ args }) => args.params);
      }),
    ).toEqual([
      expect.objectContaining({ accountId: "fixture-reddit", intent: "inbox" }),
      { accountId: "fixture-reddit", workflowId: "workflow-0" },
    ]);
  });

  test(`X Chat uses the selected browser account ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?x-browser-delete&x-chat");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Demo account/ }).click();
    const account = page.getByRole("dialog", { name: "Demo account" });
    await platformTask(account, /Doğrudan mesajlar/i);
    const open = account.getByRole("button", { name: "Tarayıcıda aç", exact: true });
    await open.click();
    const status = account.getByText("X tarayıcı penceresinde devam edin.", { exact: true });
    await expect(status).toBeVisible();
    await expect(open).toBeDisabled();
    await account.getByRole("button", { name: "Kapat", exact: true }).click();
    await expect(account).toBeHidden();
    await page.getByRole("button", { name: /Demo account/ }).click();
    await platformTask(account, /Doğrudan mesajlar/i);
    await expect(status).toBeVisible({ timeout: 3_000 });
    await expect(open).toBeDisabled();
    await status.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/social-platform-acceptance/x-chat-${theme}-${width}.png`,
      animations: "disabled",
    });
    await account.getByRole("button", { name: "İptal", exact: true }).click();
    await expect(account.getByText("İptal edildi", { exact: true })).toBeVisible();
    await expect(open).toBeEnabled();
    expect(
      await page.evaluate(() => {
        const { socialFixtureCalls } = window as unknown as {
          socialFixtureCalls: { args: { method?: string; params?: unknown } }[];
        };
        return socialFixtureCalls
          .filter(({ args }) =>
            ["social.browser.workflow.begin", "social.browser.workflow.cancel"].includes(
              args.method ?? "",
            ),
          )
          .map(({ args }) => args.params);
      }),
    ).toEqual([
      expect.objectContaining({ accountId: "x", intent: "inbox" }),
      { accountId: "x", workflowId: "workflow-0" },
    ]);
  });

  test(`X billing, actions and publishing ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?x-paid-fixture");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Demo account/ }).click();
    const account = page.getByRole("dialog", { name: "Demo account" });
    await account.getByRole("tab", { name: "Araçlar" }).click();
    const xTools = account.locator(".social-tool-index");
    const analyticsButton = xTools
      .getByRole("button", { name: "Analiz", exact: true })
      .or(xTools.getByRole("button", { name: "Analitik", exact: true }));
    await expect(analyticsButton).toBeVisible();
    await page.screenshot({
      path: `temp/verification/social-x/account-${theme}-${width}.png`,
      animations: "disabled",
    });
    await analyticsButton.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/social-x/actions-${theme}-${width}.png`,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Yeni gönderi", exact: true });
    await expect(editor).toBeVisible();
    await platformEditorAccount(page, /Demo account/);
    await editor
      .getByRole("region", { name: "Demo account" })
      .getByText("Diğer seçenekler")
      .click();
    await expect(
      editor.getByRole("textbox", { name: "Alıntılanacak gönderinin kimliği" }),
    ).toBeVisible();
    await editor.getByRole("checkbox", { name: "Anket", exact: true }).check();
    await editor.getByRole("button", { name: "Diziye gönderi ekle", exact: true }).click();
    await editor
      .getByRole("textbox", { name: "Dizideki 2. gönderi", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/social-x/content-${theme}-${width}.png`,
      animations: "disabled",
    });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`X browser post deletion ${theme} ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/tests/browser/social/social.html?x-browser-delete");
    await page.evaluate((light) => {
      document.documentElement.classList.toggle("theme-light", light);
    }, theme === "light");
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await page.getByRole("button", { name: /Demo account/ }).click();
    const account = page.getByRole("dialog", { name: "Demo account" });
    await platformTask(account, /^(Manage posts|Gönderileri yönet)$/);
    await expect(account.getByRole("button", { name: "Gönderiyi sil" })).toHaveCount(0);
    await account.getByRole("button", { name: /^İşlem:/ }).click();
    await page.getByRole("option", { name: "Gönderiyi sil", exact: true }).click();
    await account.getByText("Bunun yerine bir gönderi kimliği kullanın", { exact: true }).click();
    await account.getByRole("textbox", { name: "Gönderi kimliği" }).fill("123456789");
    await page.screenshot({
      path: testInfo.outputPath("x-browser-delete-picker.png"),
      animations: "disabled",
    });
    await account.getByRole("button", { name: "İncele", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Gönderiyi sil" });
    await expect(confirm.getByText("123456789")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("x-browser-delete.png"),
      animations: "disabled",
    });
    await confirm.getByRole("button", { name: "Sil", exact: true }).click();
    await expect(account.getByText("Uygulandı", { exact: true })).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`saved email sender can be managed ${theme} ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?saved-email");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    const accounts = page.locator(".social-account-item").filter({ hasText: "E-posta" });
    const pick = async (item: string) => {
      await accounts.locator('button[aria-haspopup="menu"]').click();
      await page.getByRole("menuitem", { name: item, exact: true }).click();
    };
    await accounts.locator(".social-account-row").click();
    const editor = page.getByRole("dialog", { name: "E-posta hesabını düzenle" });
    await expect(editor.getByRole("textbox", { name: "İsim", exact: true })).toHaveValue(
      "Fixture Email",
    );
    await editor.getByRole("textbox", { name: "İsim", exact: true }).fill("Renamed Sender");
    await page.screenshot({ path: testInfo.outputPath("edit.png"), animations: "disabled" });
    await editor.getByRole("button", { name: "E-posta hesabını kaydet" }).click();
    await expect(accounts.getByText("Renamed Sender")).toBeVisible();
    expect(await requests(page, "email.accounts.save")).toEqual([
      {
        id: "fixture-email",
        name: "Renamed Sender",
        from: "sender@example.test",
        kind: "smtp",
        host: "smtp.example.test",
        port: 587,
        secure: false,
        unsubscribeUrl: "https://example.test/unsubscribe",
      },
    ]);

    await pick("Bağlantıyı test et");
    await expect(accounts.getByRole("alert")).toBeVisible();
    await pick("Bağlantıyı test et");
    await expect(accounts.getByText("Gönderici bağlantısı doğrulandı.")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("verified.png"), animations: "disabled" });

    await pick("Hesabı kaldır");
    const confirmation = page.getByRole("dialog");
    await expect(confirmation).toContainText("Renamed Sender");
    await page.screenshot({ path: testInfo.outputPath("remove.png"), animations: "disabled" });
    await confirmation.getByRole("button", { name: "İptal", exact: true }).click();
    expect(await requests(page, "email.accounts.remove")).toEqual([]);
    await pick("Hesabı kaldır");
    await confirmation.getByRole("button", { name: "Hesabı kaldır", exact: true }).click();
    await expect(accounts).toBeHidden();
    expect(await requests(page, "email.accounts.remove")).toEqual([{ accountId: "fixture-email" }]);
  });

for (const width of [800, 1280]) {
  test(`signup verification recovery at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      for (const [scene, platform, instruction] of [
        ["signup-google-expired", "YouTube", "Google kayıt oturumunun süresi doldu."],
        ["signup-google-device", "YouTube", "QR kodunu telefonunuzla tarayın"],
        ["signup-instagram-phone", "Instagram", "Instagram’da cep telefonu numaranızı girin"],
        ["signup-x-welcome", "X", "X’te karşılama adımlarını bitirin"],
      ]) {
        await page.goto(`/tests/browser/social/social.html?signup-create&${scene}`);
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        await page.getByRole("tab", { name: /^Hesaplar/ }).click();
        await openSignup(page, platform);
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "Kayıt penceresini aç" }).click();
        await expect(dialog.getByText(instruction, { exact: false })).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Kaydı durdur" })).toBeEnabled();
        await expect(dialog.locator('input[type="password"], input[type="tel"]')).toHaveCount(0);
        await page.screenshot({
          path: `temp/verification/social-platform-acceptance/${scene}-${theme}-${width}.png`,
          animations: "disabled",
        });
      }
    }
  });

  test(`signup provider warnings at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      for (const [platform, name, warning] of [
        ["x", "X", "X kayda devam edemedi."],
        ["tiktok", "TikTok", "TikTok, kayıt denemesi sınırına ulaştı."],
      ]) {
        await page.goto("/tests/browser/social/social.html?signup-create&signup-provider-warning");
        await page.evaluate(
          (light) => document.documentElement.classList.toggle("theme-light", light),
          theme === "light",
        );
        await page.getByRole("tab", { name: /^Hesaplar/ }).click();
        await openSignup(page, name);
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "Kayıt penceresini aç" }).click();
        await expect(dialog.getByText(warning, { exact: false })).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Kaydı durdur" })).toBeEnabled();
        if (platform === "tiktok")
          await expect(dialog.getByRole("button", { name: "Devam et", exact: true })).toHaveCount(
            0,
          );
        await page.screenshot({
          path: `temp/verification/social-platform-acceptance/${platform}-signup-warning-${theme}-${width}.png`,
          animations: "disabled",
        });
      }
    }
  });
}

for (const [width, variant] of [
  [1280, ""],
  [800, ""],
  [1280, "signup-limit"],
  [800, "signup-limit"],
  [1280, "signup-network-block"],
  [800, "signup-network-block"],
] as const) {
  const networkBlocked = variant === "signup-network-block";
  const state = networkBlocked ? " with network block" : variant ? " with email sign-up limit" : "";
  test(`owner-assisted signup dialog${state} at ${width}px`, async ({ page }, testInfo) => {
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/social/social.html?signup-create${variant ? `&${variant}` : ""}`,
      );
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("tab", { name: /^Hesaplar/ }).click();
      await openSignup(page, "Reddit");
      const dialog = page.getByRole("dialog");
      const close = dialog.locator("header").getByRole("button", { name: "Kapat", exact: true });
      await expect(close).toBeEnabled();
      await page.screenshot({
        path: testInfo.outputPath(`signup-start-${theme}.png`),
        animations: "disabled",
      });
      await dialog.getByRole("button", { name: "Kayıt penceresini aç" }).click();
      await expect(close).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "Kaydı durdur", exact: true })).toBeEnabled();
      await expect(dialog.locator('input[type="password"]')).toHaveCount(0);
      if (!networkBlocked) {
        await expect(dialog.getByLabel("E-posta adresi")).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`signup-fields-${theme}.png`),
          animations: "disabled",
        });
        await dialog.getByLabel("E-posta adresi").fill("studio@example.com");
        await dialog.getByRole("button", { name: "Devam et" }).click();
      }
      if (variant) {
        await expect(
          dialog.getByRole("status").filter({
            hasText: networkBlocked
              ? "Reddit, ağ güvenliği nedeniyle tarayıcı erişimini engelledi. Daha sonra tekrar deneyin."
              : "Reddit, e-postayla kayıt sınırına ulaştı. Daha sonra tekrar deneyin.",
          }),
        ).toBeVisible();
        await expect(dialog.getByText("İşleminiz bekleniyor", { exact: true })).toHaveCount(0);
        await expect(dialog.getByRole("button", { name: "Devam et", exact: true })).toHaveCount(0);
        await expect(
          dialog.getByRole("button", { name: "Kaydı durdur", exact: true }),
        ).toBeEnabled();
        await page.screenshot({
          path: `temp/verification/social-platform-acceptance/reddit-${variant}-${theme}-${width}.png`,
          animations: "disabled",
        });
        if (networkBlocked) {
          await page.emulateMedia({ reducedMotion: "reduce" });
          await page.goto(
            "/tests/browser/social/social.html?reddit-delete&reddit-browser-network-block",
          );
          await page.evaluate(
            (light) => document.documentElement.classList.toggle("theme-light", light),
            theme === "light",
          );
          await page.getByRole("tab", { name: /^Hesaplar/ }).click();
          await page.getByRole("button", { name: /Fixture Reddit/ }).click();
          await detailRow(page.getByRole("dialog"), /^Bağlantı/);
          const connection = page.getByRole("region", { name: "Bağlantı", exact: true });
          await connection.getByRole("button", { name: "Bağlantıyı kontrol et" }).click();
          await expect(connection.getByRole("alert")).toContainText("Oturum açılamadı.");
          await connection
            .getByRole("alert")
            .getByRole("button", { name: /^Ayrıntılar/ })
            .click();
          await expect(page.getByLabel("Hata ayrıntıları", { exact: true })).toContainText(
            "Reddit blocked browser access for network security. Try again later.",
          );
          await page.keyboard.press("Escape");
          const accountStatus = page
            .getByRole("dialog", { name: "Fixture Reddit" })
            .locator(".social-detail-status");
          await expect(connection.getByRole("status").filter({ hasText: "Bağlı" })).toHaveCount(0);
          await expect(accountStatus).toContainText("Bağlantı tekrar denenmeli");
          await page.screenshot({
            path: `temp/verification/social-platform-acceptance/reddit-connect-network-block-${theme}-${width}.png`,
            animations: "disabled",
          });
          await connection.getByRole("button", { name: "Bağlantıyı kontrol et" }).click();
          await expect(connection.getByRole("status").filter({ hasText: "Bağlı" })).toHaveCount(1);
          await expect(accountStatus).toContainText("Reddit · Bağlı");
          await expect(connection.getByRole("alert")).toHaveCount(0);
        }
        continue;
      }
      await expect(dialog.getByText("Doğrulama kodunu gir")).toHaveCount(1);
      await expect(
        dialog.getByText(
          "Aşağıda belirtilenleri platform penceresinde tamamlayın. Sonra burada Devam et’e tıklayın.",
        ),
      ).toBeVisible();
      await expect(dialog.getByText(/parola|koşul kabulü/i)).toHaveCount(0);
      await expect(dialog.getByLabel("E-posta adresi")).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`signup-blockers-${theme}.png`),
        animations: "disabled",
      });
      await page.evaluate(() =>
        (
          window as unknown as { socialFixtureCloseSignupWindow: () => void }
        ).socialFixtureCloseSignupWindow(),
      );
      await expect(dialog.getByRole("button", { name: "Oturum açmaya devam et" })).toBeVisible({
        timeout: 8000,
      });
      await expect(close).toBeEnabled();
      await page.screenshot({
        path: testInfo.outputPath(`signup-closed-${theme}.png`),
        animations: "disabled",
      });
      await dialog.getByRole("button", { name: "Oturum açmaya devam et" }).click();
      await expect(page.getByRole("dialog", { name: /^Reddit/ })).toBeVisible();
    }
  });
}

test("automatic audience list stays on one line with its hint", async ({ page }, testInfo) => {
  for (const theme of ["light", "dark"]) {
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/tests/browser/social/social.html?automatic-list");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("tab", { name: /^(Kişiler|People|Hedef kitle)$/ }).click();
      // Select Commenters from the toolbar list picker; the chip carries the automatic tooltip.
      const picker = page.locator('.audience-toolbar button[aria-haspopup="menu"]');
      await picker.click();
      await page.getByRole("menuitemradio", { name: "Yorum yapanlar" }).click();
      await expect(picker).toBeVisible();
      const bounds = await picker.boundingBox();
      expect(bounds!.height).toBeLessThanOrEqual(36);
      await picker.hover();
      await expect(page.getByRole("tooltip", { name: "Otomatik" })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`audience-badge-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
});

// Assertions below use the Turkish catalog, so every test starts in Turkish.
test.beforeEach(async ({ page }, testInfo) => {
  await page.addInitScript(
    (locale) => localStorage.setItem("bycoda.language", locale),
    testInfo.title.startsWith("Snapchat ") ? "en" : "tr",
  );
});

test("empty rules explain themselves once without a review button", async ({ page }, testInfo) => {
  for (const theme of ["light", "dark"]) {
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/social/social.html?rules-empty&lang=en&theme=${theme}`);
      await page.getByRole("tab", { name: "Rules", exact: true }).first().click();
      await expect(page.getByText("Nothing runs by itself yet", { exact: true })).toHaveCount(1);
      await expect(page.getByRole("button", { name: "New rule", exact: true })).toHaveCount(1);
      // With no rules there is nothing to review, so the control is absent.
      await expect(page.getByRole("button", { name: "Check these rules with AI" })).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`rules-empty-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
});

test("an account opens its levels, access and reply rules in Rules", async ({ page }) => {
  await page.goto("/tests/browser/social/social.html?rules-seeded&lang=en");
  const openAccount = async (link: RegExp) => {
    await page
      .getByRole("tab", { name: /^Accounts/ })
      .first()
      .click();
    await page.locator(".social-account-row").filter({ hasText: "Atölye Demir" }).click();
    await page.getByRole("dialog").getByRole("button", { name: link }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await openAccount(/^What AI may do/);
  await expect(page.getByRole("heading", { name: "Atölye Demir", exact: true })).toBeVisible();
  // Levels: a limit and working hours appear with "By itself".
  await page.getByRole("button", { name: /^Publish posts: / }).click();
  await page.getByRole("option", { name: "By itself", exact: true }).click();
  await expect(page.getByRole("spinbutton")).toHaveCount(1);
  await expect(page.getByRole("switch", { name: "Only during working hours" })).toBeVisible();
  // Access: one line per project, its permissions inside.
  await page.locator("summary").filter({ hasText: "Demo project" }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(6);

  await openAccount(/^Rules/);
  const rules = page.getByRole("switch");
  await expect(
    page.getByRole("switch", { name: "Atölye Demir mesajlarını yanıtla" }),
  ).toBeVisible();
  await expect(rules.and(page.getByLabel("Yorumları yanıtla"))).toHaveCount(0);
});

test("live browser controls retain readable spacing", async ({ page }, testInfo) => {
  for (const theme of ["light", "dark"]) {
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/tests/browser/social/social.html?instagram-profile");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await page.getByRole("tab", { name: /Accounts|Hesaplar/ }).click();
      await page.locator(".social-account-row").first().click();
      const dialog = page.getByRole("dialog");
      await detailRow(dialog, /^(Connection|Bağlantı)/);
      await dialog.getByRole("button", { name: /Open live view|Canlı görünümü aç/ }).click();
      const panel = dialog
        .locator("section")
        .filter({ has: page.locator("form") })
        .last();
      const form = panel.locator("form");
      await expect(form).toBeVisible();
      const buttons = form.getByRole("button");
      await expect(buttons).toHaveCount(5);
      const first = await buttons.nth(0).boundingBox();
      const second = await buttons.nth(1).boundingBox();
      expect(second!.x - (first!.x + first!.width)).toBeGreaterThanOrEqual(7);
      await page.screenshot({
        path: testInfo.outputPath(`live-browser-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
});

test("live streaming explains the destination limit at both pane widths", async ({ page }) => {
  for (const theme of ["light", "dark"]) {
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto("/tests/browser/social/social.html?live-stream");
      await page.evaluate(
        (light) => document.documentElement.classList.toggle("theme-light", light),
        theme === "light",
      );
      await sections(page)
        .getByRole("tab", { name: /^Gönderiler|^Posts/ })
        .click();
      await page.getByRole("tab", { name: /^Canlı$|^Live$/ }).click();
      for (let index = 1; index <= 6; index++) {
        await page.getByRole("checkbox", { name: new RegExp(`Fixture channel ${index}$`) }).check();
      }
      const extra = page.getByRole("checkbox", { name: /Fixture channel 7$/ });
      await expect(extra).toBeDisabled();
      await expect(page.getByText("En fazla 6 hesaba yayın yapabilirsiniz.")).toBeVisible();
      await extra.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `temp/verification/social-media-audit/live-${theme}-${width}.png`,
        animations: "disabled",
      });
      await page.getByRole("checkbox", { name: /Fixture channel 1$/ }).uncheck();
      await expect(extra).toBeEnabled();
    }
  }
});

test("the six sections render and switch by click and keyboard", async ({ page }) => {
  await openSocial(page);
  const nav = sections(page);
  await expect(nav.getByRole("tab")).toHaveText([
    "Genel bakış",
    "Gönderiler",
    /^Gelen kutusu(\d+)?$/,
    "Kişiler",
    "Kurallar",
    /^Hesaplar(\d+)?$/,
  ]);
  const overview = page.getByRole("region", { name: "Etkinlik" });
  await expect(overview).toBeVisible();

  const postViews = page.getByRole("tablist").filter({
    has: page.getByRole("tab", { name: "Takvim", exact: true }),
  });
  const screens: [RegExp, () => Locator][] = [
    [/^Gönderiler$/, () => postViews],
    [/^Gelen kutusu/, () => page.getByRole("region", { name: "Gelen kutusu" })],
    [/^Kişiler$/, () => page.getByRole("region", { name: "Kişiler" })],
    [/^Kurallar$/, () => page.getByRole("button", { name: "Yeni kural" })],
    [/^Hesaplar$|^Hesaplar\d/, () => page.getByRole("button", { name: "Hesap bağla" })],
  ];
  for (const [name, landmark] of screens) {
    await nav.getByRole("tab", { name }).click();
    await expect(nav.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
    await expect(landmark()).toBeVisible();
    // Only the selected section is visible; Overview stays mounted but hidden.
    await expect(overview).toBeHidden();
  }
  // Every section keeps the filter, the status, search and the AI chat in the same row.
  await expect(page.getByRole("button", { name: "Gönderim kapalı" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Yapay zekâya sor", exact: true })).toBeVisible();

  // Keyboard: Home, ArrowRight and End move focus and selection along the strip.
  await nav.getByRole("tab", { name: /^Hesaplar/ }).focus();
  await page.keyboard.press("Home");
  await expect(nav.getByRole("tab", { name: "Genel bakış" })).toBeFocused();
  await expect(nav.getByRole("tab", { name: "Genel bakış" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(overview).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(nav.getByRole("tab", { name: "Gönderiler" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(postViews).toBeVisible();
  await page.keyboard.press("End");
  await expect(nav.getByRole("tab", { name: /^Hesaplar/ })).toBeFocused();
  await expect(page.getByRole("button", { name: "Hesap bağla" })).toBeVisible();
});

test("overview surfaces waiting items, upcoming posts and activity without the old planner", async ({
  page,
}) => {
  await openSocial(page, "composer-multi&activity-rich&requests");
  await expect(page.getByRole("textbox", { name: "Yapay zekâya sor" })).toHaveCount(0);
  const needsYou = page.getByRole("region", { name: /Sizi bekliyor|Needs you/ });
  await expect(needsYou).toBeVisible();
  await expect(needsYou.locator("li")).toHaveCount(4);
  // Raw unknown Host error stays behind Details rather than leaking onto the row.
  await expect(needsYou).not.toContainText("The platform rejected the message.");
  await expect(page.getByRole("region", { name: /Sıradaki gönderiler|Next posts/ })).toBeVisible();

  const activity = page.getByRole("region", { name: /Etkinlik|Activity/ });
  await expect(activity).toBeVisible();
  await expect(activity.locator(".social-activity-row")).toHaveCount(5);
  await activity.getByRole("button", { name: /^(Tümünü göster|Show all)$/ }).click();

  // Filter to failed items and open Details to inspect the raw Host error.
  await activity.getByRole("radio", { name: /^(Başarısız|Failed)$/ }).click();
  await expect(activity.locator(".social-activity-row")).toHaveCount(1);
  await expect(activity).toContainText("Hi Sam, a quick follow-up on your demo request.");
  await expect(activity).not.toContainText("The platform rejected the message.");
  await activity.getByRole("button", { name: /^(Ayrıntılar|Details)/ }).click();
  await expect(page.getByLabel(/^(Hata ayrıntıları|Error details)$/)).toHaveText(
    "The platform rejected the message.",
  );
  await page.keyboard.press("Escape");

  // Back to all activity: completed AI action is undoable once.
  await activity.getByRole("radio", { name: /^(Hepsi|All)$/ }).click();
  await expect(activity.getByText(/^(Tamamlandı|Completed)$/).first()).toBeVisible();
  const draftRow = activity
    .locator(".social-activity-row")
    .filter({ hasText: "Drafted a reply to a pricing question" });
  const undoButton = draftRow.getByRole("button", { name: /^(Geri al|Undo)$/ });
  await undoButton.click();
  await expect
    .poll(() => requests(page, "ai.actions.undo"))
    .toEqual([{ actionId: "activity-ai-1" }]);
  await expect(undoButton).toHaveAttribute("aria-disabled", "true");
});

test("undo on an AI action asks the Host once and closes the undo offer", async ({ page }) => {
  await openSocial(page);
  const activity = page.getByRole("region", { name: "Etkinlik" });
  await expect(activity.getByText("Fixture draft prepared for review")).toBeVisible();
  await expect(activity).not.toContainText("fixture-ai-action");
  const undoButton = activity.getByRole("button", { name: "Geri al", exact: true });
  await undoButton.click();
  await expect(activity.getByText("Geri alındı", { exact: true })).toBeVisible();
  await expect(undoButton).toHaveAttribute("aria-disabled", "true");
  expect(await requests(page, "ai.actions.undo")).toEqual([{ actionId: "fixture-ai-action" }]);
});

test("the status control turns sending on and stops AI in one click each", async ({ page }) => {
  await openSocial(page);
  // Any section shows the worst state first; here nothing may leave the computer yet.
  await sections(page).getByRole("tab", { name: "Kişiler", exact: true }).click();
  await page.getByRole("button", { name: "Gönderim kapalı" }).click();
  // Opening the control changes nothing.
  expect(await requests(page, "execution.enable")).toEqual([]);
  expect(await requests(page, "ai.stop")).toEqual([]);
  await page.getByRole("switch", { name: "Tüm gönderimler" }).click();
  await expect
    .poll(() => requests(page, "execution.enable"))
    .toEqual([{ confirm: "ENABLE_EXTERNAL_SENDS" }]);
  await expect(page.getByRole("button", { name: "Çalışıyor" })).toBeVisible();
  await page.getByRole("switch", { name: "Yapay zekâ", exact: true }).click();
  await expect(page.getByRole("button", { name: "Yapay zekâ durduruldu" })).toBeVisible();
  expect(await requests(page, "ai.stop")).toHaveLength(1);
});

test("a new post states why it cannot be saved or published yet", async ({ page }) => {
  await openSocial(page, "composer-multi");
  await page.getByRole("button", { name: "Çalışıyor" }).click();
  await page.getByRole("switch", { name: "Tüm gönderimler" }).click();
  await expect.poll(async () => (await requests(page, "execution.stop")).length).toBe(1);
  await page.keyboard.press("Escape");
  await sections(page).getByRole("tab", { name: "Gönderiler" }).click();
  await page.getByRole("button", { name: "Yeni gönderi" }).click();
  const editor = page.getByRole("dialog", { name: "Yeni gönderi" });
  await editor.getByRole("textbox", { name: "Gönderi", exact: true }).fill("Launch day post");
  await expect(editor.getByRole("button", { name: "Taslağı kaydet" })).toBeDisabled();
  await expect(editor.getByRole("button", { name: "Yayımla" })).toBeDisabled();
  // One reason at a time, and its button leads to the answer.
  await expect(editor.getByText("En az bir hesap seçin.")).toBeVisible();
  await editor.getByRole("button", { name: "Göster", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Hesaplar" });
  await picker.getByRole("checkbox").first().check();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  // A draft can be saved while sending is off; publishing offers the switch in place.
  await expect(editor.getByRole("button", { name: "Taslağı kaydet" })).toBeEnabled();
  await expect(editor.getByRole("button", { name: "Yayımla" })).toBeDisabled();
  await editor.getByRole("button", { name: /^(Gönderimi aç|Turn on sending)$/ }).click();
  await expect
    .poll(() => requests(page, "execution.stop"))
    .toEqual([{ stopped: true }, { stopped: false }]);
  await expect(editor.getByRole("button", { name: "Yayımla" })).toBeEnabled();
  expect(await requests(page, "campaigns.create")).toEqual([]);
});

/** The filled publishing fixture in English, on a Wednesday so the week holds past and later days. */
async function openPublishing(page: Page) {
  // The whole week fits: a page that scrolls during a drag puts another post under the pointer.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.clock.setFixedTime(new Date(2026, 11, 23, 10, 30));
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html?publishing");
  await page.getByRole("tab", { name: "Posts", exact: true }).click();
  const day = (index: number) => page.locator(".content-day").nth(index);
  const post = (index: number) =>
    day(index).locator(".content-chip-host").filter({ hasText: "Friday tip" });
  await expect(post(4)).toBeVisible();
  // The plan and the offline notice arrive after the posts and move them down.
  await expect(page.locator(".content-chip-host").filter({ hasText: "Paused" })).toBeVisible();
  await expect(page.getByText(/go out only while this computer is on/)).toBeVisible();
  return { day, post };
}

async function captureApproval(page: Page, name: string) {
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.screenshot({
      path: `temp/verification/2026-12-28-social-ux/after/content/round4/${name}-${theme}.png`,
      animations: "disabled",
    });
  }
}
test("approval shows the exact YouTube banner and channel clears", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html?youtube-management&youtube-banner-review");
  await page
    .getByRole("button", { name: /Review.*YouTube fixture/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "YouTube fixture" });
  await expect(
    dialog.getByRole("term").filter({ hasText: "Remove channel description" }),
  ).toBeVisible();
  await expect(dialog.getByRole("term").filter({ hasText: "Remove all keywords" })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Banner" })).toBeVisible();
  await expect(dialog).not.toContainText("winter-banner");
  const approve = dialog.getByRole("button", { name: "Approve YouTube operation" });
  await expect(approve).toBeEnabled();
  await captureApproval(page, "youtube-banner");
  await approve.click();
  await expect
    .poll(() => requests(page, "youtube.operation.approve"))
    .toEqual([{ accountId: "youtube-api", id: "owner-banner", confirm: true }]);
});
test("approval of large video requires an explicit file check", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 11, 23, 10, 30));
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html?publishing&held-review&large-video");
  await page.getByRole("tab", { name: "Posts", exact: true }).click();
  await page.locator(".content-entry").filter({ hasText: "Winter release" }).first().click();
  const detail = page.locator(".content-inspector");
  const approve = detail.getByRole("button", { name: "Approve for 4 accounts" });
  await detail.getByRole("button", { name: "Open file", exact: true }).click();
  const check = detail.getByRole("checkbox", { name: "I checked this file" });
  await expect(check).toBeVisible();
  await expect(approve).toBeDisabled();
  await approve.scrollIntoViewIfNeeded();
  await captureApproval(page, "large-video");
  await check.check();
  await expect(approve).toBeEnabled();
  expect(await requests(page, "campaigns.approveReviewed")).toEqual([]);
});
test("held post review shows all accounts before approval and restores keyboard focus", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 10, 30));
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html?publishing&held-review");
  await page.getByRole("tab", { name: "Posts", exact: true }).click();
  const entry = page.locator(".content-entry").filter({ hasText: "Winter release" }).first();
  await entry.press("Enter");
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(entry).toBeFocused();
  await entry.press("Enter");
  const approve = page.getByRole("button", { name: "Approve for 4 accounts" });
  await expect(approve).toBeVisible();
  await expect(page.getByText("Which color should we bring back next?")).toBeVisible();
  await expect(
    page.locator(".content-inspector").getByText(/Read how the team chose/),
  ).toBeVisible();
  await expect(
    page.locator(".content-inspector").getByText("https://demo.test/winter", { exact: true }),
  ).toBeVisible();
  const detail = page.locator(".content-inspector");
  for (const text of [
    "r/Design",
    "Behind the winter palette",
    "Meet the makers",
    "Unlisted",
    "Comments on, duet and stitch off",
    "Not made for kids",
    "winteratelier",
    "craftstudio",
    "309201",
    "Public",
  ])
    await expect(detail).toContainText(text);
  await expect(detail).not.toContainText(/instagram-1|Visibility ·|Preview unavailable/);
  const technical = detail.locator("details").filter({ hasText: "Technical details" });
  await expect(technical).toHaveCount(2);
  await expect(detail.getByText("Media type", { exact: true })).toBeHidden();
  await technical.nth(1).locator("summary").click();
  await expect(detail.getByText("Media type", { exact: true })).toBeVisible();
  await technical.nth(1).locator("summary").click();
  await expect(detail.getByText("Media type", { exact: true })).toBeHidden();
  await expect(approve).toBeDisabled();
  expect(await requests(page, "campaigns.approveReviewed")).toEqual([]);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await detail.evaluate((el) => {
        el.scrollTop = 0;
      });
      expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const base = `temp/verification/2026-12-28-social-ux/after/content/approval-final/${theme}-${width}`;
      await page.screenshot({ path: base + ".png" });
      await approve.scrollIntoViewIfNeeded();
      await page.screenshot({ path: base + "-end.png" });
    }
  }
  await detail.getByRole("button", { name: "Open file", exact: true }).click();
  await expect(detail).toContainText("File opened.");
  expect(await requests(page, "programs.media-preview")).toContainEqual({
    campaignId: "held",
    uploadId: "held-film",
    version: "clip1",
    offset: 0,
  });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByText("Post approved.", { exact: true })).toBeVisible();
  expect(await requests(page, "campaigns.approveReviewed")).toEqual([
    { id: "held", expectedRevision: 7 },
  ]);
});

test("dragging a queued post to another day moves it and keeps its time", async ({ page }) => {
  const { day, post } = await openPublishing(page);
  await post(4).dragTo(day(6));
  await expect(post(6)).toBeVisible();
  await expect(post(4)).toHaveCount(0);
  await expect(page.getByText(/^Moved to/)).toBeVisible();
  expect(await requests(page, "campaigns.reschedule")).toEqual([
    expect.objectContaining({
      campaignId: "post-single",
      scheduledAt: new Date(2026, 11, 27, 9, 0).getTime(),
    }),
  ]);
});

test("the same move works from the post's menu with the keyboard only", async ({ page }) => {
  const { post } = await openPublishing(page);
  await post(4).locator(".content-entry").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^Actions for Friday tip/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Change time" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const time = page.getByRole("button", { name: "Publish time" });
  await expect(time).toBeFocused();
  await page.keyboard.press("Enter");
  const typed = page.getByRole("textbox", { name: "Date and time" });
  await typed.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("12/27/2026 09:00");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Apply" }).press("Enter");
  await page
    .getByRole("dialog", { name: "Change time" })
    .getByRole("button", { name: "Change time" })
    .press("Enter");
  await expect(post(6)).toBeVisible();
  await expect(post(4)).toHaveCount(0);
  expect(await requests(page, "campaigns.reschedule")).toEqual([
    expect.objectContaining({
      campaignId: "post-single",
      scheduledAt: new Date(2026, 11, 27, 9, 0).getTime(),
    }),
  ]);
});

test("repeating post reviews the project access before granting it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html?composer-multi&programs&repeat-access");
  await page.getByRole("tab", { name: "Rules", exact: true }).click();
  await page.getByRole("button", { name: "New rule" }).first().click();
  await page.getByRole("button", { name: /^Repeat a post/ }).click();
  const editor = page.getByRole("dialog", { name: /^(New post|Edit repeating post)$/ });
  await platformEditorAccount(page, /Facebook/);
  await editor.getByRole("textbox", { name: "Post", exact: true }).fill("Weekly tip");
  const submit = editor.getByRole("button", { name: "Save and turn on" });
  await submit.click();
  const confirm = page.getByRole("button", { name: "Allow and turn on" });
  await expect(confirm).toBeVisible();
  await expect(
    page.getByText(/Demo project may also use Studio Facebook Page to: Prepare drafts, Publish/),
  ).toBeVisible();
  await expect(
    page.getByText("The project keeps this access when the repeating post is off."),
  ).toBeVisible();
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.screenshot({
      path: `temp/verification/2026-12-28-social-ux/after/content/round6/repeat-access-${theme}.png`,
      animations: "disabled",
    });
  }
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(editor.getByRole("textbox", { name: "Post", exact: true })).toHaveValue(
    "Weekly tip",
  );
  expect(await requests(page, "programs.activate")).toEqual([]);
  expect(await requests(page, "programs.approve")).toEqual([]);
  await submit.click();
  await confirm.click();
  await expect(editor).toBeHidden();
  expect(await requests(page, "programs.activate")).toEqual([
    {
      id: "fixture-program",
      expectedRevision: 2,
      expectedOccurrenceId: "fixture-program:0",
      expectedOccurrenceRevision: 2,
      confirm: true,
      access: [{ accountId: "multi-facebook", projectId: "demo", add: ["draft", "publish"] }],
    },
  ]);
});

test("a repeating post starts from Rules and is edited there as the same post", async ({
  page,
}) => {
  await openSocial(page, "composer-multi&programs");
  const rules = sections(page).getByRole("tab", { name: "Kurallar" });
  await rules.click();
  await page.getByRole("button", { name: "Yeni kural" }).first().click();
  await page.getByRole("button", { name: /^(Repeat a post|Gönderi tekrarlama)/ }).click();
  const created = page.getByRole("dialog", { name: "Yeni gönderi" });
  await expect(created.getByRole("radio", { name: "Tekrar" })).toBeChecked();
  await platformEditorAccount(page, /Facebook/);
  await created.getByRole("textbox", { name: "Gönderi", exact: true }).fill("Weekly tip");
  const saveOff = { name: /^(Save turned off|Kapalı kaydet)$/ };
  await created.getByRole("button", saveOff).click();
  await expect(created).toBeHidden();
  await page.keyboard.press("Escape");

  await rules.click();
  await page
    .getByRole("button", { name: /Weekly tip/ })
    .first()
    .click();
  await page
    .getByRole("dialog", { name: "Weekly tip" })
    .getByRole("button", { name: "Düzenle", exact: true })
    .click();
  const edited = page.getByRole("dialog", {
    name: /^(Edit repeating post|Tekrarlanan gönderiyi düzenle)$/,
  });
  const text = edited.getByRole("textbox", { name: "Gönderi", exact: true });
  await expect(text).toHaveValue("Weekly tip");
  await text.fill("Weekly tip, improved");
  await edited.getByRole("button", saveOff).click();
  await expect(edited).toBeHidden();
  const saves = await requests(page, "programs.configure");
  expect(saves).toHaveLength(2);
  expect(saves[1]).toMatchObject({
    id: "fixture-program",
    expectedRevision: 1,
    config: { brief: { description: "Weekly tip, improved" } },
  });
  // Turned off, the Host still holds the exact post, and nobody approved it.
  const stored = await requests(page, "programs.edit");
  expect(stored).toHaveLength(2);
  expect(stored[1]).toMatchObject({ variant: { text: "Weekly tip, improved" } });
  expect(await requests(page, "programs.approve")).toEqual([]);
  expect(await requests(page, "programs.activate")).toEqual([]);
});

test("an account's own text stays when the shared text changes later", async ({ page }) => {
  await openPublishing(page);
  await page.getByRole("button", { name: "New post", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New post" });
  // A new post starts with the account of the newest one, the Facebook page.
  await platformEditorAccount(page, /^Demo Labs$/);
  const text = editor.getByRole("textbox", { name: "Post", exact: true });
  await editor.getByRole("tab", { name: "All", exact: true }).click();
  await text.fill("Shared text");
  await editor.getByRole("tab", { name: /^Demo Labs$/ }).click();
  await editor.getByRole("button", { name: "Write its own text" }).click();
  await text.fill("Only for X");
  await editor.getByRole("tab", { name: "All", exact: true }).click();
  await expect(text).toHaveValue("Shared text");
  await text.fill("Shared text, second version");
  await editor.getByRole("tab", { name: /^Demo Labs Own text$/ }).click();
  await expect(text).toHaveValue("Only for X");
  await editor.getByRole("button", { name: "Save draft" }).click();
  await expect(editor).toBeHidden();
  expect(await requests(page, "campaigns.create")).toEqual([
    expect.objectContaining({
      variants: [
        expect.objectContaining({ accountId: "p-facebook", text: "Shared text, second version" }),
        expect.objectContaining({ accountId: "p-x", text: "Only for X" }),
      ],
    }),
  ]);
});

test("a new audience list is created by name and selected in the list picker", async ({ page }) => {
  await page.goto("/tests/browser/social/social.html?extra-seeded");
  await sections(page)
    .getByRole("tab", { name: /^(Kişiler|People|Hedef kitle)$/ })
    .click();
  await page.locator('.audience-toolbar button[aria-haspopup="menu"]').click();
  await page.getByRole("menuitem", { name: "Yeni liste…" }).click();
  const dialog = page.getByRole("dialog", { name: "Yeni liste" });
  const create = dialog.getByRole("button", { name: "Liste oluştur" });
  await expect(create).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Liste adı" }).fill("Launch followers");
  await create.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Launch followers" })).toBeVisible();
  expect(await requests(page, "lists.save")).toEqual([
    { name: "Launch followers", kind: "static", projectIds: ["demo"] },
  ]);
});

test("inbox auto-refresh follows the Host setting after the owner turns it on", async ({
  page,
}) => {
  await openSocial(page);
  await sections(page).getByRole("tab", { name: "Gelen kutusu" }).click();
  const inbox = page.getByRole("region", { name: "Gelen kutusu" });
  await expect(
    inbox.getByText("Yeni konuşmaları kontrol etmek için bir hesap bağlayın."),
  ).toBeVisible();
  const options = inbox.getByRole("button", { name: /Inbox options|Gelen kutusu seçenekleri/ });
  await options.click();
  const autoRefresh = page.getByRole("menuitemcheckbox", { name: "Otomatik yenileme" });
  await expect(autoRefresh).not.toBeChecked();
  await autoRefresh.click();
  await options.click();
  await expect(autoRefresh).toBeChecked();
  expect(await requests(page, "inbox.settings")).toEqual([{ autoRefresh: true }]);
});

test("account detail offers the sign-in and lists what a disconnected account cannot do", async ({
  page,
}) => {
  await openSocial(page);
  await sections(page)
    .getByRole("tab", { name: /^Hesaplar/ })
    .click();
  await page.getByRole("button", { name: /^X Demo account/ }).click();
  const detail = page.getByRole("dialog", { name: "Demo account" });
  // The sign-in leads the detail; what the platform allows waits under Connection.
  await expect(detail.getByRole("button", { name: "Oturum aç", exact: true })).toBeVisible();
  await detailRow(detail, /^Bağlantı/);
  await detail.locator("summary").filter({ hasText: "Platformun izin verdikleri" }).click();
  await detail.locator("summary").filter({ hasText: "İzin gerekli" }).click();
  const capabilities = detail.getByRole("list", { name: "Bu hesabın yapabilecekleri" });
  // The "Permission needed" group names the state once; each row only carries its unavailable mark.
  const publishRow = capabilities.getByRole("listitem").filter({ hasText: "Yayımlama" });
  await expect(publishRow).toHaveAttribute("data-available", "false");
  await expect(publishRow.getByRole("img", { name: "Kullanılamıyor" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
});

test("the composer lists attached images and video, moves descriptions with images and removes individual files", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/browser/social/social.html?x-media=1");
  const pickFiles = async () => {
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Ekle", exact: true }).click();
    await page.getByRole("menuitem", { name: /^(From this computer|Bu bilgisayardan)…$/ }).click();
    return picker;
  };
  await (
    await pickFiles()
  ).setFiles([
    {
      name: "one.png",
      mimeType: "image/png",
      buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    },
    {
      name: "two.png",
      mimeType: "image/png",
      buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    },
  ]);
  const attached = page.getByRole("list", { name: "Ekler" });
  const status = page.getByRole("status", { name: "Eklerin türleri" });
  await expect(status).toHaveText("image,image");
  const firstImage = attached.getByRole("button", { name: "one.png", exact: true });
  const secondImage = attached.getByRole("button", { name: "two.png", exact: true });
  const description = page.getByRole("textbox", { name: "Alternatif metin" });
  const firstAttachment = attached.getByRole("button").first();
  await expect(firstAttachment).toHaveAccessibleName("one.png");
  await expect(firstImage).toBeVisible();
  await expect(secondImage).toBeVisible();
  const firstBox = await firstImage.boundingBox();
  const secondBox = await secondImage.boundingBox();
  expect(secondBox!.x).toBeGreaterThan(firstBox!.x);
  expect(secondBox!.y).toBe(firstBox!.y);
  await secondImage.click();
  await description.fill("A blue balloon above the park.");
  await page.getByRole("menuitem", { name: "Sola taşı", exact: true }).click();
  await expect(firstAttachment).toHaveAccessibleName("two.png");
  await firstImage.click();
  await expect(description).toHaveValue("");
  await page.keyboard.press("Escape");
  await secondImage.click();
  await expect(description).toHaveValue("A blue balloon above the park.");
  await page.getByRole("menuitem", { name: "Sağa taşı", exact: true }).click();
  await expect(firstAttachment).toHaveAccessibleName("one.png");
  // Mixed files are validated when publishing.
  await (
    await pickFiles()
  ).setFiles({
    name: "demo.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109]),
  });
  await expect(attached.getByRole("button", { name: "demo.mp4" })).toBeVisible();
  await expect(status).toHaveText("image,image,video");
  for (const theme of ["dark", "light"]) {
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    for (const width of [390, 1024]) {
      await page.setViewportSize({ width, height: 750 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: testInfo.outputPath(`x-media-${theme}-${width}.png`) });
    }
  }
  // Each file has its own menu; nothing removes the batch at once.
  const remove = async (name: string) => {
    await attached.getByRole("button", { name }).click();
    await page.getByRole("menuitem", { name: "Kaldır", exact: true }).click();
  };
  await remove("one.png");
  await expect(firstImage).toHaveCount(0);
  await expect(status).toHaveText("image,video");
  await secondImage.click();
  await expect(description).toHaveValue("A blue balloon above the park.");
  await page.keyboard.press("Escape");
  await remove("two.png");
  await expect(status).toHaveText("video");
  await remove("demo.mp4");
  await expect(status).toBeEmpty();
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`content list final controls ${theme} ${width}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?extra-seeded");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByText("Liste", { exact: true }).click();
    const list = page.locator(".content-list");
    await expect(list.getByText("Demo duyuru", { exact: true })).toBeVisible();
    await expect(list.locator(".content-rows").filter({ hasText: "Demo duyuru" })).toHaveCSS(
      "border-top-width",
      "1px",
    );
    await page.screenshot({
      path: `temp/verification/goal-content-list/list-${theme}-${width}.png`,
      animations: "disabled",
    });
    await list.getByRole("button", { name: /Tüm durumlar/ }).click();
    await expect(page.getByRole("option", { name: "İptal edildi", exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: "İnceleme gerekli", exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/goal-content-list/options-${theme}-${width}.png`,
      animations: "disabled",
    });
    await page.getByRole("option", { name: "İptal edildi", exact: true }).click();
    await expect(list.getByText("Demo duyuru", { exact: true })).toHaveCount(0);
    const clear = list.getByRole("button", { name: "Filtreleri temizle", exact: true }).first();
    await expect(clear).toBeVisible();
    await page.screenshot({
      path: `temp/verification/goal-content-list/filtered-${theme}-${width}.png`,
      animations: "disabled",
    });
    await clear.focus();
    await page.keyboard.press("Enter");
    await expect(list.getByText("Demo duyuru", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social remaining account callers ${theme} ${width}`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/social/social.html?browser-monitor");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await page.getByRole("tab", { name: /^Hesaplar/ }).click();
    const folder = "temp/verification/social-account-callers";
    mkdirSync(folder, { recursive: true });
    const capture = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${folder}/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    };
    await expect(page.locator(".social-account-row")).toHaveCount(1);
    await capture("accounts");
    await page.locator(".social-account-row").click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await detailRow(sheet, /^Paylaşım saatleri/);
    await expect(sheet.getByRole("region", { name: "Paylaşım saatleri" })).toBeVisible();
    await capture("posting-times");
    await detailRow(sheet, /^Paylaşım saatleri/);
    await detailRow(sheet, /^Bağlantı/);
    const browser = sheet.getByRole("region", { name: "Tarayıcı", exact: true });
    await browser.scrollIntoViewIfNeeded();
    await expect(browser.getByRole("switch")).toHaveCount(2);
    await capture("connection");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.getByRole("button", { name: "Hesap bağla", exact: true }).click();
    const connect = page.getByRole("dialog");
    await expect(connect.getByRole("button", { name: "Facebook", exact: true })).toBeVisible();
    await capture("connect-account");
    await connect.getByRole("button", { name: /^(Email sender|E-posta gönderici)$/ }).click();
    const email = page.getByRole("dialog");
    await email.getByRole("textbox", { name: "İsim", exact: true }).fill("Unsent email draft");
    await email
      .getByRole("textbox", { name: "Gönderen adresi", exact: true })
      .fill("fixture@example.test");
    await capture("email-account");
    await email.getByRole("textbox").last().scrollIntoViewIfNeeded();
    await capture("email-account-bottom");
    await email.getByRole("button", { name: "İptal", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("button", { name: "Yeni gönderi", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Yeni gönderi", exact: true })).toBeVisible();
    await capture("content-editor-current");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const action of [
      "accounts.create",
      "accounts.assistantGrant",
      "accounts.grants",
      "autonomy.set",
      "execution.enable",
      "jobs.create",
    ])
      expect(await requests(page, action)).toEqual([]);
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social project account requests ${theme} ${width}`, async ({ page }) => {
    const shot = (name: string) =>
      page.screenshot({
        path: `temp/verification/2026-11-15-social-account-requests/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/social/social.html?requests");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    const rows = page.locator(".overview-needs-list > li").filter({ hasText: "Demo project" });
    await expect(rows).toHaveCount(2);
    await expect(rows.getByText("Demo project")).toHaveCount(2);
    await shot("waiting");
    await rows.first().getByRole("button", { name: "Hesap oluştur", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot("approve-create");
    expect(await requests(page, "accounts.requests.approve")).toEqual([
      { id: "request-linkedin", mode: "create" },
    ]);
    // The approved account is reused: the dialog never creates a second record.
    expect(await requests(page, "accounts.create")).toEqual([]);
    // Approving opens the signup window at once; leaving cancels it and opens the new account.
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Kaydı durdur", exact: true })
      .click();
    await expect(page.getByRole("tab", { name: /^Hesaplar/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await shot("account-opened");
    await page.keyboard.press("Escape");
    await sections(page).getByRole("tab", { name: "Genel bakış", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole("button", { name: "Zaten bir hesabım var", exact: true }).click();
    await expect(page.getByRole("tab", { name: /^Hesaplar/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await requests(page, "accounts.requests.approve")).toEqual([
      { id: "request-linkedin", mode: "create" },
      { id: "request-x", mode: "signin" },
    ]);
    await shot("approve-signin");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`social control room surfaces ${theme} ${width}`, async ({ page }) => {
    mkdirSync("temp/verification/social-control-room", { recursive: true });
    const shot = (name: string) =>
      page.screenshot({
        path: `temp/verification/social-control-room/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    await page.setViewportSize({ width, height: 920 });
    await page.goto("/tests/browser/social/social.html");
    await page.evaluate(
      (light) => document.documentElement.classList.toggle("theme-light", light),
      theme === "light",
    );
    await expect(
      sections(page).getByRole("tab", { name: "Genel bakış", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(/Hesaplar|Accounts/).first()).toBeVisible();
    await shot("overview");

    // Quick jump (Cmd/Ctrl+K)
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot("quick-jump");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Posts > Calendar: the only account is disconnected, so the way back is reconnecting it.
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await expect(page.getByRole("button", { name: "Yeniden bağlan", exact: true })).toBeVisible();
    await shot("posts");

    // Inbox and the independent Rules screen
    await sections(page)
      .getByRole("tab", { name: /^Gelen kutusu/i })
      .click();
    await expect(page.getByRole("region", { name: "Gelen kutusu" })).toBeVisible();
    await shot("inbox");
    await sections(page)
      .getByRole("tab", { name: /Kurallar|Rules/ })
      .click();
    await expect(page.getByRole("button", { name: /Yeni kural|New rule/ })).toBeVisible();
    await shot("rules");

    // Posts > Results
    await sections(page).getByRole("tab", { name: "Gönderiler", exact: true }).click();
    await page.getByRole("tab", { name: "Sonuçlar", exact: true }).click();
    await expect(page.getByText("Henüz analiz verisi yok", { exact: true })).toBeVisible();
    await shot("analytics");

    // Accounts
    await sections(page)
      .getByRole("tab", { name: /^Hesaplar/ })
      .click();
    await expect(page.getByRole("button", { name: /Hesap bağla|Connect account/ })).toBeVisible();
    await shot("accounts");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`Rules makes, switches and explains rules in one list ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/social/social.html?rules-seeded&lang=en&theme=${theme === "light" ? "light" : "dark"}`,
    );
    await page.getByRole("tab", { name: "Rules", exact: true }).first().click();

    // A rule for every message, written by AI, in four clicks.
    await page.getByRole("button", { name: "New rule", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /^Answer people/ }).click();
    await dialog.getByRole("button", { name: "Save and turn on", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const made = page.getByRole("switch", { name: "Answer messages on Atölye Demir", exact: true });
    await expect(made).toBeChecked();
    await made.click();
    await expect(made).not.toBeChecked();

    // A rule that is on but does nothing says why, beside the one button that solves it.
    const idle = page.getByRole("listitem").filter({ hasText: "Takipçileri topla" });
    await expect(idle.getByText("A rule cannot collect these people.")).toBeVisible();
    await expect(idle.getByRole("button", { name: /^Find people/ })).toBeVisible();

    // Another list for a series with people in it says what happens to them before it is saved.
    const openSeries = async () => {
      await page
        .getByRole("button", { name: "Actions for Yeni müşteri karşılama", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    };
    await openSeries();
    await dialog.getByRole("button", { name: /^Send to/ }).click();
    // The way a saved message is sent has its name even when the account cannot do it any more.
    await expect(dialog.getByText("Direct message", { exact: true }).first()).toBeVisible();
    await page.getByRole("option", { name: /^Fuar ziyaretçileri/ }).click();
    await expect(dialog.getByText("3 people stop getting this series.")).toBeVisible();
    // Closing keeps the change until the person drops it.
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await openSeries();
    await expect(dialog.getByText("You did not save this last time.")).toBeVisible();
    await dialog.getByRole("button", { name: "Start over", exact: true }).click();
    await expect(dialog.getByText("3 people stop getting this series.")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    // The switches of all rows share one column, with or without a row menu.
    const ends = await page
      .getByRole("listitem")
      .getByRole("switch")
      .evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().right)));
    expect(new Set(ends).size).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

  test(`What AI may do changes every account at once ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/social/social.html?rules-seeded&lang=en&theme=${theme === "light" ? "light" : "dark"}`,
    );
    await page.getByRole("tab", { name: "Rules", exact: true }).first().click();
    await page.getByRole("tab", { name: "What AI may do", exact: true }).click();
    const level = page.getByRole("button", { name: /^Publish posts: / });
    await expect(level).toHaveAccessibleName("Publish posts: Mixed");
    await expect(page.getByRole("spinbutton")).toHaveCount(0);
    await level.click();
    await page.getByRole("option", { name: "By itself", exact: true }).click();
    await expect(level).toHaveAccessibleName("Publish posts: By itself");
    await expect(page.getByText("Saved. Its project may now do this on Mavi Kahve.")).toBeVisible();
    await expect(page.getByLabel("Publish posts: most a day")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

  test(`What AI may do asks which project gets the access ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/social/social.html?rules-seeded&two-projects&lang=en&theme=${theme === "light" ? "light" : "dark"}`,
    );
    await page.getByRole("tab", { name: "Rules", exact: true }).first().click();
    await page.getByRole("tab", { name: "What AI may do", exact: true }).click();
    const level = page.getByRole("button", { name: /^Publish posts: / });
    await level.click();
    await page.getByRole("option", { name: "By itself", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Publish posts: By itself" });
    const choices = dialog.getByRole("group", {
      name: "Which projects may do this on Mavi Kahve?",
    });
    await expect(choices.getByText("Adds: Prepare drafts, Publish")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    // Leaving the choice leaves everything as it was.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(level).toHaveAccessibleName("Publish posts: Mixed");
    await level.click();
    await page.getByRole("option", { name: "By itself", exact: true }).click();
    await choices.getByRole("checkbox", { name: /^Demo project/ }).check();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(level).toHaveAccessibleName("Publish posts: By itself");
    await expect(page.getByText("Saved. Its project may now do this on Mavi Kahve.")).toBeVisible();
  });
}

test("Posts > Library switches between Media, Clips, Signatures and Account sets with Google AI collapsed", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html?publishing");
  await page
    .getByRole("tablist", { name: "Social sections" })
    .getByRole("tab", { name: "Posts", exact: true })
    .click();
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  await expect(page.getByText("launch-poster.png")).toBeVisible();
  await expect(page.getByText("Google AI", { exact: true })).toBeVisible();

  await page.getByRole("radio", { name: "Clips", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create clips", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open in Media", exact: true })).toBeVisible();

  await page.getByRole("radio", { name: "Signatures", exact: true }).click();
  await expect(page.getByText("Kurumsal imza")).toBeVisible();

  await page.getByRole("radio", { name: "Account sets", exact: true }).click();
  await expect(page.getByText("Launch: all channels")).toBeVisible();
});

test("Rules > What AI may do saves the AI model and character limits and keeps them after reopening", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
  await page.goto("/tests/browser/social/social.html");
  await page
    .getByRole("tablist", { name: "Social sections" })
    .getByRole("tab", { name: "Rules", exact: true })
    .click();
  const rulesTabs = page.getByRole("tablist", { name: "Rules", exact: true });
  await rulesTabs.getByRole("tab", { name: "What AI may do", exact: true }).click();

  const aiModel = page.getByRole("region", { name: "AI model", exact: true });
  await aiModel.getByRole("button", { name: "Choose a model", exact: true }).click();
  const modelDialog = page.getByRole("dialog", { name: "Model and settings", exact: true });
  await modelDialog.getByRole("option").first().click();
  await page.keyboard.press("Escape");
  await expect(modelDialog).toBeHidden();
  await expect.poll(() => requests(page, "policy.saveReviewed")).toHaveLength(1);
  const chosenModel = (await aiModel.locator("[data-model-trigger-name]").textContent())?.trim();
  expect(chosenModel?.length).toBeGreaterThan(0);

  const limitsSummary = aiModel
    .locator("summary")
    .filter({ hasText: "Platform models & text limits" });
  await limitsSummary.click();
  await aiModel.getByLabel("Post length", { exact: true }).fill("280");
  await aiModel.getByLabel("Comment length", { exact: true }).fill("140");
  await aiModel.getByRole("button", { name: "Save limits", exact: true }).click();
  await expect.poll(() => requests(page, "policy.saveReviewed")).toHaveLength(2);
  await expect(limitsSummary).toContainText("Post 280, Comment 140");

  // Unmount and reopen What AI may do; both saved settings persist from the Host snapshot.
  await rulesTabs.getByRole("tab", { name: "Rules", exact: true }).click();
  await rulesTabs.getByRole("tab", { name: "What AI may do", exact: true }).click();
  await expect(aiModel.locator("[data-model-trigger-name]")).toHaveText(chosenModel!);
  await expect(limitsSummary).toContainText("Post 280, Comment 140");
  await limitsSummary.click();
  await expect(aiModel.getByLabel("Post length", { exact: true })).toHaveValue("280");
  await expect(aiModel.getByLabel("Comment length", { exact: true })).toHaveValue("140");
});

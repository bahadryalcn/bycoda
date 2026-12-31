import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

const OUT = "temp/verification/overnight-settings/account";

/** The settings pane that holds the Account screen. */
const pane = (page: Page) => page.locator("main");

async function shot(page: Page, name: string, theme: string, width: number) {
  mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(150);
  // The settings pane scrolls inside the window: grow the window to the pane's full content.
  const hidden = await page.evaluate(() =>
    Math.max(
      0,
      ...[...document.querySelectorAll<HTMLElement>("main *")]
        .filter((node) => /auto|scroll/.test(getComputedStyle(node).overflowY))
        .map((node) => node.scrollHeight - node.clientHeight),
    ),
  );
  const restore = page.viewportSize()!;
  if (hidden > 0) {
    await page.setViewportSize({ width, height: Math.min(restore.height + hidden, 6000) });
    await page.waitForTimeout(150);
  }
  await page.screenshot({ path: `${OUT}/${name}-${theme}-${width}.png` });
  if (hidden > 0) await page.setViewportSize(restore);
}

/** Rows never overflow the pane horizontally. */
async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await pane(page).evaluate((root) => {
    const limit = root.getBoundingClientRect().right + 1;
    return [...root.querySelectorAll<HTMLElement>("*")]
      .filter((node) => node.getClientRects().length > 0)
      .filter((node) => node.getBoundingClientRect().right > limit)
      .map((node) => `${node.tagName}.${node.className}`.slice(0, 80))
      .slice(0, 5);
  });
  expect(overflow).toEqual([]);
}

const MATRIX = (["dark", "light"] as const).flatMap((theme) =>
  [1280, 800].map((width) => ({ theme, width })),
);

test.describe("account behavior", () => {
  const signedIn = "/tests/browser/settings/settings.html?section=account&account=signedIn&lang=en";
  const openTab = (page: Page, name: string) =>
    page.getByRole("tablist", { name: "Account" }).getByRole("tab", { name, exact: true }).click();

  test("an unsent support request survives leaving Settings", async ({ page }) => {
    await page.goto(signedIn);
    await openTab(page, "Support");
    await page.getByRole("textbox", { name: "Subject" }).fill("Sync stuck");
    await page.getByRole("textbox", { name: "Message" }).fill("It never finishes.");
    await page.getByRole("tab", { name: "General", exact: true }).click();
    await page.getByRole("button", { name: "Account: Mock User", exact: true }).click();
    await openTab(page, "Support");
    await expect(page.getByRole("textbox", { name: "Subject" })).toHaveValue("Sync stuck");
    await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("It never finishes.");
  });

  test("data sharing is linked, not repeated", async ({ page }) => {
    await page.goto(signedIn);
    await openTab(page, "Privacy & data");
    await expect(page.getByText("Share anonymous token totals", { exact: true })).toHaveCount(0);
    // The app shell owns the navigation; the page only asks for the sharing rows.
    const opened = page.evaluate(
      () =>
        new Promise((resolve) =>
          window.addEventListener(
            "bycoda:open-settings",
            (event) => resolve((event as CustomEvent).detail),
            { once: true },
          ),
        ),
    );
    await page.getByRole("button", { name: "Manage data sharing", exact: true }).click();
    expect(await opened).toEqual({ section: "groupLock", anchor: "anonymous-token-totals" });
  });

  test("a missing display name never exposes the address", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto(`${signedIn}&accountName=empty`);
    await expect(page.getByRole("heading", { name: "Account", exact: true }).first()).toBeVisible();
    const row = page.getByRole("button", { name: "Account", exact: true });
    await row.hover();
    await expect(row).not.toContainText("@");
    await expect(page.getByRole("tooltip").filter({ hasText: "@" })).toHaveCount(0);
  });
});

for (const { theme, width } of MATRIX) {
  test.describe(`account ${theme} ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
    });

    test("unavailable build", async ({ page }) => {
      await page.goto(
        `/tests/browser/settings/settings.html?section=account&account=unavailable&theme=${theme}&lang=en`,
      );
      await expect(
        page.getByText("Accounts are not available in this build of bycoda.", { exact: true }),
      ).toBeVisible();
      await shot(page, "unavailable", theme, width);
    });

    test("signed out and signing in", async ({ page }) => {
      await page.goto(
        `/tests/browser/settings/settings.html?section=account&account=signedOut&theme=${theme}&lang=en`,
      );
      const signIn = page.getByRole("button", { name: "Sign in with browser", exact: true });
      await expect(signIn).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await shot(page, "signed-out", theme, width);
      await signIn.click();
      const stop = page.getByRole("button", { name: "Stop", exact: true });
      await expect(stop).toBeVisible();
      await shot(page, "signing-in", theme, width);
      await stop.click();
      await expect(signIn).toBeVisible();
    });

    test("signed-in tabs and dialogs", async ({ page }) => {
      await page.goto(
        `/tests/browser/settings/settings.html?section=account&account=signedIn&theme=${theme}&lang=en`,
      );
      const tabs = page.getByRole("tablist", { name: "Account" });
      await expect(tabs).toBeVisible();
      const open = async (name: string) => {
        await tabs.getByRole("tab", { name, exact: true }).click();
        await page.waitForLoadState("networkidle");
      };

      await page.waitForLoadState("networkidle");
      await expectNoHorizontalOverflow(page);
      await shot(page, "signed-in-account", theme, width);

      await open("Active time");
      await shot(page, "signed-in-activity", theme, width);

      await open("Notifications");
      await expect(page.getByRole("button", { name: "Open settings", exact: true })).toBeVisible();
      await shot(page, "signed-in-notifications", theme, width);

      await open("Privacy & data");
      await expectNoHorizontalOverflow(page);
      await shot(page, "signed-in-privacy", theme, width);

      await page.getByRole("button", { name: "Deactivate…", exact: true }).click();
      const confirm = page.getByRole("dialog");
      await expect(confirm).toBeVisible();
      await shot(page, "dialog-deactivate", theme, width);
      await confirm.getByRole("button", { name: "Cancel", exact: true }).click();

      await open("Support");
      await expectNoHorizontalOverflow(page);
      await shot(page, "signed-in-support", theme, width);
    });
  });
}

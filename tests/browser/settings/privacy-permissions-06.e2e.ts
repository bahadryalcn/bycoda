import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";
const directory = "temp/verification/settings-ux-20261113/implementation-06";
test("hidden group search remains clearable after restoring one of six", async ({ page }) => {
  await page.goto("/tests/browser/settings/privacy-permissions-06.html?surface=privacy&manyHidden");
  const search = page.getByLabel("Search hidden groups", { exact: true });
  await search.fill("Example");
  await page.getByRole("button", { name: "Make visible: Example second" }).click();
  await expect(search).toHaveValue("Example");
  await expect(page.getByText("Showing 1 of 5 groups")).toBeVisible();
  await search.clear();
  await expect(page.getByRole("button", { name: /^Make visible:/ })).toHaveCount(5);
  await expect(search).toHaveCount(0);
});
for (const { theme, width } of [
  ...themeByWidth([1280, 800]),
  ...themeByWidth([1280, 800], "dark"),
]) {
  test(`privacy and permissions ${theme} ${width}`, async ({ page }) => {
    mkdirSync(directory, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme as "light" | "dark", reducedMotion: "reduce" });
    for (const surface of [
      "privacy",
      "protected",
      "failed-save",
      "corrupt",
      "permissions",
      "guide",
      "helper",
      "password",
      "password-set",
      "password-prompt",
      "file-error",
      "gate",
    ]) {
      await page.goto(
        `/tests/browser/settings/privacy-permissions-06.html?surface=${surface}&theme=${theme}${surface === "helper" ? "&permission=microphone" : ""}`,
      );
      await expect(page.locator("body")).not.toBeEmpty();
      if (surface === "helper")
        await expect(
          page.getByRole("button", { name: "Reveal bycoda in Finder", exact: true }),
        ).toBeVisible();
      if (surface === "privacy") {
        await expect(page.locator(".privacy-group-row")).toBeVisible();
        await expect(page.locator(".privacy-group-row")).toHaveCSS("display", "grid");
      }
      if (surface === "protected") {
        await expect(page.getByText("Password is set", { exact: true })).toBeVisible();
        await expect(page.getByText("Group names are concealed", { exact: true })).toBeVisible();
        await expect(page.getByText("Example personal", { exact: true })).toHaveCount(0);
      }
      if (theme === "light") await expect(page.locator("html")).toHaveClass(/theme-light/);
      if (surface.startsWith("password")) {
        await expect(page.getByRole("dialog")).toBeVisible();
        if (surface === "password-prompt")
          await page.getByRole("button", { name: "Unlock", exact: true }).click();
        else {
          if (surface === "password")
            await page.getByLabel("Current password", { exact: true }).fill("synthetic-current");
          await page.getByLabel("New password", { exact: true }).fill("x");
          await page.getByLabel("Confirm new password", { exact: true }).fill("x");
          await page
            .getByRole("button", {
              name: surface === "password" ? "Change password" : "Set password",
              exact: true,
            })
            .click();
        }
        await expect(page.getByRole("alert")).toBeVisible();
      }
      if (surface === "file-error")
        await expect(
          page.getByText("Could not read file access status. Retry to check current access.", {
            exact: true,
          }),
        ).toBeVisible();
      if (surface === "permissions") {
        const notifications = page.getByRole("group", { name: "Notifications", exact: true });
        await expect(notifications.getByText("Not allowed", { exact: true })).toHaveCount(0);
        await expect(
          notifications.getByRole("button", { name: "Give access", exact: true }),
        ).toBeVisible();
        const fileAccess = page.getByRole("group", { name: "Current access", exact: true });
        const fileBadge = fileAccess.locator("[data-variant='label']");
        await expect(fileBadge).toHaveAttribute("data-size", "sm");
        await expect(fileBadge).toHaveAttribute("data-tone", "info");
        await expect(fileBadge).toHaveText("Selected folders only");
        const notifActionBox = await notifications
          .getByRole("button", { name: "Give access", exact: true })
          .boundingBox();
        const fileActionBox = await fileAccess
          .getByRole("button", { name: "Manage", exact: true })
          .boundingBox();
        expect(notifActionBox).not.toBeNull();
        expect(fileActionBox).not.toBeNull();
        expect(Math.abs(notifActionBox!.x - fileActionBox!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(notifActionBox!.width - fileActionBox!.width)).toBeLessThanOrEqual(1);
        const localPermissions = page.getByRole("region", { name: "This computer", exact: true });
        await localPermissions.getByRole("img", { name: "Help", exact: true }).focus();
        const help = page.getByRole("tooltip");
        await expect(help).toContainText("Screen recording, Accessibility, Full Disk Access");
        await expect(help).toContainText(
          "Windows asks for approval each time ByPilot clicks in an administrator window.",
        );
        await page.keyboard.press("Escape");
      }
      if (surface === "guide")
        await expect(page.getByText("Not allowed", { exact: true })).toBeVisible();
      if (surface === "corrupt" || surface === "gate")
        await expect(
          page.getByText("Privacy settings are unavailable.", { exact: false }).first(),
        ).toBeVisible();
      if (surface === "failed-save")
        await expect(
          page.getByText("Applied in this window, but not saved.", { exact: false }).first(),
        ).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${directory}/${surface}-${theme}-${width}.png`,
        fullPage: true,
      });
    }
    for (const state of ["pending", "restricted", "unavailable"]) {
      await page.goto(
        `/tests/browser/settings/privacy-permissions-06.html?surface=guide&theme=${theme}&state=${state}`,
      );
      await expect(page.locator("body")).not.toBeEmpty();
      await expect(
        page.getByText(
          state === "pending"
            ? "Checking permission status…"
            : state === "restricted"
              ? "Access is restricted by system policy. Contact your administrator."
              : "Permission status is unavailable. Check again from the desktop app.",
          { exact: true },
        ),
      ).toBeVisible();
      await page.screenshot({
        path: `${directory}/guide-${state}-${theme}-${width}.png`,
        fullPage: true,
      });
    }
  });
}

test("one aligned action per permission, with a scope badge only for partial file access", async ({
  page,
}) => {
  for (const width of [1280, 800, 560, 360]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(
      "/tests/browser/settings/privacy-permissions-06.html?surface=permissions&state=mixed&fileMode=all-files&theme=dark",
    );
    await expect(page.getByRole("button", { name: "Revoke access", exact: true })).toHaveCount(2);
    const give = page.getByRole("button", { name: "Give access", exact: true });
    await expect(give).toBeVisible();
    const revokeFiles = page.getByRole("button", { name: "Revoke full access", exact: true });
    await expect(revokeFiles).toBeVisible();
    const badges = page.locator(".settings-row-control [data-variant='label']");
    await expect(badges).toHaveCount(0);
    const starts = await page
      .locator(".settings-row-control button")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().left));
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(1);
    const rows = page.locator(".settings-row");
    expect(
      await rows.evaluateAll((nodes) =>
        nodes.every((row) => row.scrollWidth <= row.clientWidth + 1),
      ),
    ).toBe(true);
    await page.screenshot({ path: `${directory}/mixed-dark-${width}.png`, fullPage: true });
    await give.click();
    await expect(page.getByRole("button", { name: "Revoke access", exact: true })).toHaveCount(3);
    await page.getByRole("group", { name: "Camera", exact: true }).getByRole("button").click();
    await expect(give).toBeVisible();
    await revokeFiles.click();
    await expect(badges).toHaveText("Selected folders only");
    await expect(page.getByRole("button", { name: "Manage", exact: true })).toBeVisible();
  }
});

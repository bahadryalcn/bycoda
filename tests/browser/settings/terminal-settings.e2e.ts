import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const width of [390, 1440]) {
  test(`Turkish terminal settings and shell search: ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      "/tests/browser/settings/settings.html?section=terminal&terminal=1&theme=dark&lang=tr",
    );
    const terminal = page.locator(".terminal-settings");
    await expect(
      terminal.getByRole("heading", {
        name: "Bilgisayara göre varsayılan kabuk",
        exact: true,
      }),
    ).toBeVisible();
    // The host row also carries a refresh button; the select is the dialog trigger.
    const shellSelect = terminal.locator(
      '#setting-terminal-default-profile button[aria-haspopup="dialog"]',
    );
    await shellSelect.click();
    await page.getByRole("dialog").getByRole("combobox").fill("Git");
    await page.getByRole("option", { name: /Git Bash/ }).click();
    await expect(shellSelect).toContainText("Git Bash");
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = 0;
    });
    mkdirSync("temp/verification/2026-10-18-terminal-settings", { recursive: true });
    await page.screenshot({
      path: `temp/verification/2026-10-18-terminal-settings/tr-dark-${width}.png`,
    });
    // Open groups outset their hover surface by 12px into the form padding, so the boundary
    // that must not overflow is the padded form and its scroller.
    await expect
      .poll(() =>
        page
          .locator(".bycoda-settings-form")
          .evaluate((root) => root.scrollWidth <= root.clientWidth + 1),
      )
      .toBe(true);
    expect(
      await page
        .locator("[data-settings-scroller]")
        .evaluate((root) => root.scrollWidth <= root.clientWidth + 1),
    ).toBe(true);
  });
}

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`terminal settings: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `/tests/browser/settings/settings.html?section=terminal&terminal=1&theme=${theme}&lang=en`,
    );
    const terminal = page.locator(".terminal-settings");
    const collectionFrame = terminal.locator(".settings-group-content > .settings-collection");
    await expect(collectionFrame).toHaveCSS("border-top-width", "0px");
    await expect(collectionFrame).toHaveCSS("border-top-left-radius", "11px");
    const local = terminal.getByRole("button", { name: /^Default shell:/ });
    // TS-12: the local-sync machine shares this computer's one shell preference, so only
    // "This computer" and genuinely remote servers get an editable default.
    const sync = terminal.getByRole("button", { name: /\(local sync\)/ });
    const remote = terminal.getByRole("button", {
      name: /^Default shell on remote server Development server with a long descriptive name:/,
    });
    for (const control of [local, remote]) await expect(control).toBeVisible();
    await expect(sync).toHaveCount(0);
    await expect(terminal.locator(".terminal-host")).toHaveCount(2);
    await expect(terminal.locator("details, summary")).toHaveCount(0);
    await local.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: /Git Bash/ }).click();
    await expect(local).toContainText("Git Bash");
    await remote.click();
    await page.getByRole("option", { name: /WSL/ }).click();
    await page.reload();
    await expect(local).toContainText("Git Bash");
    await expect(remote).toContainText("WSL");
    await remote.click();
    await page.getByRole("option", { name: /Automatic/ }).click();
    await expect(remote).toContainText("Automatic");
    // Shells and their paths live inside the select; no duplicate expandable inventory exists.
    await expect(
      terminal.getByRole("button", {
        name: "Available shells on This computer",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(terminal.locator(".terminal-shell-item")).toHaveCount(0);
    await local.click();
    await expect(page.getByRole("option", { name: /Git Bash/ })).toContainText("Default");
    await page.getByRole("option", { name: /Command Prompt/ }).click();
    await expect(local).toContainText("Command Prompt");
    await local.click();
    await expect(page.getByRole("option", { name: /Command Prompt/ })).toContainText("Default");
    await page.keyboard.press("Escape");
    await terminal.getByRole("button", { name: "Look again", exact: true }).click();
    await expect(local).toBeEnabled();
    expect(await page.evaluate(() => Number(sessionStorage.getItem("fixture-shell-scans")))).toBe(
      3,
    );
    // The refresh button stays directly beside its select with no detached gap when wrapped.
    const controlGaps = await terminal.locator(".terminal-host-controls").evaluateAll((nodes) =>
      nodes.map((node) => {
        const select = node.querySelector(".terminal-host-select")!.getBoundingClientRect();
        const refresh = node.querySelector("button:last-of-type")!.getBoundingClientRect();
        return Math.round(refresh.left - select.right);
      }),
    );
    for (const gap of controlGaps) expect(gap).toBeLessThanOrEqual(16);
    expect(
      await terminal.evaluate((root) =>
        [
          ...root.querySelectorAll(
            ".settings-row, .settings-group-heading, .settings-row-control, .terminal-host-row",
          ),
        ]
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      ),
    ).toEqual([]);

    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = 0;
    });
    mkdirSync("temp/verification/2026-10-18-terminal-settings", { recursive: true });
    await page.screenshot({
      path: `temp/verification/2026-10-18-terminal-settings/${theme}-${width}.png`,
    });
    expect(errors).toEqual([]);
  });
}

test("terminal shell discovery recovery and empty or missing profiles", async ({ page }) => {
  await page.goto(
    "/tests/browser/settings/settings.html?section=terminal&terminal=discovery-error&lang=en",
  );
  const terminal = page.locator(".terminal-settings");
  await expect(terminal.getByRole("alert")).toContainText("Could not discover shells");
  await terminal.getByRole("button", { name: "Look again", exact: true }).click();
  await expect(terminal.getByRole("alert")).toHaveCount(0);
  await page.goto(
    "/tests/browser/settings/settings.html?section=terminal&terminal=missing&lang=en",
  );
  const missingLocal = terminal.getByRole("button", { name: /^Default shell:/ });
  await expect(missingLocal).toContainText("Unavailable");
  await expect(missingLocal).not.toContainText("Automatic");
  await expect(
    terminal.getByText(
      "The shell you picked is no longer installed, so the system default is used.",
    ),
  ).toBeVisible();
  await expect(
    terminal.getByRole("button", { name: "Restore default", exact: true }),
  ).toBeVisible();
  await page.goto("/tests/browser/settings/settings.html?section=terminal&terminal=empty&lang=en");
  await expect(terminal.getByText("No shells found", { exact: true })).toBeVisible();
});

test("host discovery retries and save errors preserve the previous shell", async ({ page }) => {
  await page.goto(
    "/tests/browser/settings/settings.html?section=terminal&terminal=host-error&lang=en",
  );
  const hosts = page.locator("#setting-host-shells");
  await expect(hosts.getByRole("alert")).toContainText("Could not read remote shells.");
  await hosts.getByRole("alert").getByRole("button", { name: "Details" }).click();
  await expect(page.getByText("Fixture host unavailable")).toBeVisible();
  await page.keyboard.press("Escape");
  await hosts.getByRole("button", { name: "Retry", exact: true }).click();
  const remote = hosts.getByRole("button", {
    name: /^Default shell on remote server Development server with a long descriptive name:/,
  });
  await expect(remote).toBeVisible();
  await page.goto(
    "/tests/browser/settings/settings.html?section=terminal&terminal=save-error&lang=en",
  );
  await remote.click();
  await page.getByRole("option", { name: /Git Bash/ }).click();
  await expect(hosts.getByRole("alert")).toContainText(
    "Could not confirm the remote shell change.",
  );
  await hosts.getByRole("alert").getByRole("button", { name: "Details" }).click();
  await expect(page.getByText("Fixture shell save failed")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(remote).toContainText("Automatic");
  // The outcome of a failed save is unknown, so the machine must be read back before another
  // choice; the alert offers exactly that recovery action and then re-enables the select.
  await expect(remote).toBeDisabled();
  await expect(hosts.getByRole("alert")).toContainText("Requested shell: Git Bash");
  await hosts.getByRole("alert").getByRole("button", { name: "Read current shell" }).click();
  await expect(remote).toBeEnabled();
  await expect(remote).toContainText("Automatic");
});

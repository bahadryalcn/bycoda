import { test, expect } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`reply spacing changes independently in Chat (${theme} ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=tr`,
    );
    await page
      .locator(".appearance-settings")
      .getByRole("tab", { name: "Sohbet", exact: true })
      .click();
    const sample = page.locator("[data-transcript-preview] .agent-markdown p").first();
    const tracking = page.getByRole("slider", { name: "Harf aralığı" });
    const lines = page.getByRole("slider", { name: "Satır aralığı" });
    const height = () => sample.evaluate((node) => parseFloat(getComputedStyle(node).lineHeight));
    const before = await height();
    await tracking.press("ArrowRight");
    await expect
      .poll(() => sample.evaluate((node) => parseFloat(getComputedStyle(node).letterSpacing)))
      .toBeGreaterThan(0);
    expect(await height()).toBe(before);
    await lines.press("ArrowUp");
    await expect.poll(height).toBe(before + 1);
    if (process.env.REPLY_SPACING_CAPTURE)
      await page.screenshot({ path: `temp/verification/reply-spacing/${theme}-${width}.png` });
  });
}

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`open appearance previews ${theme} ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=tr`,
    );
    const appearance = page.locator(".appearance-settings");
    await expect(appearance.locator("details, summary")).toHaveCount(0);
    // One topic per inner tab (Theme, Background, Interface, Chat, Typography, Motion, Community);
    // panels stay mounted.
    await expect(appearance.locator(".appearance-section")).toHaveCount(7);
    const topics = appearance.getByRole("tablist", { name: "Görünüm", exact: true });
    await expect(topics.getByRole("tab")).toHaveCount(7);
    await expect(topics.getByRole("tab", { name: "Topluluk", exact: true })).toBeVisible();
    const openTopic = (name: string) => topics.getByRole("tab", { name, exact: true }).click();
    // The Theme tab shows hue and saturation; the depth slider exists only in the dark scheme.
    for (const id of ["hue", "saturation"]) {
      await expect(appearance.locator(`[data-setting-id="${id}"]`)).toBeVisible();
    }
    await expect(appearance.locator('[data-setting-id="dark-lightness"]')).toHaveCount(
      theme === "dark" ? 1 : 0,
    );
    await openTopic("Tipografi");
    await expect(appearance.locator('[data-setting-id="code-font-size"]')).toBeVisible();
    // Interface font holds the font, a 13–16 px text size and a Theme | Neutral | Custom ink.
    const textSize = appearance
      .locator('[data-setting-id="interface-text-size"]')
      .getByRole("spinbutton", { name: "Metin boyutu", exact: true });
    await expect(textSize).toBeVisible();
    await expect(textSize).toHaveAttribute("min", "11");
    await expect(textSize).toHaveAttribute("max", "20");
    await expect(
      appearance
        .locator('[data-setting-id="interface-text-color"]')
        .getByRole("radiogroup", { name: "Metin rengi" })
        .getByRole("radio"),
    ).toHaveText(["Tema", "Nötr", "Özel"]);
    // Sidebar opacity lives in the Glass background layer, whose editor opens from its row.
    await openTopic("Arka plan");
    const glass = appearance
      .getByRole("listitem")
      .filter({ has: page.getByRole("switch", { name: "Cam", exact: true }) })
      .getByRole("button")
      .first();
    await expect(glass).toHaveAttribute("aria-expanded", "false");
    await glass.click();
    await expect(glass).toHaveAttribute("aria-expanded", "true");
    await expect(appearance.locator('[data-setting-id="sidebar-opacity"]')).toBeVisible();
    await openTopic("Hareket");
    await expect(appearance.locator('[data-setting-id="tab-animations"]')).toBeVisible();
    await openTopic("Tema");
    await expect(
      appearance.getByRole("radiogroup", { name: "Renk şeması" }).getByRole("radio"),
    ).toHaveCount(3);
    await expect(appearance.locator(".theme-palette-card")).toHaveCount(6);
    const tide = appearance.locator(".theme-palette-card").filter({ hasText: "Tide" });
    await tide.focus();
    await page.keyboard.press("Enter");
    await expect(tide).toHaveAttribute("aria-checked", "true");
    await page.reload();
    await expect(tide).toHaveAttribute("aria-checked", "true");
    // Open rows outset their hover surface by 12px into the form's padding, so the measured
    // boundary is the padded form and the scroller, not the inner appearance wrapper.
    expect(
      await page
        .locator(".bycoda-settings-form")
        .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    expect(
      await page
        .locator("[data-settings-scroller]")
        .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    const overflow = await appearance
      .locator(".settings-row, .settings-group-heading, .appearance-scheme-options")
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      );
    expect(overflow).toEqual([]);
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.screenshot({ path: testInfo.outputPath(`appearance-${theme}-${width}.png`) });
    await openTopic("Tipografi");
    await appearance.locator('[data-setting-id="interface-font"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`typography-${theme}-${width}.png`) });
  });
}

test("installed appearance fonts apply and persist independently", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=dark&lang=en");
  const typography = page.getByRole("tab", { name: "Typography", exact: true });
  await typography.click();
  const useInstalledFont = async (picker: RegExp, family: string) => {
    await page.getByRole("button", { name: picker }).click();
    await page.getByRole("textbox", { name: "Installed font name…" }).fill(family);
    await page.getByRole("button", { name: "Use", exact: true }).click();
  };
  await useInstalledFont(/^Interface font:/, "Georgia");
  await useInstalledFont(/^Terminal font:/, "Courier New");
  await expect(page.locator(".font-specimen")).toHaveCSS("font-family", /Georgia/);
  await expect(page.locator(".terminal-sample code")).toHaveCSS("font-family", /Courier New/);
  await expect(page.locator(".code-sample")).not.toHaveCSS("font-family", /^"?Courier New/);

  await page.reload();
  await typography.click();
  await expect(page.locator(".font-specimen")).toHaveCSS("font-family", /Georgia/);
  await expect(page.locator(".terminal-sample")).toHaveCSS("font-family", /Courier New/);
});

test("settings expose advanced controls without opening a menu", async ({ page }) => {
  for (const section of [
    "general",
    "chat",
    "workspace",
    "terminal",
    "providers",
    "mcp",
    "groupLock",
    "connections",
    "policies",
    "archive",
  ]) {
    await page.goto(`/tests/browser/settings/settings.html?section=${section}&theme=dark&lang=en`);
    const form = page.locator(".bycoda-settings-form");
    // Legal documents, build details, provider setup/discovery and the read-only MCP attachment
    // history are intentionally disclosed.
    // Keep this inventory exact so ordinary settings cannot silently move behind disclosures.
    const optionalDisclosures: Record<string, string[]> = {
      mcp: ["Built-in tool history"],
      policies: ["Build details"],
      providers: ["#setting-antigravity-account", ".provider-cli-more"],
    };
    await expect
      .poll(async () =>
        form.locator("details > summary").evaluateAll((summaries) =>
          summaries
            .map((summary) => {
              const details = summary.parentElement!;
              // Identify only these setup disclosures; their counts and subtitles can vary.
              const providerSetup = ["#setting-antigravity-account", ".provider-cli-more"].find(
                (selector) => details.matches(selector),
              );
              return (
                providerSetup ?? summary.getAttribute("aria-label") ?? summary.textContent!.trim()
              );
            })
            .sort(),
        ),
      )
      .toEqual((optionalDisclosures[section] ?? []).slice().sort());
    if (section === "connections") {
      await form.getByRole("tab", { name: "Connection", exact: true }).click();
      const recovery = form.locator('[data-setting-id="remote-auto-reconnect"]');
      await expect(
        recovery.getByRole("switch", {
          name: "Automatically reconnect to machines",
          exact: true,
        }),
      ).toBeVisible();
      await recovery.getByRole("img", { name: "Help", exact: true }).hover();
      await expect(page.getByRole("tooltip")).toContainText(
        "You can still reconnect manually when this is off.",
      );
      // Manual setup lives in the Computer tab of the Connect dialog.
      await form.getByRole("tab", { name: "Network", exact: true }).click();
      await form.getByRole("button", { name: "Connect", exact: true }).first().click();
      const addDialog = page.getByRole("dialog", { name: "Connect", exact: true });
      await addDialog.getByText("Manual SSH or Host URL", { exact: true }).click();
      const machineForm = addDialog.getByRole("form", { name: "Add a computer", exact: true });
      const hostUrl = machineForm.getByRole("radio", { name: "Host URL", exact: true });
      await hostUrl.focus();
      await hostUrl.press("Space");
      await expect(hostUrl).toBeChecked();
      await expect(
        machineForm.getByRole("textbox", { name: "Host URL", exact: true }),
      ).toBeVisible();
      await expect(machineForm.getByLabel("Device token", { exact: true })).toBeVisible();
      await machineForm.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(addDialog).toHaveCount(0);
    }
    if (section === "policies") {
      const buildDetails = form.getByTestId("build-identity-details");
      await buildDetails.locator("summary").click();
      await expect(
        buildDetails.getByRole("button", { name: "Copy build details", exact: true }),
      ).toBeVisible();
      await expect(buildDetails).toContainText("Source comparison");
    }
    expect(await form.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
});

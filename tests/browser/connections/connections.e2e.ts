import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of [
  ...themeByWidth([390, 800, 1280, 1440]),
  ...themeByWidth([800, 1280]),
]) {
  test(`connections: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=connections&connections=1&theme=${theme}&lang=en`,
    );
    const root = page.locator("#setting-remote-machines");
    const evidence = "temp/verification/connections-redesign";
    mkdirSync(evidence, { recursive: true });
    await expect(root.getByRole("region", { name: "Network topology" })).toBeVisible();
    await root.getByRole("tab", { name: "Connection", exact: true }).click();
    await expect(root.locator("#setting-remote-auto-reconnect")).toBeVisible();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-connection.png` });
    await root.getByRole("tab", { name: "Access", exact: true }).click();
    await expect(root.locator("#setting-connections-phone")).toBeVisible();
    await expect(root.getByRole("switch", { name: "Tailscale (private)" })).toBeChecked();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-access.png` });
    await root.getByRole("tab", { name: "Network", exact: true }).click();
    await root.getByRole("radio", { name: "List", exact: true }).click();
    await expect(root.getByRole("region", { name: "Computers", exact: true })).toBeVisible();
    await expect(root.getByRole("button", { name: "Start tunnel", exact: true })).toHaveCount(0);
    await expect(root.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    // Adding a computer happens in a dialog; the saved list stays uncluttered.
    const addComputer = root.getByRole("button", { name: "Connect", exact: true });
    await addComputer.click();
    const addDialog = page.getByRole("dialog", { name: "Connect", exact: true });
    await expect(addDialog).toBeVisible();
    await expect(addDialog.getByRole("tab", { name: "Computer", exact: true })).toBeVisible();
    const results = addDialog.locator("[data-discovery-results]");
    await expect(results.getByText("github.com", { exact: true })).toBeVisible();
    expect(await results.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
    await page.screenshot({ path: `${evidence}/${theme}-${width}-computer.png` });
    await addDialog.getByText("Manual SSH or Host URL", { exact: true }).click();
    await expect(addDialog.getByRole("radio", { name: "SSH", exact: true })).toBeChecked();
    await addDialog
      .getByRole("radio", { name: "Host URL", exact: true })
      .locator("..")
      .locator('span[aria-hidden="true"]')
      .first()
      .click();
    await expect(addDialog.getByRole("radio", { name: "Host URL", exact: true })).toBeChecked();
    const urlField = addDialog.getByRole("textbox", { name: "Host URL", exact: true });
    await urlField.fill("https://saved.example.com");
    await addDialog.getByRole("radio", { name: "SSH", exact: true }).press("Space");
    await addDialog.getByRole("radio", { name: "Host URL", exact: true }).press("Space");
    await expect(urlField).toHaveValue("https://saved.example.com");
    await addDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(addDialog).toHaveCount(0);
    const inspector = root.getByRole("region", { name: "Inspect Studio Mac" });
    await expect(inspector).toBeVisible();
    await expect(inspector.locator("[data-machine-routes]")).toContainText("100.97.82.4");
    await page.screenshot({ path: `${evidence}/${theme}-${width}-list.png` });
    await inspector
      .locator(".network-inspector-actions")
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    const editDialog = page.getByRole("dialog", { name: "Edit Studio Mac", exact: true });
    const editAddress = editDialog.getByRole("textbox", { name: "SSH address", exact: true });
    await expect(editAddress).toBeFocused();
    await expect(root.getByRole("form", { name: "Edit Studio Mac" })).toHaveCount(0);
    await editAddress.fill("owner@new-studio");
    await expect(editDialog.getByRole("button", { name: "Save and reconnect" })).toBeEnabled();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-edit.png` });
    await page.keyboard.press("Escape");
    await expect(editDialog).toHaveCount(0);
    await addComputer.click();
    // A reopened dialog starts on the found list and on SSH again.
    await addDialog.getByText("Manual SSH or Host URL", { exact: true }).click();
    await expect(addDialog.getByRole("radio", { name: "SSH", exact: true })).toBeChecked();
    const address = addDialog.getByRole("textbox", { name: "SSH address", exact: true });
    await address.fill("owner@new-machine");
    await expect(addDialog.getByText(/Installs bycoda Host over SSH/)).toHaveCount(0);
    // Help sits behind an information control; the form keeps only what is needed to proceed.
    const help = addDialog.getByRole("button", { name: "Connection help", exact: true });
    await expect(help).toHaveAttribute("aria-expanded", "false");
    await addDialog.getByText("More options", { exact: true }).click();
    await expect(
      addDialog.getByRole("textbox", { name: "Backup address (optional)", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-add.png` });
    await help.click();
    await expect(page.getByText("A hostname works too", { exact: false })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("A hostname works too", { exact: false })).toHaveCount(0);
    // Closing keeps the typed address as a draft on the page.
    await addDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(addDialog).toHaveCount(0);

    const phones = root.getByRole("region", { name: "Phones", exact: true });
    await expect(phones.getByText("iPhone 16", { exact: true })).toBeVisible();
    await phones.getByText("iPhone 16", { exact: true }).click();
    await expect(root.getByRole("region", { name: "Inspect iPhone 16" })).toBeVisible();
    await root.getByRole("radio", { name: "Flow", exact: true }).click();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-flow.png` });
    await addComputer.click();
    const phone = page.getByRole("dialog", { name: "Connect", exact: true });
    await phone.getByRole("tab", { name: "Phone", exact: true }).click();
    await expect(phone).toBeVisible();
    await expect(phone.getByRole("group", { name: "Phone network" })).toBeVisible();
    await expect(phone.getByRole("radio", { name: "Same Wi-Fi", exact: true })).toBeChecked();
    const showCode = phone.getByRole("button", { name: "Show QR code", exact: true });
    await expect(showCode).toBeVisible();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-phone.png` });
    await showCode.click();
    await expect(phone.locator("svg title")).toHaveText("Scan this code in bycoda on your phone");
    await page.screenshot({ path: `${evidence}/${theme}-${width}-phone-qr.png` });
    await page.keyboard.press("Escape");
    await expect(phone).toHaveCount(0);
    expect(await root.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  });

  test(`sharing: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=connections&connections=1&sharing-history=1&theme=${theme}&lang=en`,
    );
    const root = page.locator("#setting-remote-machines");
    const evidence = "temp/verification/connections-redesign";
    mkdirSync(evidence, { recursive: true });
    await root.getByRole("radio", { name: "List", exact: true }).click();
    const links = root.getByRole("region", { name: "Public shares", exact: true });
    await links.getByRole("button", { name: /^Web app/ }).click();
    await expect(
      root
        .getByRole("region", { name: "Inspect Web app" })
        .getByRole("button", { name: "Copy URL", exact: true }),
    ).toBeVisible();
    const createLink = root.getByRole("button", { name: "Share a link", exact: true });
    await createLink.click();
    const share = page.getByRole("dialog", { name: "Connect", exact: true });
    await expect(share.getByRole("tab", { name: "Share link", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(share).toBeVisible();
    await expect(share.getByRole("button", { name: "Share", exact: true })).toBeEnabled();
    await share.getByRole("textbox", { name: "Port or local address" }).fill("4567");
    await page.screenshot({ path: `${evidence}/${theme}-${width}-share.png` });
    await share.getByRole("button", { name: "Close", exact: true }).click();
    await expect(share).toHaveCount(0);
    await createLink.click();
    await expect(share.getByRole("textbox", { name: "Port or local address" })).toHaveValue("4567");
    await share.getByText("Remote access", { exact: true }).click();
    const restart = share.getByRole("checkbox", { name: "Restart tunnel automatically" });
    await expect(restart).not.toBeChecked();
    await restart.check();
    await expect(share.getByRole("button", { name: "Share", exact: true })).toBeEnabled();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-host-share.png` });
    await share.getByRole("button", { name: "Close", exact: true }).click();
    await createLink.click();
    await expect(restart).not.toBeChecked();
    await share.getByRole("button", { name: /^Tunnel provider:/ }).click();
    await page.getByRole("option", { name: "ngrok", exact: true }).click();
    await expect(share.getByRole("button", { name: "Share", exact: true })).toBeDisabled();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-ngrok-share.png` });
    await share.getByRole("button", { name: "Close", exact: true }).click();
    expect(await root.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({
      path: `${evidence}/${theme}-${width}-tunnels.png`,
    });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`project tunnel layout: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/connections/connection-dialogs.html?dialog=tunnel-rows&theme=${theme}`,
    );
    const dialog = page.getByRole("dialog", { name: "Create link", exact: true });
    await expect(
      dialog.getByRole("region", { name: "Tunnel status", exact: true }).getByRole("status"),
    ).toHaveText(["Error", "Starting", "Connected"]);
    await expect(dialog.getByRole("button", { name: "Copy URL", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Share", exact: true })).toBeEnabled();
    await dialog.getByRole("textbox", { name: "Port or local address" }).focus();
    const evidence = "temp/verification/connections-redesign";
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/${theme}-${width}-project-tunnels.png` });
  });
}

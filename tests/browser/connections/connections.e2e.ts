import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

const evidence = "temp/verification/connections-redesign";
const fixture = "/tests/browser/settings/settings.html?section=connections&connections=1&lang=en";
/** Narrower windows list the devices; wider ones draw them. */
const MAP_FROM = 1280;

test.beforeAll(() => {
  mkdirSync(evidence, { recursive: true });
});

for (const { theme, width } of [
  ...themeByWidth([390, 800, 1280, 1440]),
  ...themeByWidth([800, 1280]),
]) {
  test(`connections: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${fixture}&theme=${theme}`);
    const root = page.locator("#setting-remote-machines");
    const device = (name: string) => root.locator("[data-node-id]").filter({ hasText: name });
    const details = (name: string) => root.getByRole("region", { name: `Details of ${name}` });

    // One sentence, one button, and the words on each device.
    await expect(
      root.getByText("Everything is connected and works away from home.", { exact: true }),
    ).toBeVisible();
    await expect(device("Studio Mac")).toContainText("Connected · Tailscale");
    await expect(device("Pixel 9 Pro")).toContainText("Active 4 minutes ago");
    const map = root.getByRole("region", { name: "Map of your devices" });
    if (width >= MAP_FROM) await expect(map).toBeVisible();
    else await expect(map).toHaveCount(0);
    await expect(root.getByRole("textbox", { name: "Find a device" })).toHaveCount(0);
    await page.screenshot({ path: `${evidence}/${theme}-${width}-devices.png` });

    // A phone that was not used for two weeks waits behind one button.
    await expect(device("iPhone 16")).toHaveCount(0);
    await root.getByRole("button", { name: "Show 1 not in use", exact: true }).click();
    await expect(device("iPhone 16")).toBeVisible();

    const studio = details("Studio Mac");
    await expect(studio).toContainText("Works away from home.");
    await studio.locator("[data-machine-routes] summary").click();
    await expect(studio.locator("[data-route='owner@studio-tailnet']")).toContainText(
      "Tailscale · In use",
    );
    await expect(studio.locator("[data-route='owner@studio.local']")).toContainText(
      "Its home network · Not reachable from here",
    );
    await page.screenshot({ path: `${evidence}/${theme}-${width}-addresses.png` });
    await studio.getByRole("button", { name: "Edit", exact: true }).first().click();
    const editDialog = page.getByRole("dialog", { name: "Edit Studio Mac", exact: true });
    const editAddress = editDialog.getByRole("textbox", { name: "SSH address", exact: true });
    await expect(editAddress).toBeFocused();
    await editAddress.fill("owner@new-studio");
    await expect(editDialog.getByRole("button", { name: "Save and reconnect" })).toBeEnabled();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-edit.png` });
    await page.keyboard.press("Escape");
    await expect(editDialog).toHaveCount(0);

    // Closing Add device keeps what was typed.
    const addDevice = root.getByRole("button", { name: "Add device", exact: true });
    await addDevice.click();
    const addDialog = page.getByRole("dialog", { name: "Add device", exact: true });
    const entry = addDialog.getByRole("textbox", { name: "Connect link or address", exact: true });
    await expect(addDialog.getByText("dev-mac", { exact: true })).toBeVisible();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-computer.png` });
    await entry.fill("owner@new-machine");
    await addDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(addDialog).toHaveCount(0);
    await addDevice.click();
    await expect(entry).toHaveValue("owner@new-machine");
    await addDialog.getByRole("tab", { name: "Phone", exact: true }).click();
    await page.screenshot({ path: `${evidence}/${theme}-${width}-phone.png` });
    await addDialog.getByRole("button", { name: "Show QR code", exact: true }).click();
    await expect(addDialog.locator("svg title")).toHaveText(
      "Scan this code in bycoda on your phone",
    );
    await page.screenshot({ path: `${evidence}/${theme}-${width}-phone-qr.png` });
    await page.keyboard.press("Escape");
    await expect(addDialog).toHaveCount(0);

    // A phone's details lead to its row under Access.
    await device("Pixel 9 Pro").click();
    await expect(details("Barış'ın Pixel 9 Pro")).toContainText("It can reach");
    await page.screenshot({ path: `${evidence}/${theme}-${width}-phone-details.png` });
    await root.getByRole("button", { name: "Manage access", exact: true }).click();
    const row = root.locator("#setting-device-access-fixture-local-d-pixel");
    await expect(row).toBeInViewport();
    await expect(row.getByRole("button", { name: "Revoke", exact: true })).toBeVisible();
    await expect(root.getByRole("switch", { name: "Allow my phones to connect" })).toBeChecked();
    await expect(root.getByRole("switch", { name: "Allow my computers to connect" })).toBeChecked();
    const accessHeadings = await root
      .locator(".settings-section-title")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim()));
    expect(accessHeadings.slice(0, 4)).toEqual([
      "Private to your devices",
      "Public internet",
      "Devices with access",
      "Devices with access to Studio Mac",
    ]);
    await page.screenshot({ path: `${evidence}/${theme}-${width}-access.png` });
    expect(await root.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  });

  test(`sharing: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${fixture}&sharing-history=1&theme=${theme}`);
    const root = page.locator("#setting-remote-machines");
    await root.locator("[data-node-id]").filter({ hasText: "127.0.0.1:3000" }).click();
    await expect(
      root
        .getByRole("region", { name: "Details of 127.0.0.1:3000" })
        .getByRole("button", { name: "Copy link", exact: true }),
    ).toBeVisible();
    await root.getByRole("tab", { name: "Access", exact: true }).click();
    const createLink = root.getByRole("button", { name: "Share", exact: true });
    await createLink.click();
    const share = page.getByRole("dialog", { name: "Share a link", exact: true });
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
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`adding and sharing a computer nearby: ${theme} ${width}`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const shot = (name: string) =>
      page.screenshot({ path: `${evidence}/${theme}-${width}-${name}.png` });
    const open = (dialog: string) =>
      page.goto(
        `/tests/browser/connections/connection-dialogs.html?dialog=${dialog}&theme=${theme}`,
      );

    await open("add-device");
    const add = page.getByRole("dialog", { name: "Add device", exact: true });
    await expect(add.getByText("Tailscale, another user")).toBeVisible();
    await add.getByText("Not reachable now").click();
    await expect(add.getByRole("button", { name: "Add Old laptop", exact: true })).toBeDisabled();
    await shot("add-computer");
    await add.getByRole("button", { name: "Add Studio Mac", exact: true }).click();
    await expect(page.getByText(/choose Allow if it shows this code/)).toBeVisible();
    await shot("nearby-code");

    await open("add-device");
    await add.getByRole("tab", { name: "Share this computer", exact: true }).click();
    await add.getByRole("button", { name: "Copy link", exact: true }).click();
    await expect(add.getByText(/Works once, until/)).toBeVisible();
    await shot("share-computer");
    await add.getByRole("button", { name: "Cancel link", exact: true }).click();
    await expect(add.getByText(/Works once, until/)).toHaveCount(0);
    await add.getByRole("checkbox", { name: "Cloudflare", exact: true }).check();
    await add.getByRole("checkbox", { name: "Tailscale", exact: true }).check();
    await add.getByRole("button", { name: "Copy link", exact: true }).click();
    await expect(add.getByRole("button", { name: "Open approval page" })).toBeVisible();
    await shot("share-tailscale");

    await open("nearby-request");
    const request = page.getByRole("dialog", { name: "Allow Studio Mac to connect?" });
    await expect(request).toContainText("482913");

    await shot("nearby-request");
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
    await page.screenshot({ path: `${evidence}/${theme}-${width}-project-tunnels.png` });
  });
}

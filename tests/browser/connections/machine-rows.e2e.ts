import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

const evidence = "temp/verification/connections-redesign";

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`machine rows in every status: ${theme} ${width}`, async ({ page }) => {
    test.setTimeout(60_000);
    mkdirSync(evidence, { recursive: true });
    await page.clock.install();
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      localStorage.setItem("bycoda.disabledMachines", JSON.stringify(["fixture-nas-env"]));
    });
    await page.goto(
      `/tests/browser/settings/settings.html?section=connections&connections=1&statuses=1&theme=${theme}&lang=en`,
    );
    const root = page.locator("#setting-remote-machines");
    const device = (name: string) => root.locator("[data-node-id]").filter({ hasText: name });
    const details = (name: string) => root.getByRole("region", { name: `Details of ${name}` });
    await expect(device("Garage PC")).toContainText("Connected");
    // Its tunnel drops: it is dialed again first, and never keeps saying Connected.
    await page.clock.runFor(15_000);
    await expect(device("Garage PC")).toContainText("Connecting");
    await expect(async () => {
      await page.clock.runFor(15_000);
      await expect(device("Garage PC")).toContainText("Not answering since", { timeout: 250 });
    }).toPass({ timeout: 30_000 });
    await expect(device("Studio Mac")).toContainText("Connected · Tailscale");
    await expect(device("Office Linux")).toContainText("Not answering");
    await expect(device("Lab Mac")).toContainText("Update needed");
    await expect(device("Pi Zero")).toContainText("Connecting");
    await expect(device("Old NAS")).toContainText("Off");
    await expect(device("Cloud box")).toContainText("Connected · Public link");
    await page.screenshot({ path: `${evidence}/${theme}-${width}-rows.png` });

    // From nine devices on, finding one takes a filter.
    await root.getByRole("textbox", { name: "Find a device" }).fill("garage");
    // The computer, and the phone that can reach it.
    await expect(device("Office Linux")).toHaveCount(0);
    await expect(root.locator("[data-node-id]")).toHaveCount(2);
    await expect(device("Garage PC")).toBeVisible();
    await root.getByRole("textbox", { name: "Find a device" }).fill("");

    await device("Office Linux").click();
    await expect(
      details("Office Linux").getByRole("button", { name: "Try now", exact: true }),
    ).toBeVisible();
    await device("Lab Mac").click();
    await expect(details("Lab Mac")).toContainText("0.7.8");
    await expect(
      details("Lab Mac").getByRole("button", { name: "Update bycoda", exact: true }),
    ).toBeVisible();

    await device("Studio Mac").click();
    const addresses = details("Studio Mac").locator("[data-machine-routes]");
    await addresses.locator("summary").click();
    await addresses.getByRole("button", { name: "Edit SSH address" }).click();
    const addressEditor = page.getByRole("dialog", { name: "Edit SSH address" });
    await expect(addressEditor.getByRole("textbox", { name: "SSH address" })).toBeVisible();
    await expect(addressEditor.getByRole("textbox")).toHaveCount(1);
    await addressEditor.getByRole("button", { name: "Cancel" }).click();
    await addresses.getByRole("button", { name: "Edit backup address" }).click();
    const backupEditor = page.getByRole("dialog", { name: "Edit backup address" });
    await expect(backupEditor.getByRole("textbox", { name: "Backup address" })).toBeVisible();
    await backupEditor.getByRole("button", { name: "Cancel" }).click();

    await device("Cloud box").click();
    await details("Cloud box").locator("[data-machine-routes] summary").click();
    await expect(root.locator("[data-route='calm-river.trycloudflare.com']")).toContainText(
      "Public link · In use",
    );
    expect(await root.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${evidence}/${theme}-${width}-routes.png` });
  });
}

import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

const evidence = "../../../temp/verification/wp5";

{
  for (const { theme, width } of themeByWidth([800, 1280])) {
    test(`machine rows in every status: ${theme} ${width}`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(() => {
        localStorage.setItem("bycoda.disabledMachines", JSON.stringify(["fixture-nas-env"]));
      });
      await page.goto(
        `/tests/browser/settings/settings.html?section=connections&connections=1&statuses=1&theme=${theme}&lang=en`,
      );
      const root = page.locator("#setting-remote-machines");
      await root.getByRole("radio", { name: "List", exact: true }).click();
      const summary = (name: string) =>
        root
          .getByRole("region", { name: "Computers", exact: true })
          .locator("[data-action-primary]")
          .filter({ has: page.getByText(name, { exact: true }) });
      const inspect = (name: string) => root.getByRole("region", { name: `Inspect ${name}` });
      // The garage machine answers once, then goes quiet: Reconnecting inside the shared grace.
      await expect(summary("Garage PC")).toContainText("Reconnecting", { timeout: 25_000 });
      await expect(summary("Studio Mac")).toContainText("Connected");
      await expect(summary("Studio Mac")).toContainText("SSH · Tailscale · LAN");
      await summary("Office Linux").click();
      await expect(
        inspect("Office Linux").getByRole("button", { name: "Reconnect", exact: true }),
      ).toBeVisible();
      await summary("Lab Mac").click();
      await expect(
        inspect("Lab Mac").getByRole("button", { name: "Update Host", exact: true }),
      ).toBeVisible();
      await expect(inspect("Lab Mac")).toContainText("0.7.8");
      await expect(summary("Studio Mac")).not.toContainText("0.7.9");
      await expect(summary("Pi Zero")).toContainText("Connecting");
      await expect(summary("Old NAS")).toContainText("Off");
      await expect(summary("Cloud box")).toContainText("Tunnel");
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: `${evidence}/${theme}-${width}-rows.png` });
      await summary("Studio Mac").click();
      const panel = inspect("Studio Mac").locator("[data-machine-routes]");
      await expect(panel).toContainText("Found by the host");
      await panel.getByRole("button", { name: "Edit SSH address" }).click();
      const addressEditor = page.getByRole("dialog", { name: "Edit SSH address" });
      await expect(addressEditor.getByRole("textbox", { name: "SSH address" })).toBeVisible();
      await expect(addressEditor.getByRole("textbox")).toHaveCount(1);
      await addressEditor.getByRole("button", { name: "Cancel" }).click();
      const backup = panel.getByRole("button", { name: /^(Add|Edit) backup address$/ });
      await backup.click();
      const backupEditor = page.getByRole("dialog", { name: /^(Add|Edit) backup address$/ });
      await expect(backupEditor.getByRole("textbox", { name: "Backup address" })).toBeVisible();
      await backupEditor.getByRole("button", { name: "Cancel" }).click();
      await summary("Cloud box").click();
      await expect(root.locator("[data-route='calm-river.trycloudflare.com']")).toContainText(
        "Tunnel · Found automatically",
      );
      expect(await root.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: `${evidence}/${theme}-${width}-routes.png` });
    });
  }
}

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const captureRoot = join(process.cwd(), "temp/verification/2026-11-01-global-voice");
for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`global voice, unsent context and scope: ${theme} ${width}`, async ({
      page,
    }, testInfo) => {
      const captures = join(captureRoot, testInfo.project.name);
      await mkdir(captures, { recursive: true });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/voice/voice-visual-styles.html?global=1&no-active=1&theme=${theme}`,
      );
      await page.getByRole("button", { name: "Talk to Arif", exact: true }).click();
      const panel = page.locator("section[data-voice-state]");
      await panel.locator('header button[aria-haspopup="dialog"]').first().click();
      const scope = page
        .getByRole("dialog", { name: "Voice target" })
        .getByRole("radiogroup", { name: "Voice scope" });
      await expect(scope.getByRole("radio")).toHaveCount(2);
      await expect(scope.getByRole("radio", { name: "All projects", exact: true })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(panel.getByRole("button", { name: "Start voice", exact: true })).toBeEnabled();
      await panel.screenshot({
        path: join(captures, `${theme}-${width}-global-ready.png`),
        animations: "disabled",
      });
      await scope.getByRole("radio", { name: "All projects", exact: true }).press("ArrowRight");
      await expect(scope.getByRole("radio", { name: "This project", exact: true })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("bycoda.voice.scope")))
        .toBe("project");
      await scope.getByRole("radio", { name: "This project", exact: true }).press("ArrowLeft");
      await expect(scope.getByRole("radio", { name: "All projects", exact: true })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("bycoda.voice.scope")))
        .toBe("global");
      await page.keyboard.press("Escape");
      await expect(scope).toHaveCount(0);
      await panel.getByRole("button", { name: "Start voice", exact: true }).click();
      await expect(panel).toHaveAttribute("data-voice-state", "listening");
      await page.evaluate(() => (window as any).fixtureVoice.speech("read draft"));
      await expect(panel).toContainText(
        "Unsent draft: Please review this unsent request before I send it.",
      );
      await panel.screenshot({
        path: join(captures, `${theme}-${width}-unsent-draft.png`),
        animations: "disabled",
      });
      await page.evaluate(() => (window as any).fixtureVoice.speech("read file"));
      await expect(panel).toContainText("Attached text: Unsent attachment contents");
      await panel.screenshot({
        path: join(captures, `${theme}-${width}-unsent-file.png`),
        animations: "disabled",
      });
      await page.evaluate(() => (window as any).fixtureVoice.speech("list projects"));
      await expect(panel).toContainText("The fixture project is available.");
      expect(await page.evaluate(() => (window as any).fixtureVoice.actions)).toEqual([
        "workspace.projects.list",
      ]);
      expect(
        await page.evaluate(() => [
          (window as any).fixtureVoice.submits,
          (window as any).fixtureVoice.stops,
        ]),
      ).toEqual([0, 0]);
      expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await panel.getByRole("button", { name: "Compact voice companion", exact: true }).click();
      await expect(panel).toHaveAttribute("data-compact", "true");
      await expect(panel).toContainText("All projects");
      await panel.screenshot({
        path: join(captures, `${theme}-${width}-global-compact.png`),
        animations: "disabled",
      });
      await panel.getByRole("button", { name: "Expand voice companion", exact: true }).click();
      await page.evaluate(() =>
        (window as any).fixtureVoice.callbacks.error("Fixture connection unavailable.", true),
      );
      await expect(panel).toContainText("Fixture connection unavailable.");
      await panel.screenshot({
        path: join(captures, `${theme}-${width}-global-error.png`),
        animations: "disabled",
      });
      expect(errors).toEqual([]);
    });

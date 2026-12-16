import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

const output = join(process.cwd(), "temp/verification/2026-11-04-voice-controls");
test("the voice call shows running sessions and their subagents", async ({ page }) => {
  await mkdir(output, { recursive: true });
  await page.setViewportSize({ width: 800, height: 850 });
  await page.goto(
    "/tests/browser/voice/voice-visual-styles.html?theme=dark&global&working&live-agents",
  );
  await page.getByRole("button", { name: "Talk to Emir", exact: true }).click();
  const panel = page.locator("section[data-voice-state]");
  await panel.getByRole("button", { name: "Start voice", exact: true }).click();
  const counts = panel.getByRole("button", { name: /Working sessions: 1.*Active subagents: 1/ });
  await expect(counts).toBeVisible();
  await counts.click();
  await expect(counts).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Review export", { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: join(output, "live-agents.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(counts).toHaveAttribute("aria-expanded", "false");
});

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`voice controls and input feedback ${theme} ${width}`, async ({ page }) => {
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => {
      throw error;
    });
    await mkdir(output, { recursive: true });
    await writeFile(
      join(output, "README.md"),
      "# Voice control verification\n\nSynthetic microphone, session and native IPC fixtures. Captures exercise real React controls at both themes and widths. No acoustic, provider or installed-app acceptance.\n",
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/voice/voice-visual-styles.html?theme=${theme}&global&working`);
    await page.getByRole("button", { name: "Talk to Emir", exact: true }).click();
    const panel = page.locator("section[data-voice-state]");
    await panel.getByRole("button", { name: "Start voice", exact: true }).click();
    await expect(panel).toHaveAttribute("data-voice-state", "listening");
    const capture = async (name: string) => {
      const panelBounds = (await panel.boundingBox())!;
      // The open details are a panel of their own beside the companion.
      const side = panel.locator("aside[data-side]");
      // A long status ends in an ellipsis inside the panel instead of being cut at both edges.
      for (const line of await panel.locator("[data-call-stage] [role=status]").all()) {
        const bounds = await line.boundingBox();
        if (!bounds) continue;
        expect(bounds.x).toBeGreaterThanOrEqual(panelBounds.x);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(panelBounds.x + panelBounds.width);
      }
      const sideBounds = (await side.count()) ? (await side.boundingBox())! : undefined;
      if (sideBounds) {
        expect(sideBounds.x).toBeGreaterThanOrEqual(0);
        expect(sideBounds.x + sideBounds.width).toBeLessThanOrEqual(width);
      }
      for (const button of await panel.getByRole("button").all()) {
        if (!(await button.isVisible())) continue;
        const bounds = await button.boundingBox();
        const inSide = await button.evaluate((node) => Boolean(node.closest("aside[data-side]")));
        const owner = inSide ? sideBounds! : panelBounds;
        expect(bounds!.x).toBeGreaterThanOrEqual(owner.x);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(owner.x + owner.width);
      }
      return panel.screenshot({ path: join(output, `${theme}-${width}-${name}.png`) });
    };
    // The phone-style call screen drops the input meter: the voice core paints the level.
    await page.evaluate(() => ((window as any).fixtureVoice.audioLevel.current = 0));
    await expect(panel.getByRole("meter", { name: "Input" })).toHaveCount(0);
    await expect(panel.locator('canvas[data-call-art="orb"]')).toBeVisible();
    await capture("full-silent");
    await page.evaluate(() => ((window as any).fixtureVoice.audioLevel.current = 0.8));
    await capture("full-hearing");
    await panel.getByRole("button", { name: "Reply when I pause", exact: true }).click();
    await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
    await page.screenshot({ path: join(output, `${theme}-${width}-turn-menu.png`) });
    await page.getByRole("menuitemradio", { name: "I'll finish when ready", exact: true }).click();
    await panel.getByRole("button", { name: "Compact voice companion", exact: true }).click();
    // Finish turn and the speaker switch live in the More menu of the compact companion.
    const more = panel.getByRole("button", { name: "More voice options", exact: true });
    const finish = page.getByRole("menuitem", { name: "Finish turn", exact: true });
    await expect(
      panel.getByRole("button", { name: "Disconnect voice", exact: true }),
    ).toBeVisible();
    await capture("compact-hearing");
    await more.click();
    await expect(finish).toBeEnabled();
    await page.getByRole("menuitemcheckbox", { name: "Mute speaker", exact: true }).click();
    expect(await page.evaluate(() => (window as any).fixtureVoice.speakerMuted)).toBe(true);
    await panel.getByRole("button", { name: "Mute microphone", exact: true }).click();
    await expect(panel).toHaveAttribute("data-voice-state", "connected");
    await more.click();
    await expect(finish).toBeDisabled();
    await page.keyboard.press("Escape");
    await capture("compact-muted");
    expect(await page.evaluate(() => (window as any).fixtureVoice.connects)).toBe(1);
    expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await panel.getByRole("button", { name: "Mute microphone", exact: true }).click();
    await expect(panel).toHaveAttribute("data-voice-state", "listening");
    await capture("compact-reduced-motion");
    await panel.getByRole("button", { name: "Expand voice companion", exact: true }).click();
    await page.evaluate(() => ((window as any).fixtureVoice.audioLevel.current = 0.8));
    await expect(panel.getByRole("meter", { name: "Input" })).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await panel.getByRole("button", { name: "Disconnect voice", exact: true }).click();
    expect(await page.evaluate(() => (window as any).fixtureVoice.stops)).toBe(0);
    await page.goto(
      `/tests/browser/voice/voice-visual-styles.html?theme=${theme}&global&state=connecting`,
    );
    await page.getByRole("button", { name: "Talk to Emir", exact: true }).click();
    await panel.getByRole("button", { name: "Start voice", exact: true }).click();
    await expect(panel).toHaveAttribute("data-voice-state", "connecting");
    await capture("full-connecting");
    await page.goto(`/tests/browser/voice/voice-native-menu.html?theme=${theme}&compact=1&manual`);
    const frame = page.frameLocator('iframe[title="Synthetic native voice window"]');
    const proof = page.locator("[data-native-menu-proof]");
    await expect(frame.getByRole("button", { name: "Mute speaker", exact: true })).toBeVisible();
    expect(
      await frame.locator("main").evaluate((node) => node.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await proof.screenshot({ path: join(output, `${theme}-${width}-floating-compact.png`) });
    const floatingMore = frame.getByRole("button", { name: "More voice options", exact: true });
    const nativeMenu = page.getByRole("menu", { name: "Synthetic turn ending menu" });
    await floatingMore.click();
    await expect(nativeMenu).toBeVisible();
    await proof.screenshot({ path: join(output, `${theme}-${width}-floating-menu.png`) });
    await page.getByRole("button", { name: "Dismiss synthetic menu", exact: true }).click();
    await frame.getByRole("button", { name: "Mute speaker", exact: true }).click();
    expect(
      await frame
        .locator("body")
        .evaluate(() =>
          (window as any).fixtureOverlay.calls.some(
            (call: any) => call.args?.payload === "toggleSpeaker",
          ),
        ),
    ).toBe(true);
    await floatingMore.click();
    await nativeMenu.getByRole("menuitem", { name: "Expand voice companion", exact: true }).click();
    await expect(frame.locator("main")).not.toHaveAttribute("data-compact");
    await proof.screenshot({ path: join(output, `${theme}-${width}-floating-full.png`) });
    await frame.locator("body").evaluate(() =>
      (window as any).fixtureOverlay.emit({
        activity: [
          {
            id: "fixture-activity",
            name: "tasks.start",
            target: "Fixture project",
            projectPath: "/fixture",
            requestId: "fixture-request",
            startedAt: 0,
            elapsedMs: 1200,
            state: "running",
          },
        ],
      }),
    );
    // Running voice actions collapse into one trigger that opens the activity list.
    await frame.getByRole("button", { name: /Taking action/ }).click();
    await expect(frame.getByRole("dialog", { name: "Voice actions" })).toBeVisible();
    await expect(frame.getByText("Running", { exact: true })).toBeVisible();
    await proof.screenshot({ path: join(output, `${theme}-${width}-floating-activity.png`) });
    // The accessible name carries the action: "Stop waiting for <details>".
    await frame.getByRole("button", { name: /^Stop waiting for / }).click();
    expect(
      await frame
        .locator("body")
        .evaluate(() =>
          (window as any).fixtureOverlay.calls.some(
            (call: any) =>
              call.args?.event === "voice_overlay_activity_stop_waiting" &&
              call.args?.payload === "fixture-activity",
          ),
        ),
    ).toBe(true);
    await page.goto(
      `/tests/browser/voice/voice-visual-styles.html?theme=${theme}&global&pending-tool&push-to-talk`,
    );
    await page.getByRole("button", { name: "Talk to Emir", exact: true }).click();
    await panel.getByRole("button", { name: "Start voice", exact: true }).click();
    await panel.getByRole("button", { name: "Mute microphone", exact: true }).click();
    await expect(panel.getByText(/Hold .* to talk/)).toBeVisible();
    await expect(panel.getByText(/Hold .* to talk/)).not.toContainText("{");
    await expect(panel.getByText(/Hold .* to talk/)).toContainText("Q");
    await capture("push-to-talk-ready");
    await page.keyboard.down("Control");
    await page.keyboard.down("Shift");
    await page.keyboard.down("q");
    await expect
      .poll(() => page.evaluate(() => (window as any).fixtureVoice.pushToTalkStarts))
      .toBe(1);
    await capture("push-to-talk-held");
    await page.keyboard.up("q");
    await page.keyboard.up("Shift");
    await page.keyboard.up("Control");
    expect(await page.evaluate(() => (window as any).fixtureVoice.pushToTalkEnds)).toBe(1);
    await expect(
      panel.getByRole("button", { name: "Mute microphone", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => (window as any).fixtureVoice.speech("List projects"));
    // Running voice actions are one button that opens the details panel on its Actions tab.
    await panel.getByRole("button", { name: /Taking action/ }).click();
    const actions = panel.getByRole("tabpanel", { name: "Actions" });
    await expect(actions.getByText("Running", { exact: true })).toBeVisible();
    await capture("activity-running");
    await actions.getByRole("button", { name: /^Stop waiting for / }).click();
    await expect(
      page.getByText("Result unknown. Check before retrying.", { exact: true }),
    ).toBeVisible();
    await capture("activity-uncertain");
    await page.evaluate(() =>
      (window as any).fixtureVoice.finishTool({ status: "completed", projects: [] }),
    );
    if (!(await actions.isVisible()))
      await panel.getByRole("button", { name: /Voice actions/ }).click();
    await expect(actions.getByText("Done", { exact: true })).toBeVisible();
    await capture("activity-returned");
  });

// The Assistant owns identity. An old device persona may still sit in storage; the companion and
// Voice settings follow the Host profile and open the Assistant for changes.
test("companion identity follows the Assistant profile, not the legacy device persona", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "bycoda.voice.persona",
      JSON.stringify({ status: "configured", name: "Legacy name", rules: "Legacy owner rule" }),
    );
    (window as any).assistantNavigation = [];
    window.addEventListener("bycoda:open-assistant", (event) =>
      (window as any).assistantNavigation.push((event as CustomEvent).detail),
    );
  });
  await page.goto("/tests/browser/voice/voice-visual-styles.html?theme=dark");
  await expect(page.locator('[data-setting-id="voice-persona"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Assistant settings", exact: true }).click();
  expect(await page.evaluate(() => (window as any).assistantNavigation)).toEqual([
    { tab: "settings" },
  ]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Talk to Emir", exact: true }).click();
  await expect(
    page
      .locator("section[data-voice-state]")
      .getByRole("heading", { name: "Assistant Emir", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Legacy name")).toHaveCount(0);
});

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

const captures = join(process.cwd(), "temp/verification/2026-10-24-voice-setup");
const recoveryCaptures = join(process.cwd(), "temp/verification/voice-setup-recovery");

async function assertVoiceRows(region: Locator) {
  const problems = () =>
    region.evaluate((root) => {
      const issues: string[] = [];
      const bounds = root.getBoundingClientRect();
      const labelStarts = new Map<Element, number>();
      for (const row of root.querySelectorAll<HTMLElement>(".settings-row")) {
        const box = row.getBoundingClientRect();
        if (!box.width || !box.height || !row.checkVisibility()) continue;
        const name = row.dataset.settingId ?? row.textContent?.trim().slice(0, 40);
        if (box.left < bounds.left - 1 || box.right > bounds.right + 1)
          issues.push(`${name}: row outside content`);
        const label = row.querySelector(":scope > .settings-row-label")?.getBoundingClientRect();
        if (label && row.parentElement) {
          const start = labelStarts.get(row.parentElement) ?? label.left;
          labelStarts.set(row.parentElement, start);
          if (Math.abs(label.left - start) > 1) issues.push(`${name}: misaligned label`);
        }
        const control = row
          .querySelector(":scope > .settings-row-control")
          ?.getBoundingClientRect();
        if (
          label &&
          control &&
          Math.min(label.right, control.right) > Math.max(label.left, control.left) + 1 &&
          Math.min(label.bottom, control.bottom) > Math.max(label.top, control.top) + 1
        )
          issues.push(`${name}: overlapping label and control`);
        for (const field of row.querySelectorAll<HTMLElement>(
          "button,input,textarea,[role='radiogroup']",
        )) {
          const rect = field.getBoundingClientRect();
          if (
            !rect.width ||
            !rect.height ||
            getComputedStyle(field).opacity === "0" ||
            !field.checkVisibility({ visibilityProperty: true })
          )
            continue;
          if (
            rect.left < box.left - 1 ||
            rect.right > box.right + 1 ||
            rect.top < box.top - 1 ||
            rect.bottom > box.bottom + 1
          )
            issues.push(
              `${name}: ${field.getAttribute("aria-label") ?? field.tagName} outside row`,
            );
        }
      }
      return issues;
    });
  await expect.poll(problems).toEqual([]);
}

/** The one-word status in the Setup row. */
const setupStatus = (group: Locator, text: string) =>
  group.locator('[data-setting-id="voice-setup"]').getByText(text, { exact: true });

// Starts dark so 560, the width that only ever ran dark, keeps its theme.
for (const { theme, width } of [
  ...themeByWidth([1280, 800, 560], "dark"),
  ...themeByWidth([1280, 800], "light"),
]) {
  test(`voice settings compact geometry and shared assistant route ${theme} ${width}`, async ({
    page,
  }) => {
    const region = await openVoice(page, "ready", theme, width);
    const output = join(process.cwd(), "temp/verification/voice-settings");
    await mkdir(output, { recursive: true });
    const capture = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: join(output, `${theme}-${width}-${name}.png`),
        animations: "disabled",
      });
    };
    await expect(setupStatus(region, "Ready")).toBeVisible();
    const assistant = region
      .locator(".settings-group")
      .filter({ has: page.locator('[data-setting-id="voice-companion"]') });
    await expect(
      assistant
        .locator(".settings-group-heading")
        .getByRole("button", { name: "Assistant settings", exact: true }),
    ).toBeVisible();
    expect(
      await assistant
        .locator("[data-setting-id]")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-setting-id"))),
    ).toEqual([
      "voice-companion",
      "voice-mode",
      "voice-engine",
      "voice-speaker",
      "voice-device",
      "voice-setup",
    ]);
    const activation = region.locator(".settings-group").filter({ hasText: "Voice activation" });
    await expect(activation.locator('[data-setting-id="voice-idle-sleep"]')).toBeVisible();
    await expect(activation.locator('[data-setting-id="voice-wake"]')).toBeVisible();
    await assertVoiceRows(region);
    await capture("top");
    const reply = region.locator('[data-setting-id="voice-reply-mode"]');
    const notices = region.locator('[data-setting-id="voice-reply-auto-speech"]');
    const hold = region.getByRole("switch", { name: "Hold background updates", exact: true });
    await expect(hold).toBeVisible();
    await expect(
      region.locator(
        '[data-setting-id="voice-reply-auto-speech"] + [data-setting-id="voice-hold-announcements"]',
      ),
    ).toContainText("work updates and briefings");
    const progress = notices.getByRole("checkbox", { name: "Progress" });
    await expect(progress).not.toBeChecked();
    await expect(notices.getByRole("checkbox", { name: "Completed" })).toBeChecked();
    await progress.click();
    await expect
      .poll(() =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem("bycoda.voice")!).replyAutoSpeech?.progress,
        ),
      )
      .toBe(true);
    await capture("notices");
    await reply.getByRole("radio", { name: "Never", exact: true }).click();
    await expect(reply.getByRole("radio", { name: "Never", exact: true })).toBeChecked();
    await expect(notices).toHaveCount(0);
    await expect(hold).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("bycoda.voice")!).replyMode))
      .toBe("silent");
    await capture("reply-mode");
    await reply.getByRole("radio", { name: "Always", exact: true }).click();
    await expect(reply.getByRole("radio", { name: "Always", exact: true })).toBeChecked();
    await expect(hold).toBeVisible();
    await assertVoiceRows(region);
    // The Assistant owns identity: Voice settings has no persona, style dialog or appearance fold.
    await expect(region.locator('[data-setting-id="voice-persona"]')).toHaveCount(0);
    await expect(region.locator('[data-setting-id="voice-style"]')).toHaveCount(0);
    await expect(region.getByRole("button", { name: "Customize", exact: true })).toHaveCount(0);
    await expect(
      region.getByRole("button", { name: "Appearance and voice style", exact: true }),
    ).toHaveCount(0);
    const wake = region.locator('[data-setting-id="voice-wake"]').getByRole("switch");
    const wakeField = region.locator('[data-setting-id="voice-wake-phrase"]').getByRole("textbox");
    // Rare choices are shown in place: no More options fold; the phrase field follows its switch.
    await expect(wake).toBeVisible();
    await expect(wakeField).not.toBeVisible();
    await wake.check();
    await wakeField.fill("Hey Emir");
    await wakeField.press("Enter");
    await expect(wakeField).toHaveValue("Hey Emir");
    await wakeField.scrollIntoViewIfNeeded();
    await capture("wake-phrase");
    await wake.uncheck();
    await expect(wakeField).not.toBeVisible();
    await assertVoiceRows(region);
    for (const [name, id] of [
      ["engine-expanded", "voice-device"],
      ["conversation-expanded", "voice-turn-silence"],
      ["activation-expanded", "voice-idle-sleep"],
      ["appearance-expanded", "voice-visual-style"],
    ]) {
      await region.locator(`[data-setting-id="${id}"]`).scrollIntoViewIfNeeded();
      await capture(name);
    }
    // The last option of the visual style chooser.
    const style = region.locator('[data-setting-id="voice-visual-style"]');
    await expect(style).toContainText("voice pill");
    await expect(region.locator('[data-setting-id="voice-call-visual"]')).toContainText(
      "expand the call",
    );
    const picker = style.getByRole("button", { name: /^Compact indicator:/ });
    const collapsed = await picker.isVisible();
    if (collapsed) await picker.click();
    const last = collapsed
      ? page.getByRole("option", { name: "Orb", exact: true })
      : style.getByRole("radio", { name: "Orb", exact: true });
    await last.scrollIntoViewIfNeeded();
    expect(
      await last.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !!hit && (hit === element || element.contains(hit));
      }),
    ).toBe(true);
    if (collapsed) await page.keyboard.press("Escape");
    await region.getByRole("button", { name: /^Reply voice:/ }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    const popup = (await page.getByRole("listbox").boundingBox())!;
    expect(popup.x).toBeGreaterThanOrEqual(0);
    expect(popup.x + popup.width).toBeLessThanOrEqual(width + 1);
    await capture("voice-picker");
    await page.keyboard.press("Escape");
    const provider = region.getByRole("button", { name: /^Voice provider:/ });
    await provider.click();
    await page.getByRole("option", { name: "Grok Voice", exact: true }).click();
    await assertVoiceRows(region);
    await region.locator('[data-setting-id="voice-mode"]').scrollIntoViewIfNeeded();
    await capture("grok");
    await region.getByRole("button", { name: /^Speaker:/ }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await capture("grok-speaker-picker");
    await page.keyboard.press("Escape");
    await provider.click();
    await page.getByRole("option", { name: "OpenAI Realtime", exact: true }).click();
    // The turn-detection consent stays visible without a nested disclosure.
    await assertVoiceRows(region);
    await region.locator('[data-setting-id="voice-semantic-vad"]').scrollIntoViewIfNeeded();
    await expect(
      region
        .locator('[data-setting-id="voice-semantic-vad"]')
        .getByText(/Sends live microphone audio to OpenAI/),
    ).toBeVisible();
    await capture("openai-turn-detection");
    const experimental = region.getByRole("switch", {
      name: "Experimental OpenAI turn detection",
      exact: true,
    });
    const turnEnd = region.getByRole("button", { name: /^Wait before replying:/ });
    await expect(experimental).not.toBeChecked();
    await turnEnd.click();
    await page.getByRole("option", { name: "I end my turn", exact: true }).click();
    await expect(experimental).toBeDisabled();
    await region.locator('[data-setting-id="voice-semantic-vad"]').scrollIntoViewIfNeeded();
    await capture("openai-manual-disabled");
    await turnEnd.click();
    await page.getByRole("option", { name: "Natural pause", exact: true }).click();
    await expect(experimental).toBeEnabled();
    await experimental.check();
    await expect(experimental).toBeChecked();
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("bycoda.voice")!).experimentalSemanticVad,
      ),
    ).toBe(true);
    await capture("openai-opt-in");
    await region.getByRole("button", { name: "Assistant settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /^Settings/ });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("tab", { name: "Personal", exact: true }).click();
    await expect(
      dialog.getByRole("textbox", { name: "Assistant name", exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("radiogroup", { name: "How often to use your name", exact: true }),
    ).not.toBeVisible();
    await assertVoiceRows(dialog);
    await capture("assistant-personal");
    await dialog.getByRole("tab", { name: "Access", exact: true }).click();
    await assertVoiceRows(dialog);
    await expect(
      dialog.getByRole("switch", { name: "Physical input", exact: true }),
    ).not.toBeVisible();
    await capture("assistant-access");
    // The 24/7 readiness checklist is a closed fold on the Work tab.
    await dialog.getByRole("tab", { name: "Work", exact: true }).click();
    await dialog.locator("summary").filter({ hasText: "Ready for 24/7" }).click();
    const footer = dialog.getByRole("button", { name: "Save", exact: true });
    await expect(footer).toBeVisible();
    const checks = dialog.locator("summary").filter({ hasText: "All checks" });
    await checks.scrollIntoViewIfNeeded();
    const checkBox = (await checks.boundingBox())!;
    const footerBox = (await footer.boundingBox())!;
    expect(checkBox.y + checkBox.height).toBeLessThan(footerBox.y);
    expect(
      await checks.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !!hit && (hit === element || element.contains(hit));
      }),
    ).toBe(true);
    await capture("assistant-access-bottom");
  });
}

async function openVoice(
  page: Page,
  fixture: string,
  theme = "dark",
  width = 1280,
  lang = "en",
  enabled = true,
  desktop = false,
) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript((enabled) => {
    localStorage.setItem(
      "bycoda.voice",
      JSON.stringify({
        enabled,
        natural: true,
        dictationEnabled: true,
        python: "",
        whisperPath: "",
        ttsPath: "",
      }),
    );
  }, enabled);
  await page.goto(
    `/tests/browser/settings/settings.html?section=voice&voice=${fixture}&theme=${theme}&lang=${lang}${desktop ? "&desktop&desktop-enabled&desktop-priority" : ""}`,
  );
  // Voice has its own page; its groups share one topics container.
  return page
    .locator(".settings-topics")
    .filter({ has: page.locator('[data-setting-id="voice-companion"]') });
}

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 800]) {
    test(`computer use shortcut and provider drag ${theme} ${width}`, async ({ page }) => {
      const voice = await openVoice(page, "ready", theme, width, "en", true, true);
      const shortcut = voice.locator(".settings-row").filter({ hasText: "Computer use" });
      await expect(voice.getByText("ChatGPT Computer Use")).toHaveCount(0);
      const output = join(process.cwd(), "temp/verification/voice-settings");
      await mkdir(output, { recursive: true });
      await expect(setupStatus(voice, "Ready")).toBeVisible();
      await shortcut.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(output, `${theme}-${width}-shortcut.png`),
        animations: "disabled",
      });
      await shortcut.getByRole("button", { name: "Open settings" }).click();
      const tools = page.locator('[data-settings-section="computerUse"]');
      const list = tools.getByRole("list", { name: "Priority" });
      const grip = list.getByRole("button", { name: "Move ChatGPT Computer Use" });
      await expect(grip).toBeVisible();
      await expect(
        tools.locator(".settings-row").filter({ hasText: "Helper" }).first(),
      ).toContainText("Ready");
      const byPilot = tools.locator('[data-setting-id="computer-use-bypilot"]');
      await expect(byPilot).toContainText("ByPilot");
      await expect(byPilot).toContainText("Ready");
      await expect(tools.getByText("Screen recording", { exact: true })).toHaveCount(0);
      await expect(tools.getByText("Accessibility", { exact: true })).toHaveCount(0);
      await expect(list.getByRole("combobox")).toHaveCount(0);
      await grip.dragTo(list.getByRole("button", { name: "Move agent-desktop" }), {
        targetPosition: { x: 10, y: 22 },
      });
      await expect(list.getByRole("listitem").last()).toContainText("ChatGPT Computer Use");
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: join(output, `${theme}-${width}-computer-use.png`),
        animations: "disabled",
      });
      await tools.getByRole("button", { name: "Save", exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as Window & { __desktopFixtureConfiguration?: { providerOrder?: string[] } })
                .__desktopFixtureConfiguration?.providerOrder,
          ),
        )
        .toEqual(["cua-driver", "agent-desktop", "chatgpt"]);
      await expect(grip).toBeEnabled();
      await grip.press("Alt+ArrowUp");
      await expect(list.getByRole("listitem").nth(1)).toContainText("ChatGPT Computer Use");
      await tools.getByRole("button", { name: "Discard", exact: true }).click();
      await expect(list.getByRole("listitem").last()).toContainText("ChatGPT Computer Use");
      await expect(tools.getByText("Ask every time", { exact: true })).toBeVisible();
      await tools.getByRole("button", { name: "Assistant settings", exact: true }).click();
      await expect(
        page
          .getByRole("dialog", { name: /^Settings/ })
          .getByRole("tab", { name: "Access", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
    });
  }
}

test("voice provider offers only Local and Install without sign-ins or local files", async ({
  page,
}) => {
  const region = await openVoice(page, "missing");
  await expect(region.getByRole("button", { name: "Install", exact: true })).toBeVisible();
  await region.getByRole("button", { name: "Voice provider: Local" }).click();
  await expect(page.getByRole("option")).toHaveText(["Local"]);
  await page.screenshot({ path: "temp/verification/voice-settings/local-only.png" });
});

test("Windows dictation shows the Turkish physical key and keeps sending opt-in per mode", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32" });
    Object.defineProperty(navigator, "keyboard", {
      value: Object.assign(new EventTarget(), {
        getLayoutMap: async () => new Map([["Slash", "."]]),
      }),
    });
    localStorage.setItem(
      "bycoda.keybindingOverrides",
      JSON.stringify({ "Voice: Dictate": { shortcut: "Control+Option+Slash" } }),
    );
  });
  await openVoice(page, "ready");
  await page.getByRole("tab", { name: "Dictation", exact: true }).click();
  await expect(page.locator('[data-setting-id="dictation-key"]')).toContainText("Ctrl+Alt+.");
  const second = page.getByRole("switch", { name: "Send on second press" });
  await expect(second).not.toBeChecked();
  await second.check();
  const mode = page.locator('[data-setting-id="dictation-mode"]');
  await mode.getByText("Hold to start", { exact: true }).click();
  await page.getByRole("option", { name: "Push to talk" }).click();
  await expect(second).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Send on release" })).not.toBeChecked();
});

test("dictation opens its own settings page and keeps the assistant enabled", async ({ page }) => {
  await openVoice(page, "ready");
  await expect(page.locator('[data-setting-id="dictation-enabled"]')).toHaveCount(0);
  await page.getByRole("tab", { name: "Dictation", exact: true }).click();
  const dictation = page.locator(".settings-topics").filter({
    has: page.locator('[data-setting-id="dictation-enabled"]'),
  });
  await expect(dictation.getByRole("switch", { name: "Dictation", exact: true })).toBeChecked();
  await expect(page.locator('[data-setting-id="voice-companion"]')).toHaveCount(0);
  await expect(dictation.locator('[data-setting-id="voice-microphone-input"]')).toBeVisible();
  await dictation.getByRole("switch", { name: "Dictation", exact: true }).uncheck();
  await page.getByRole("tab", { name: "Voice assistant", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Voice assistant", exact: true })).toBeChecked();
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`dictation settings geometry ${theme} ${width}`, async ({ page }) => {
    await openVoice(page, "ready", theme, width);
    await page.getByRole("tab", { name: "Dictation", exact: true }).click();
    const region = page.locator(".settings-topics").filter({
      has: page.locator('[data-setting-id="dictation-enabled"]'),
    });
    await expect(region.getByRole("switch", { name: "Dictation", exact: true })).toBeChecked();
    await expect(setupStatus(region, "Ready")).toBeVisible();
    await assertVoiceRows(region);
    const output = join(process.cwd(), "temp/verification/voice-settings");
    await mkdir(output, { recursive: true });
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(output, `${theme}-${width}-dictation.png`) });
    await region.getByText("Manage models", { exact: true }).click();
    const variants = ["Whisper Small (Faster Whisper)", "Whisper Small (GGUF)"];
    for (const name of variants)
      await expect(region.getByText(name, { exact: true })).toBeVisible();
    await region
      .locator('[data-setting-id="dictation-local-models"]')
      .getByRole("button", { name: /^Model:/ })
      .click();
    for (const name of variants)
      await expect(page.getByRole("option", { name, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await region.getByText("Manage models", { exact: true }).click();
    await region.getByRole("switch", { name: "Clean up text with Codex" }).check();
    await region.locator('[data-setting-id="dictation-dictionary"]').scrollIntoViewIfNeeded();
    await assertVoiceRows(region);
    await page.screenshot({ path: join(output, `${theme}-${width}-dictation-text.png`) });
  });
}

test("settings search takes wake up to voice activation", async ({ page }) => {
  const region = await openVoice(page, "ready");
  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Search settings", exact: true });
  await search.fill("wake up");
  await expect(page.getByRole("option").first()).toContainText("Wake and sleep phrases");
  await search.press("Enter");
  await expect(region.locator('[data-setting-id="voice-wake"]').getByRole("switch")).toBeFocused();
});

test("disabled voice hides assistant controls and search results but keeps the switch", async ({
  page,
}) => {
  const region = await openVoice(page, "ready", "dark", 1280, "en", false);
  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Search settings", exact: true });
  await search.fill("wake up");
  await expect(page.getByRole("option", { name: /Wake and sleep phrases/ })).toHaveCount(0);
  await search.press("Escape");
  await expect(
    region.locator('[data-setting-id="voice-companion"]').getByRole("switch"),
  ).toBeVisible();
  await expect(region.locator('[data-setting-id="voice-microphone-input"]')).toHaveCount(0);
  await expect(region.locator('[data-setting-id="voice-wake-phrase"]')).toHaveCount(0);
});

for (const { theme, width } of themeByWidth([390, 800, 1280])) {
  test(`voice setup keeps install and find actions visible: ${theme} ${width}`, async ({
    page,
  }, testInfo) => {
    const group = await openVoice(page, "missing", theme, width);
    await expect(setupStatus(group, "Setup needed")).toHaveCount(0);
    await expect(
      group
        .locator('[data-setting-id="voice-setup"] .settings-row-label')
        .getByRole("button", { name: "Technical details" }),
    ).toBeVisible();
    await expect(group.getByRole("button", { name: "Install", exact: true })).toBeVisible();
    // Locate files is one visible action, not a one-item menu.
    const locate = group.getByRole("button", { name: "Locate files", exact: true });
    await expect(locate).toBeVisible();
    await expect(
      group.getByRole("button", { name: "More voice setup actions", exact: true }),
    ).toHaveCount(0);
    await expect(group).not.toContainText("faster-whisper");
    await expect(group).not.toContainText("pip install");
    await expect(group).not.toContainText("Missing:");
    // Existing-file paths live in the Locate dialog; the setup group itself has no text fields.
    await expect(
      group.getByRole("group", { name: "Setup", exact: true }).getByRole("textbox"),
    ).toHaveCount(0);
    await group.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await mkdir(recoveryCaptures, { recursive: true });
    const status = page
      .locator(".settings-group")
      .filter({ has: page.locator('[data-setting-id="voice-companion"]') });
    await status.screenshot({
      path: join(recoveryCaptures, `voice-missing-${theme}-${width}.png`),
    });
    await locate.click();
    const dialog = page.getByRole("dialog", { name: "Locate voice files", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Python", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Automatic detection" })).toHaveCount(0);
    await dialog.screenshot({
      path: join(recoveryCaptures, `voice-locate-${theme}-${width}.png`),
    });
    await page.keyboard.press("Escape");
    const bounds = await status.boundingBox();
    await testInfo.attach("setup-bounds", {
      body: JSON.stringify({ theme, width, height: bounds!.height }),
      contentType: "application/json",
    });
    // Core controls stay visible; optional processing and visual controls unfold below.
    expect(bounds!.height).toBeLessThan(width < 600 ? 1040 : 680);
    const saved = await page.evaluate(() => localStorage.getItem("bycoda.voice"));
    await expect(group.getByRole("button", { name: /^Wait before replying:/ })).toBeVisible();
    await expect(group.getByRole("switch", { name: "Memory", exact: true })).toBeVisible();
    const visualStyle = group
      .getByRole("button", { name: /^Compact indicator:/ })
      .or(group.getByRole("radiogroup", { name: "Compact indicator", exact: true }));
    await expect(visualStyle).toBeVisible();
    await expect(group.getByRole("radiogroup", { name: "Processing", exact: true })).toBeVisible();
    // Settings owns an inner scroller: viewport captures at both ends show every row.
    await page.screenshot({ path: testInfo.outputPath(`voice-top-${theme}-${width}.png`) });
    await visualStyle.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`voice-bottom-${theme}-${width}.png`) });
    expect(await page.evaluate(() => localStorage.getItem("bycoda.voice"))).toBe(saved);
    expect(
      await page.evaluate(() => sessionStorage.getItem("fixture-voice-install-request")),
    ).toBeNull();
  });
}

// Routing and persistence only: neither the theme nor the width changes what this asserts.
test("memory routes to the Assistant and its device switch stays saved", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).assistantNavigation = [];
    window.addEventListener("bycoda:open-assistant", (event) =>
      (window as any).assistantNavigation.push((event as CustomEvent).detail),
    );
  });
  const region = await openVoice(page, "ready", "light");
  const row = region.locator('[data-setting-id="voice-memory"]');
  await row.getByRole("button", { name: /^\d+ notes?$/ }).click();
  expect((await page.evaluate(() => (window as any).assistantNavigation)).at(-1)).toEqual({
    tab: "memory",
  });
  // Notes are managed in the Assistant; Voice settings opens no memory dialog of its own.
  await expect(page.getByRole("dialog", { name: "Companion memory", exact: true })).toHaveCount(0);
  await row.getByRole("switch", { name: "Memory", exact: true }).click();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("bycoda.voice.memory")!).enabled),
  ).toBe(false);
  await page.reload();
  await expect(
    page
      .locator('[data-setting-id="voice-memory"]')
      .getByRole("switch", { name: "Memory", exact: true }),
  ).not.toBeChecked();
});

test("voice install finishes in place using a simulated job", async ({ page }) => {
  const group = await openVoice(page, "missing");
  await group.getByRole("button", { name: "Install", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("fixture-voice-install-request")))
    .not.toBeNull();
  await expect(setupStatus(group, "Ready")).toBeVisible({ timeout: 15_000 });
  await expect(group.getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("bycoda.voice")!).python))
    .toBe("/fixture/voice/bin/python");
  await mkdir(captures, { recursive: true });
  await group.screenshot({ path: join(captures, "voice-ready-dark-1280.png") });
});

test("stalled detection keeps Install available and ends with a retry", async ({ page }) => {
  // The Voice page also has an unrelated model-list retry; the setup retry lives in the Voice setup group.
  const group = (await openVoice(page, "stalled", "dark", 390)).getByRole("group", {
    name: "Setup",
    exact: true,
  });
  await expect(group.getByText("Checking…", { exact: true })).toBeVisible();
  await expect(group.getByRole("button", { name: "Install", exact: true })).toBeVisible();
  await expect(group.getByRole("button", { name: "Try again", exact: true })).toBeVisible({
    timeout: 25_000,
  });
  await expect(group.getByText("Checking…", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("voice locations are optional, keyboard accessible and return focus", async ({ page }) => {
  const group = await openVoice(page, "missing", "dark", 390);
  await group.getByRole("button", { name: /^Reply voice:/ }).click();
  await page.getByRole("option", { name: "High quality (VoxCPM2)", exact: true }).click();
  const locate = group.getByRole("button", { name: "Locate files", exact: true });
  await locate.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Locate voice files", exact: true });
  await expect(dialog).toBeVisible();
  // Empty fields mean automatic detection; the dialog has no extra reset button.
  await expect(dialog.getByRole("textbox", { name: "Python", exact: true })).toHaveAttribute(
    "placeholder",
    "Automatic detection",
  );
  await expect(dialog.getByRole("textbox", { name: "Python", exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Speech recognition model", exact: true }),
  ).toBeVisible();
  const model = dialog.getByRole("textbox", { name: "Natural voice model", exact: true });
  await expect(model).toBeVisible();
  await model.fill("/fixture/existing/model");
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("bycoda.voice")!).ttsPath))
    .toBe("/fixture/existing/model");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await mkdir(captures, { recursive: true });
  await dialog.screenshot({ path: join(captures, "voice-locate-dark-390.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(locate).toBeFocused();
});

test("connection failure offers a retry instead of installation instructions", async ({ page }) => {
  const group = await openVoice(page, "error");
  await expect(group.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await expect(group.getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
  await expect(group).not.toContainText("pip install");
  await mkdir(captures, { recursive: true });
  await group.screenshot({ path: join(captures, "voice-connection-error-dark-1280.png") });
});

test("an ongoing installation resumes with progress and prevents duplicate actions", async ({
  page,
}) => {
  const group = await openVoice(page, "installing", "light", 390);
  await expect(
    group.getByText("You can leave this page. Setup will continue.", { exact: true }),
  ).toBeVisible();
  await expect(group.getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
  await expect(group.getByRole("button", { name: "Locate files", exact: true })).toHaveCount(0);
  await expect(group.getByRole("switch", { name: "Voice assistant", exact: true })).toBeDisabled();
  await mkdir(captures, { recursive: true });
  await group.screenshot({ path: join(captures, "voice-installing-light-390.png") });
});

test("Turkish voice setup keeps the same simple actions at a narrow width", async ({ page }) => {
  const group = await openVoice(page, "missing", "dark", 390, "tr");
  await expect(setupStatus(group, "Kurulum gerekli")).toHaveCount(0);
  await expect(group.getByRole("button", { name: "Kur", exact: true })).toBeVisible();
  await expect(group.getByRole("button", { name: "Dosyaları seç", exact: true })).toBeVisible();
  await expect(group).not.toContainText("faster-whisper");
  await expect(group).not.toContainText("pip install");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await mkdir(captures, { recursive: true });
  await group.screenshot({ path: join(captures, "voice-missing-dark-390-tr.png") });
});

// Fixture state and saved settings only: the theme changes nothing this asserts.
test("voice processing choice and GPU upgrade offer", async ({ page }) => {
  const group = await openVoice(page, "cpu-only", "light");
  await expect(setupStatus(group, "Ready")).toBeVisible();
  // The default Natural voice (Supertonic) runs on the CPU: no GPU offer.
  await expect(group.getByRole("button", { name: "Install GPU support", exact: true })).toHaveCount(
    0,
  );
  await group.getByRole("button", { name: /^Reply voice:/ }).click();
  await page.getByRole("option", { name: "High quality (VoxCPM2)", exact: true }).click();
  await expect(setupStatus(group, "Ready")).toBeVisible();
  await expect(group.getByText("NVIDIA GeForce RTX 4070", { exact: false })).toBeVisible();
  await expect(
    group.getByRole("button", { name: "Install GPU support", exact: true }),
  ).toBeVisible();
  await group.scrollIntoViewIfNeeded();
  const gpuCaptures = join(process.cwd(), "temp/verification/2026-10-31-voice-gpu");
  await mkdir(gpuCaptures, { recursive: true });
  await group.screenshot({ path: join(gpuCaptures, "voice-gpu-offer-light-1280.png") });
  await group.getByRole("radio", { name: "CPU", exact: true }).click();
  await expect(group.getByRole("button", { name: "Install GPU support", exact: true })).toHaveCount(
    0,
  );
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("bycoda.voice")!).device)).toBe(
    "cpu",
  );
});

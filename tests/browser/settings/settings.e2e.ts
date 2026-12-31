import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

// Browser fixture for the native nested sandbox contract; this does not establish native WebView acceptance.
function offlineBackground(source: string) {
  const guard = readFileSync(
    new URL("../../../src-tauri/src/html_preview/background_guard.js", import.meta.url),
    "utf8",
  );
  const inner = `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><script>${guard}</script>${source}`;
  const escaped = inner
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src 'none'; connect-src 'none'; frame-src about:; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden}</style><iframe title="Background" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe>`;
}

for (const { theme, width } of themeByWidth([1280])) {
  test(`appearance model speed follows the selected model ${theme} ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceGeneration&appearanceModelSpeed`,
    );
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const studio = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    await studio.locator("[data-model-picker-presentation]").click();
    const picker = page.locator("[data-model-panel]");
    const speed = picker.getByRole("radiogroup", { name: "Speed", exact: true });
    const ultrafast = speed.getByRole("radio", { name: "Ultrafast", exact: true });
    await expect(ultrafast).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`appearance-model-speed-${theme}-${width}.png`),
      animations: "disabled",
    });
    await expect(picker.locator("[data-setting-id]")).toHaveCount(1);
    await expect(picker.getByRole("tab", { name: "Agents" })).toHaveCount(0);
    await ultrafast.click();
    await expect(ultrafast).toHaveAttribute("aria-checked", "true");
    await expect(studio.locator("[data-model-picker-presentation]")).toContainText("Ultrafast");

    await picker.getByRole("option", { name: /GPT-6\.2-Astra/i }).click();
    await expect(picker.locator('[data-setting-id="serviceTier"]')).toBeVisible();
    await expect(speed.getByRole("radio", { name: "Fast", exact: true })).toBeVisible();
    await expect(ultrafast).toHaveCount(0);
    await picker.getByRole("option", { name: /without speed/i }).click();
    await expect(picker.locator("[data-model-settings]")).toHaveCount(0);
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`custom backgrounds retain choices and render scoped controls: ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      localStorage.setItem("bycoda.chatBackgroundPath", "/fixture/scene.html");
      localStorage.setItem("bycoda.decorativeMotion.v1", "1");
      localStorage.setItem(
        "bycoda.chatBackgroundHistory.v1",
        JSON.stringify({ global: ["/fixture/scene.html", "/fixture/video.mp4"] }),
      );
      localStorage.setItem(
        "bycoda:project-chat-backgrounds",
        JSON.stringify({
          "/fixture/project": {
            path: "/fixture/scene.html",
            emptyOpacity: 0.3,
            sessionOpacity: 0.2,
            scope: "all",
            effect: "none",
          },
        }),
      );
    });
    await page.route("http://background-preview.test/**", async (route) => {
      const token = new URL(route.request().url()).pathname.split("/")[1];
      const source = await page
        .evaluate((id) => (window as any).__backgroundScenes?.[id] ?? "", token)
        .catch(() => null);
      if (source === null) {
        await route.abort();
        return;
      }
      await route.fulfill({ contentType: "text/html", body: offlineBackground(source) });
    });
    const base = `/tests/browser/settings/settings.html?backgroundProbe&theme=${theme}&lang=en`;
    await page.goto(`${base}&section=appearance`);
    await page.getByRole("tab", { name: "Background", exact: true }).click();
    await page
      .getByRole("listitem")
      .filter({ has: page.getByText("Chat background", { exact: true }) })
      .getByRole("button")
      .first()
      .click();
    const group = page.locator('[data-setting-id="chat-background"]');
    await expect(group).toBeVisible();
    // A set background offers Replace and Remove; the empty "Choose background" tile is gone.
    await expect(group.getByRole("button", { name: "Replace", exact: true })).toBeVisible();
    await expect(group.getByRole("button", { name: "Choose background", exact: true })).toHaveCount(
      0,
    );
    // Library cards draw their own scene thumbnails, so count only the applied background's frame.
    const appliedFrames = () =>
      group
        .locator("iframe")
        .evaluateAll(
          (frames) => frames.filter((frame) => !frame.closest('[aria-label="Library"]')).length,
        );
    await expect.poll(appliedFrames).toBe(1);
    await group.screenshot({
      path: `temp/verification/custom-backgrounds/appearance-${theme}-${width}.png`,
    });
    await group.getByRole("button", { name: "Remove", exact: true }).click();
    await expect.poll(appliedFrames).toBe(0);
    // The empty state has exactly one chooser: the drop tile, with no second button beside it.
    await expect(group.getByRole("button", { name: "Choose background", exact: true })).toHaveCount(
      1,
    );
    await expect(group.getByRole("button", { name: "Replace", exact: true })).toHaveCount(0);
    // The library keeps a removed background, so it can be applied again from there.
    await group
      .getByRole("list", { name: "Library", exact: true })
      .getByRole("button", { name: "Live scene", exact: true })
      .first()
      .click();
    await expect.poll(appliedFrames).toBe(1);
    await page.goto(`${base}&backgroundProject`);
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(1);
    await page.screenshot({
      path: `temp/verification/custom-backgrounds/project-${theme}-${width}.png`,
    });
    await page.goto(`${base}&backgroundChat`);
    await expect(page.locator("iframe")).toHaveCount(1);
    await page.screenshot({
      path: `temp/verification/custom-backgrounds/chat-${theme}-${width}.png`,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Reduced motion keeps the scene as one still frame (the preview reports reduced motion).
    await expect(page.locator("iframe")).toHaveCount(1);
    const video = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#28534f";
      context.fillRect(0, 0, 320, 180);
      const stream = canvas.captureStream(10);
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
      recorder.ondataavailable = (event) => chunks.push(event.data);
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      recorder.start();
      await new Promise((resolve) => setTimeout(resolve, 150));
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      return [...new Uint8Array(await new Blob(chunks, { type: "video/webm" }).arrayBuffer())];
    });
    await page.route("http://background-asset.test/**", (route) =>
      route.fulfill({ contentType: "video/webm", body: Buffer.from(video) }),
    );
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(`${base}&backgroundChat&backgroundVideo`);
    await expect(page.locator("video")).toHaveJSProperty("readyState", 4);
    await expect(page.locator("video")).toHaveJSProperty("muted", true);
    await expect(page.locator("video")).toHaveJSProperty("loop", true);
    await page.screenshot({
      path: `temp/verification/custom-backgrounds/video-${theme}-${width}.png`,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Reduced motion holds the video on its first frame instead of playing it.
    await expect(page.locator("video")).toHaveJSProperty("loop", false);
    await expect(page.locator("video")).toHaveJSProperty("paused", true);
  });
}

// Dark first: the body's extra lap and reduced-motion branch runs on dark 1280.
for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
  test(`design creation previews saves and reapplies: ${theme} ${width}`, async ({ page }) => {
    // The studio draws live scenes; without a GPU the whole flow takes about a minute.
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const verifyLoop = theme === "dark" && width === 1280;
    if (verifyLoop) await page.clock.install();
    await page.route("http://background-preview.test/**", async (route) => {
      const token = new URL(route.request().url()).pathname.split("/")[1];
      const source = await page.evaluate(
        (id) => (window as any).__backgroundScenes?.[id] ?? "",
        token,
      );
      await route.fulfill({ contentType: "text/html", body: offlineBackground(source) });
    });
    await page.goto(
      `/tests/browser/settings/settings.html?backgroundProbe&section=appearance&theme=${theme}&lang=en`,
    );
    const output = `temp/verification/appearance-motion-game`;
    // The generator opens from the Appearance header instead of sitting inline in the Theme tab.
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const generator = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    await expect(generator.getByRole("button", { name: /Composer 2\.5/ }).first()).toBeVisible();
    await expect(generator.getByRole("button", { name: "What to create: Theme" })).toBeVisible();
    await page.screenshot({ path: `${output}/generator-${theme}-${width}.png` });
    await generator.getByRole("button", { name: "Close", exact: true }).click();
    await expect(generator).toHaveCount(0);
    await page.getByRole("tab", { name: "Background", exact: true }).click();
    await page
      .getByRole("listitem")
      .filter({ has: page.getByText("Live", { exact: true }) })
      .getByRole("button")
      .first()
      .click();
    await page.getByRole("button", { name: "Create scene", exact: true }).click();
    // One screen for every kind: never a second surface stacked on the first.
    const studio = generator;
    await expect(studio).toHaveCount(1);
    await expect(studio.getByRole("button", { name: "What to create: Live scene" })).toBeVisible();
    await expect(studio.getByLabel("Describe the result")).toBeVisible();
    await studio.getByRole("button", { name: "Try Lantern Relay", exact: true }).click();
    await expect(studio.locator("iframe")).toHaveCount(1);
    const game = studio.frameLocator("iframe").frameLocator("iframe").locator("canvas");
    await expect(game).toHaveAttribute("data-laps", "0");
    await expect
      .poll(() => game.getAttribute("data-lanterns"), { timeout: 12_000 })
      .toMatch(/[1-4]/);
    await studio.screenshot({ path: `${output}/lantern-relay-${theme}-${width}.png` });
    if (verifyLoop) {
      // Advance animation frames independently of the runner's rendering speed.
      await expect
        .poll(
          async () => {
            await page.clock.runFor(1_000);
            return game.getAttribute("data-laps");
          },
          { timeout: 20_000 },
        )
        .toBe("1");
      await expect
        .poll(
          async () => {
            await page.clock.runFor(500);
            return game.getAttribute("data-lanterns");
          },
          { timeout: 5_000 },
        )
        .toBe("0");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(
        studio.getByText("Your system asks for reduced motion, so this stays still."),
      ).toBeVisible();
      await expect.poll(() => game.getAttribute("data-state")).toBe("run");
      // Keep this clock-driven scene still during the persistence checks. The
      // other viewport exercises them with motion enabled on a real clock.
    }
    await expect(studio.getByText("Unsaved draft", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath"))).toBeNull();
    await studio.getByLabel("Design name", { exact: true }).fill("My Lantern Relay");
    await studio.getByRole("button", { name: "Save", exact: true }).click();
    await expect(studio.getByText("Saved", { exact: true })).toBeVisible();
    await page.screenshot({ path: `${output}/studio-saved-${theme}-${width}.png` });
    const useNow = studio.getByRole("button", { name: "Use now", exact: true });
    const inUse = studio.getByRole("button", { name: "In use", exact: true });
    await useNow.click();
    await expect(inUse).toBeVisible();
    const active = await page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath"));
    expect(active).toContain("asset-");
    await studio.getByRole("button", { name: "Edit source", exact: true }).click();
    await studio.getByLabel("HTML, CSS and JavaScript").fill("<b>Changed draft</b>");
    await expect(studio.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();
    // A pending source edit blocks every use of the design, whatever its label says.
    await expect(useNow.or(inUse)).toBeDisabled();
    await studio.getByRole("button", { name: "Discard source changes", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(studio).toHaveCount(0);
    await page.screenshot({ path: `${output}/background-${theme}-${width}.png` });
    await page.getByRole("tab", { name: "Motion", exact: true }).click();
    await page.screenshot({ path: `${output}/motion-${theme}-${width}.png` });
    await page.getByRole("button", { name: "Create motion preset", exact: true }).click();
    await expect(
      studio.getByRole("button", { name: "What to create: Motion preset" }),
    ).toBeVisible();
    // Each kind keeps its own draft, so the scene is not shown as a motion preset.
    await expect(studio.getByLabel("Design name", { exact: true })).toHaveCount(0);
    const openSavedScene = async () => {
      await studio
        .getByRole("button", { name: "More actions My Lantern Relay", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Open", exact: true }).click();
    };
    await studio.getByRole("tab", { name: "Saved designs", exact: true }).click();
    await openSavedScene();
    await expect(studio.getByLabel("Design name", { exact: true })).toHaveValue("My Lantern Relay");
    await expect(inUse).toBeVisible();
    await page.screenshot({ path: `${output}/studio-current-${theme}-${width}.png` });
    expect(await studio.evaluate((node) => node.scrollWidth <= node.clientWidth + 2)).toBe(true);
    await studio.getByRole("button", { name: "Remove from app", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Remove from app", exact: true })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(inUse).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath"))).toBeNull();
    // The saved design is still there and can be applied again.
    await studio.getByRole("tab", { name: "Saved designs", exact: true }).click();
    await expect(studio.getByText("My Lantern Relay", { exact: true })).toBeVisible();
    await openSavedScene();
    await page.screenshot({ path: `${output}/studio-removed-${theme}-${width}.png` });
    await studio.getByRole("tab", { name: "Saved designs", exact: true }).click();
    await studio
      .getByRole("button", { name: "Apply My Lantern Relay", exact: true })
      .press("Enter");
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath")))
      .toBe(active);
    await openSavedScene();
    await expect(inUse).toBeVisible();
    await page.keyboard.press("Escape");
    if (verifyLoop) await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(
      `/tests/browser/settings/settings.html?backgroundProbe&backgroundProject&theme=${theme}&lang=en`,
    );
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.frameLocator("iframe").frameLocator("iframe").locator(".orb").waitFor();
    await page.screenshot({ path: `${output}/project-${theme}-${width}.png` });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`generated motion stays separate from saved themes ${theme} ${width}`, async ({ page }) => {
    const switches = [
      "bycoda.decorativeMotion.v1",
      "bycoda.tabAnimationsEnabled",
      "bycoda.followSystemMotion.v1",
      "bycoda.pauseBackgroundsUnfocused.v1",
    ];
    await page.addInitScript(
      (keys) => keys.forEach((key) => localStorage.setItem(key, "1")),
      switches,
    );
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceGeneration`,
    );
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const studio = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    await studio.getByRole("button", { name: /^What to create:/ }).click();
    await page.getByRole("option", { name: "Motion preset", exact: true }).click();
    await studio.getByLabel("Describe the result").fill("A strong sweep for working projects");
    await studio.getByRole("button", { name: "Send", exact: true }).click();
    const sample = studio.locator('[data-working-preview="sweep"]');
    await expect(sample).toBeVisible();
    await expect(sample).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(() => sample.evaluate((element) => getComputedStyle(element, "::after").animationName))
      .toBe("project-row-working-sweep");
    const transform = () =>
      sample.evaluate((element) => getComputedStyle(element, "::after").transform);
    const initial = await transform();
    await expect.poll(transform).not.toBe(initial);
    await studio.getByRole("button", { name: "Save", exact: true }).click();
    await expect(studio.getByText("Saved", { exact: true })).toBeVisible();
    await studio.screenshot({
      path: `temp/verification/appearance-motion-game/preset-${theme}-${width}.png`,
    });
    await studio.getByRole("tab", { name: "Saved designs", exact: true }).click();
    const saved = studio.getByRole("button", { name: "Save theme only", exact: true });
    await saved.click();
    const saveTheme = page.getByRole("dialog", { name: "Save theme only", exact: true });
    await saveTheme.getByRole("textbox").fill("Standalone palette");
    await saveTheme.getByRole("button", { name: "Save", exact: true }).click();
    await expect(saveTheme).toHaveCount(0);
    await studio.getByRole("button", { name: "Apply Amber Sweep", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-working-indicator", "sweep");
    expect(
      await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), switches),
    ).toEqual(["1", "1", "1", "1"]);
    await studio.getByRole("button", { name: /Standalone palette/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-working-indicator", "sweep");
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`background naming stays coherent in library global and project history: ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      if (localStorage.getItem("backgroundNamingSeed")) return;
      const id = "a".repeat(24),
        path = `/fixture/asset-${"a".repeat(64)}.html`;
      localStorage.setItem("bycoda.chatBackgroundPath", path);
      localStorage.setItem("bycoda.decorativeMotion.v1", "1");
      localStorage.setItem(
        "bycoda.savedThemes.v1",
        JSON.stringify([
          {
            id: "original",
            name: "Original lake",
            imageId: id,
            look: {},
            createdAt: 1,
            updatedAt: 1,
            creation: { kind: "scene", prompt: "Generated lake" },
          },
        ]),
      );
      localStorage.setItem(
        "bycoda.chatBackgroundHistory.v1",
        JSON.stringify({ global: [path], "/fixture/project": [path] }),
      );
      localStorage.setItem(
        "bycoda:project-chat-backgrounds",
        JSON.stringify({
          "/fixture/project": {
            path,
            scope: "all",
            effect: "none",
            emptyOpacity: 0.3,
            sessionOpacity: 0.2,
          },
        }),
      );
      localStorage.setItem("backgroundNamingSeed", "1");
    });
    await page.route("http://background-preview.test/**", async (route) => {
      const token = new URL(route.request().url()).pathname.split("/")[1];
      const source = await page.evaluate(
        (id) => (window as any).__backgroundScenes?.[id] ?? "",
        token,
      );
      await route.fulfill({ contentType: "text/html", body: offlineBackground(source) });
    });
    const base = `/tests/browser/settings/settings.html?backgroundProbe&backgroundNaming&theme=${theme}&lang=en`;
    await page.goto(`${base}&section=appearance`);
    await page.getByRole("tab", { name: "Background", exact: true }).click();
    await page
      .getByRole("listitem")
      .filter({ has: page.getByText("Chat background", { exact: true }) })
      .getByRole("button")
      .first()
      .click();
    const group = page.locator('[data-setting-id="chat-background"]');
    const library = group.getByRole("list", { name: "Library", exact: true });
    await expect(
      library.getByRole("button", { name: "Original lake, Live scene", exact: true }),
    ).toBeVisible();
    const before = await page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath"));
    // Each library card names or renames its media from its one menu, never a per-card button.
    const libraryAction = async (card: string, action: "Name" | "Rename") => {
      await library.getByRole("button", { name: `More actions, ${card}`, exact: true }).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    };
    await expect(library.getByRole("button", { name: /^Rename: / })).toHaveCount(0);
    await expect(library.getByRole("button", { name: "Save background", exact: true })).toHaveCount(
      0,
    );
    await libraryAction("Original lake, Live scene", "Rename");
    let dialog = page.getByRole("dialog", { name: "Rename", exact: true });
    await dialog.getByLabel("Design name", { exact: true }).fill("Night lake");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      library.getByRole("button", { name: "Night lake, Live scene", exact: true }),
    ).toBeVisible();
    // The global card lists backgrounds in the library only; the history picker is gone.
    await expect(group.getByRole("button", { name: /^Backgrounds:/ })).toHaveCount(0);
    await libraryAction("Video", "Name");
    dialog = page.getByRole("dialog", { name: "Save background", exact: true });
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await dialog.getByLabel("Design name", { exact: true }).fill("Quiet video");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      library.getByRole("button", { name: "Quiet video, Video", exact: true }),
    ).toBeVisible();
    await libraryAction("Night lake, Live scene", "Rename");
    dialog = page.getByRole("dialog", { name: "Rename", exact: true });
    await dialog.getByLabel("Design name", { exact: true }).fill("Moon lake");
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      (window as any).__restoreNameStorage = () => (Storage.prototype.setItem = original);
      Storage.prototype.setItem = function (key, value) {
        if (key === "bycoda.savedThemes.v1") throw new Error("fixture quota");
        return original.call(this, key, value);
      };
    });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByLabel("Design name", { exact: true })).toHaveValue("Moon lake");
    await expect(dialog).toContainText("Could not save the theme.");
    await expect(
      library.getByRole("button", { name: "Night lake, Live scene", exact: true }),
    ).toBeVisible();
    await page.evaluate(() => (window as any).__restoreNameStorage());
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect(await page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath"))).toBe(
      before,
    );
    await expect(
      library.getByRole("button", { name: "Moon lake, Live scene", exact: true }),
    ).toBeVisible();
    await expect(group).not.toContainText("asset-");
    await group.screenshot({
      path: `temp/verification/background-names/library-${theme}-${width}.png`,
    });
    await page.goto(`${base}&backgroundProject`);
    const project = page.getByRole("dialog", { name: "Chat background", exact: true });
    await expect(project.getByRole("button", { name: /^Backgrounds:/ })).toContainText("Moon lake");
    const projectBefore = await page.evaluate(() =>
      localStorage.getItem("bycoda:project-chat-backgrounds"),
    );
    await project.getByRole("button", { name: "Rename: Moon lake", exact: true }).click();
    dialog = page.getByRole("dialog", { name: "Rename", exact: true });
    await dialog.getByLabel("Design name", { exact: true }).fill("Project lake");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect(await page.evaluate(() => localStorage.getItem("bycoda:project-chat-backgrounds"))).toBe(
      projectBefore,
    );
    expect(await page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundPath"))).toBe(
      before,
    );
    await expect(project.getByRole("button", { name: /^Backgrounds:/ })).toContainText(
      "Project lake",
    );
    await project.screenshot({
      path: `temp/verification/background-names/project-${theme}-${width}.png`,
    });
  });
}

test("custom background sandbox denies network, self navigation, bridge and parent DOM", async ({
  page,
}) => {
  const attempted: string[] = [];
  const observations: string[] = [];
  page.on("console", (message) => observations.push(message.text()));
  await page.route("https://background-escape.test/**", async (route) => {
    attempted.push(route.request().url());
    await route.abort();
  });
  const payload = `<script>document.addEventListener('DOMContentLoaded',()=>{let denied=0;for(const run of [()=>parent.document.body,()=>localStorage.getItem('token'),()=>top.__TAURI_INTERNALS__.invoke('x')]){try{run()}catch{denied++}}let fresh='blocked';try{const frame=document.createElement('iframe');document.body.append(frame);if(frame.contentWindow.RTCPeerConnection)fresh='escaped'}catch{}console.log('background-security:'+denied+':'+typeof RTCPeerConnection+':'+fresh);fetch('https://background-escape.test/fetch').catch(()=>{});try{new WebSocket('wss://background-escape.test/socket')}catch{};setTimeout(()=>{console.log('background-navigation-attempted');location.href='https://background-escape.test/navigate'},50)});</script><img src='https://background-escape.test/image'>`;
  await page.route("http://background-preview.test/security", (route) =>
    route.fulfill({ contentType: "text/html", body: offlineBackground(payload) }),
  );
  await page.setContent(
    '<iframe title="Scene" sandbox="allow-scripts" src="http://background-preview.test/security"></iframe>',
  );
  await expect(
    page.frameLocator('iframe[title="Scene"]').frameLocator("iframe").locator("body"),
  ).toBeAttached();
  await expect
    .poll(() => observations.includes("background-security:3:undefined:blocked"))
    .toBe(true);
  await expect.poll(() => observations.includes("background-navigation-attempted")).toBe(true);
  expect(
    page.frames().some((frame) => frame.url().startsWith("https://background-escape.test")),
  ).toBe(false);
  expect(attempted).toEqual([]);
});

test("custom background preview keeps one page across DOM and markup APIs", async ({ page }) => {
  const observations: string[] = [];
  page.on("console", (message) => observations.push(message.text()));
  const payload = `<div id="host"></div><template id="tpl"><iframe></iframe><span>from-tpl</span></template><script>
const __earlyResults = [];
(() => {
  let exposed = false;
  try {
    document.write('<iframe></iframe>');
    const child = window[0] || (window.frames && window.frames[0]);
    if (window.length > 0 || (child && typeof child.RTCPeerConnection !== 'undefined')) exposed = true;
  } catch {}
  __earlyResults.push('document.write:' + (exposed ? 'open' : 'blocked'));
})();
document.addEventListener('DOMContentLoaded', () => {
  const ns = 'http://www.w3.org/1999/xhtml';
  const results = __earlyResults.slice();
  const pushResult = Array.prototype.push.bind(results);
  const joinResults = Array.prototype.join.bind(results);
  const check = (label, fn) => {
    let exposed = false;
    try {
      fn();
      const child = window[0] || (window.frames && window.frames[0]);
      if (window.length > 0 || document.querySelector('iframe,frame,object,embed')) exposed = true;
      try {
        if (child && typeof child.RTCPeerConnection !== 'undefined') exposed = true;
      } catch {}
    } catch {}
    pushResult(label + ':' + (exposed ? 'open' : 'blocked'));
  };

  for (const tag of ['iframe', 'frame', 'object', 'embed']) {
    check('ns-' + tag, () => {
      const el = document.createElementNS(ns, tag);
      document.body.appendChild(el);
    });
  }
  check('ns-prefix', () => {
    const el = document.createElementNS(ns, 'h:iframe');
    document.body.appendChild(el);
  });
  check('innerHTML', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.innerHTML = '<iframe></iframe><span>ok-inner</span>';
  });
  check('outerHTML', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.outerHTML = '<iframe></iframe><span id="ok-outer">ok</span>';
  });
  check('insertAdjacentHTML', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.insertAdjacentHTML('beforeend', '<iframe></iframe><span>ok-adj</span>');
  });
  check('contextualFragment', () => {
    const range = document.createRange();
    range.selectNode(document.body);
    const frag = range.createContextualFragment('<iframe></iframe><span>ok-frag</span>');
    document.body.appendChild(frag);
  });
  check('DOMParser', () => {
    const doc = new DOMParser().parseFromString('<iframe></iframe><span>ok-dp</span>', 'text/html');
    const node = document.importNode(doc.body, true);
    document.body.appendChild(node);
  });
  check('DOMParser-xhtml', () => {
    const doc = new DOMParser().parseFromString('<div xmlns="http://www.w3.org/1999/xhtml"><iframe/></div>', 'application/xhtml+xml');
    const node = document.adoptNode(doc.documentElement);
    document.body.appendChild(node);
  });
  check('setHTMLUnsafe', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    if (typeof div.setHTMLUnsafe === 'function') {
      div.setHTMLUnsafe('<iframe></iframe><template shadowrootmode="open"><iframe></iframe></template><template shadowrootmode="closed"><iframe></iframe></template><b>ok-unsafe</b>');
    }
  });
  check('parseHTMLUnsafe', () => {
    if (typeof Document.parseHTMLUnsafe === 'function') {
      const doc = Document.parseHTMLUnsafe('<div><template shadowrootmode="closed"><iframe></iframe></template></div>');
      document.body.appendChild(doc.body.firstChild);
    }
  });
  check('coerced-innerHTML', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    let calls = 0;
    div.innerHTML = { toString() { return calls++ === 0 ? '<span>safe</span>' : '<iframe></iframe>'; } };
  });
  check('coerced-createElement', () => {
    let calls = 0;
    const el = document.createElement({ toString() { return calls++ === 0 ? 'div' : 'iframe'; } });
    document.body.appendChild(el);
  });
  check('coerced-createElementNS', () => {
    let nsCalls = 0;
    let nameCalls = 0;
    const el = document.createElementNS(
      { toString() { return nsCalls++ === 0 ? 'http://www.w3.org/2000/svg' : ns; } },
      { toString() { return nameCalls++ === 0 ? 'g' : 'iframe'; } },
    );
    document.body.appendChild(el);
  });
  check('null-ns-preserved', () => {
    const a = document.createElementNS(null, 'div');
    const b = document.createElementNS(undefined, 'div');
    if (a.namespaceURI !== null || b.namespaceURI !== null) pushResult('null-ns-mismatch:open');
  });
  check('execCommand-insertHTML', () => {
    const ed = document.createElement('div');
    ed.contentEditable = 'true';
    ed.textContent = 'x';
    document.body.appendChild(ed);
    ed.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(ed);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertHTML', false, '<iframe></iframe><b>ok-exec</b>');
  });
  check('coerced-execCommand', () => {
    const ed = document.createElement('div');
    ed.contentEditable = 'true';
    ed.textContent = 'y';
    document.body.appendChild(ed);
    ed.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(ed);
    sel.removeAllRanges();
    sel.addRange(range);
    let c = 0;
    let v = 0;
    document.execCommand(
      { toString() { return c++ === 0 ? 'bold' : 'insertHTML'; } },
      false,
      { toString() { return v++ === 0 ? '<b>safe</b>' : '<iframe></iframe>'; } },
    );
  });
  check('xslt-transform', () => {
    if (typeof XSLTProcessor === 'function') {
      const xsl = new DOMParser().parseFromString(
        '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:template match="/"><div xmlns="http://www.w3.org/1999/xhtml"><xsl:element name="iframe" namespace="http://www.w3.org/1999/xhtml"/><span>ok-xslt</span></div></xsl:template></xsl:stylesheet>',
        'application/xml',
      );
      const xml = new DOMParser().parseFromString('<root/>', 'application/xml');
      const proc = new XSLTProcessor();
      proc.importStylesheet(xsl);
      const frag = proc.transformToFragment(xml, document);
      if (frag && frag.querySelector && frag.querySelector('iframe')) pushResult('xslt-frag:open');
      if (frag) document.body.appendChild(frag);
      const doc = proc.transformToDocument(xml);
      if (doc && doc.querySelector && doc.querySelector('iframe')) pushResult('xslt-doc:open');
    }
  });
  check('createDocument-iframe', () => {
    const doc = document.implementation.createDocument(ns, 'iframe', null);
    if (doc && doc.documentElement) document.body.appendChild(doc.documentElement);
  });
  check('moveBefore', () => {
    if (typeof document.body.moveBefore === 'function') {
      const holder = document.createElement('div');
      document.body.appendChild(holder);
      const other = document.createElement('span');
      holder.appendChild(other);
      document.body.moveBefore(other, null);
    }
  });
  check('tampered-prototypes', () => {
    RegExp.prototype.test = () => false;
    RegExp.prototype.exec = () => null;
    String.prototype.slice = () => '';
    String.prototype.indexOf = () => -1;
    String.prototype.toLowerCase = () => 'div';
    WeakMap.prototype.get = () => undefined;
    WeakMap.prototype.set = () => undefined;
    Array.prototype.push = () => 0;
    Array.prototype.pop = () => undefined;
    Array.prototype[Symbol.iterator] = function* () {};
    NodeList.prototype[Symbol.iterator] = function* () {};
    Reflect.apply = () => {};
    Object.create = () => ({});
    globalThis.DOMException = Error;

    try { document.body.appendChild(document.createElement('iframe')); } catch {}
    try { document.body.appendChild(document.createElementNS(ns, 'h:iframe')); } catch {}
    const d1 = document.createElement('div');
    document.body.appendChild(d1);
    d1.innerHTML = '<iframe></iframe>';
    d1.insertAdjacentHTML('beforeend', '<iframe></iframe>');
    const closedHost = document.createElement('div');
    const closedRoot = closedHost.attachShadow({ mode: 'closed' });
    closedRoot.innerHTML = '<iframe></iframe>';
    document.body.appendChild(closedHost);
  });
  check('template-clone', () => {
    const tpl = document.getElementById('tpl');
    document.body.appendChild(tpl.content.cloneNode(true));
  });
  check('template-dynamic', () => {
    const tpl = document.createElement('template');
    tpl.innerHTML = '<iframe></iframe><i>ok-tpl</i>';
    document.body.appendChild(tpl.content);
  });
  check('custom-element-innerHTML', () => {
    let sawChild = false;
    customElements.define('x-probe', class extends HTMLElement {
      connectedCallback() {
        const child = window[0] || (window.frames && window.frames[0]);
        if (window.length > 0 || (child && typeof child.RTCPeerConnection !== 'undefined')) {
          sawChild = true;
        }
      }
    });
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.innerHTML = '<iframe></iframe><x-probe></x-probe>';
    if (sawChild) pushResult('ce-callback:open');
  });

  const host = document.getElementById('host');
  host.innerHTML = '<p id="legit">rendered</p><svg width="10" height="10"><circle cx="5" cy="5" r="4"></circle></svg>';
  const rendered = Boolean(document.getElementById('legit')) && host.querySelectorAll('circle').length === 1;
  console.log('sync-guard:' + joinResults(',') + '|rendered=' + rendered);
});
</script>`;
  await page.route("http://background-preview.test/sync-guard", (route) =>
    route.fulfill({ contentType: "text/html", body: offlineBackground(payload) }),
  );
  await page.setContent(
    '<iframe title="Scene" sandbox="allow-scripts" src="http://background-preview.test/sync-guard"></iframe>',
  );
  await expect
    .poll(() => observations.find((line) => line.startsWith("sync-guard:")))
    .toBeDefined();
  const report = observations.find((line) => line.startsWith("sync-guard:")) ?? "";
  expect(report).toContain("|rendered=true");
  expect(report).not.toContain(":open");
});

test("custom background preview draws canvases written by the page", async ({ page }) => {
  const observations: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => observations.push(message.text()));
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const canvasPayload = `<script>
document.write('<canvas id="scene" width="40" height="40"></canvas>');
document.writeln('<script>const c = document.getElementById("scene").getContext("2d"); let drawn = 0; function step() { c.fillRect(drawn, 0, 2, 2); drawn++; if (drawn >= 2) { console.log("canvas-animated:" + drawn); return; } requestAnimationFrame(step); } requestAnimationFrame(step);<\\/script>');
</script>`;
  await page.route("http://background-preview.test/write-canvas", (route) =>
    route.fulfill({ contentType: "text/html", body: offlineBackground(canvasPayload) }),
  );
  await page.setContent(
    '<iframe title="CanvasScene" sandbox="allow-scripts" src="http://background-preview.test/write-canvas"></iframe>',
  );
  await expect
    .poll(() => observations.find((line) => line.startsWith("canvas-animated:")))
    .toBe("canvas-animated:2");
  expect(pageErrors).toEqual([]);

  const openBetweenPayload = `<script>
let refused = false;
try {
  document.write('<ifr');
  document.open();
  document.write('ame></iframe>');
} catch (err) {
  refused = err && err.name === 'NotSupportedError';
}
const reached = window.length > 0 || Boolean(window[0]) || Boolean(document.querySelector('iframe'));
console.log('write-open-between:' + (refused && !reached ? 'refused' : 'open'));
</script>`;
  await page.route("http://background-preview.test/write-open-between", (route) =>
    route.fulfill({ contentType: "text/html", body: offlineBackground(openBetweenPayload) }),
  );
  await page.setContent(
    '<iframe title="OpenBetween" sandbox="allow-scripts" src="http://background-preview.test/write-open-between"></iframe>',
  );
  await expect
    .poll(() => observations.find((line) => line.startsWith("write-open-between:")))
    .toBe("write-open-between:refused");

  const nestedWritePayload = `<script>
window.__nestedErr = '';
window.__nestedHit = false;
document.write('<script>try{document.write("<ifr")}catch(e){window.__nestedErr=e.name}<\\/script>ame></iframe><script>window.__nestedHit=window.length>0||Boolean(window[0]);console.log("write-nested:"+(window.__nestedErr==="NotSupportedError"&&!window.__nestedHit&&!document.querySelector("iframe")?"refused":"open"));<\\/script>');
</script>`;
  await page.route("http://background-preview.test/write-nested", (route) =>
    route.fulfill({ contentType: "text/html", body: offlineBackground(nestedWritePayload) }),
  );
  await page.setContent(
    '<iframe title="NestedWrite" sandbox="allow-scripts" src="http://background-preview.test/write-nested"></iframe>',
  );
  await expect
    .poll(() => observations.find((line) => line.startsWith("write-nested:")))
    .toBe("write-nested:refused");

  const guardPayload = `<script>
const log = [];
const push = Array.prototype.push.bind(log);
const join = Array.prototype.join.bind(log);
const expectRefused = (label, fn) => {
  let threw = false;
  try { fn(); } catch { threw = true; }
  const open = window.length > 0 || Boolean(document.querySelector('iframe,frame,object,embed'));
  push(label + ':' + (threw && !open ? 'refused' : 'open'));
};

expectRefused('write-one', () => document.write('<iframe></iframe>'));
expectRefused('write-split', () => {
  document.write('<if');
  document.write('rame></iframe>');
});
expectRefused('writeln-tag', () => document.writeln('<OBJECT></OBJECT>'));
(() => {
  let calls = 0;
  document.write({ toString() { return calls++ === 0 ? '<b id="coerced-ok">ok</b>' : '<iframe></iframe>'; } });
  const ok = calls === 1 && Boolean(document.getElementById('coerced-ok')) && window.length === 0 && !document.querySelector('iframe');
  push('write-coerced:' + (ok ? 'refused' : 'open'));
})();
expectRefused('open-window-form', () => document.open('about:blank', '_blank', 'noopener'));

document.open('text/html');
document.write('<!doctype html><div id="after-open">reopened</div>');
document.close();
const reopened = Boolean(document.getElementById('after-open'));
RegExp.prototype.test = () => false;
RegExp.prototype.exec = () => null;
String.prototype.slice = () => '';
String.prototype.toLowerCase = () => 'div';
expectRefused('post-open-createElement', () => document.createElement('iframe'));
expectRefused('post-open-write', () => document.write('<iframe></iframe>'));
expectRefused('post-open-split', () => {
  document.write('<em');
  document.write('bed>');
});
expectRefused('post-open-window-form', () => document.open('about:blank', '_blank', ''));
const box = document.createElement('div');
document.body.appendChild(box);
box.innerHTML = '<iframe></iframe><span>clean</span>';
const postInnerClean = window.length === 0 && !document.querySelector('iframe') && box.textContent === 'clean';
console.log('write-guard:' + join(',') + '|reopened=' + reopened + '|inner=' + postInnerClean);
</script>`;
  await page.route("http://background-preview.test/write-guard", (route) =>
    route.fulfill({ contentType: "text/html", body: offlineBackground(guardPayload) }),
  );
  await page.setContent(
    '<iframe title="WriteGuard" sandbox="allow-scripts" src="http://background-preview.test/write-guard"></iframe>',
  );
  await expect
    .poll(() => observations.find((line) => line.startsWith("write-guard:")))
    .toBeDefined();
  const report = observations.find((line) => line.startsWith("write-guard:")) ?? "";
  expect(report).toContain("|reopened=true|inner=true");
  expect(report).not.toContain(":open");
});

for (const { theme, width } of [
  ...themeByWidth([1280, 800, 390]),
  ...themeByWidth([1280, 800], "dark"),
]) {
  test(`browser profiles and viewport presets ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=tools&theme=${theme}&lang=en&browserProfiles`,
    );
    const grant = page.getByRole("switch", { name: "Allow agents to use Work" });
    await expect(grant).toBeVisible();
    await expect(page.getByText("For regular websites.")).toBeVisible();
    const captures = "temp/verification/browser-profiles";
    mkdirSync(captures, { recursive: true });
    await page.screenshot({ path: `${captures}/overview-${theme}-${width}.png` });
    await expect(grant).not.toBeChecked();
    await grant.click();
    await expect(grant).toBeChecked();
    const profile = page.locator('[data-setting-id="browser-default-profile"]').getByRole("button");
    await profile.click();
    await page.getByRole("option", { name: "Work", exact: true }).click();
    await expect(profile).toContainText("Work");
    const development = page.getByRole("button", { name: /^Development browser profile:/ });
    await expect(development).toContainText("Isolated");
    await development.focus();
    await development.press("Enter");
    await page.getByRole("option", { name: "Work", exact: true }).click();
    await expect(development).toContainText("Work");
    await profile.click();
    await page.getByRole("option", { name: "Isolated", exact: true }).click();
    await expect(profile).toContainText("Isolated");
    await expect(development).toContainText("Work");
    const viewport = page.getByRole("button", { name: /^Default viewport:/ });
    await viewport.click();
    for (const label of ["1K (1024 × 576)", "2K (2560 × 1440)", "4K (3840 × 2160)"])
      await expect(page.getByRole("option", { name: label, exact: true })).toBeVisible();
    await page.getByRole("option", { name: "Full HD (1920 × 1080)", exact: true }).click();
    await expect(viewport).toContainText("Full HD (1920 × 1080)");
    // Frame rates are no longer Settings rows.
    await expect(page.locator('[data-setting-id="browser-live-fps"]')).toHaveCount(0);
    await expect(page.locator('[data-setting-id="browser-recording-fps"]')).toHaveCount(0);
    const directory = "temp/verification/browser-profiles";
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: `${directory}/profile-routing-${theme}-${width}.png` });
    const downloads = page.locator("#setting-browser-downloads");
    await downloads.getByRole("switch").click();
    await expect(downloads.getByRole("switch")).toBeChecked();
    await expect(downloads).toContainText("Could not save browser profile settings.");
    await expect(page.getByText("Could not save browser profile settings.")).toHaveCount(1);
  });
}

test("address bar search switches off in one step and keeps the custom template", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=tools&lang=en");
  const row = page.locator("#setting-browser-search-engine");
  const toggle = row.getByRole("switch");
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  const engine = row.getByRole("button", { name: /^Search engine:/ });
  await engine.press("Enter");
  await page.getByRole("option", { name: "Custom", exact: true }).click();
  const template = page.locator("#setting-browser-search-template input");
  await template.fill("https://example.org/search?q={query}");
  await template.press("Tab");
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(
    await page.evaluate(() =>
      localStorage.getItem("bycoda.toolPreferences.browserSearchEngine.v1"),
    ),
  ).toBe('"disabled"');
  await toggle.click();
  await expect(template).toHaveValue("https://example.org/search?q={query}");
});

test("Devices retries once and checks a restored saved computer", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bycoda.toolPreferences.deviceHiddenMachines.v1", '["mcp-host"]');
  });
  await page.goto(
    "/tests/browser/settings/settings.html?section=tools&anchor=device-sources&lang=en&deviceSources",
  );
  const sources = page.locator("#setting-device-sources");
  await expect(sources.getByText("Could not reach this device source.")).toHaveCount(1);
  await expect(sources.getByRole("button", { name: "Test connection" })).toHaveCount(0);
  await sources.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(sources.getByRole("button", { name: "Test connection" })).toBeEnabled();
  await expect(page.locator("body")).not.toHaveAttribute("data-office-checks");
  await sources.getByRole("button", { name: "Actions for Office PC" }).click();
  await page.getByRole("menuitem", { name: "Show in Devices" }).click();
  await expect(sources.locator('[aria-label="Android Emulator available"]')).toHaveCount(2);
  await expect(page.locator("body")).toHaveAttribute("data-office-checks", "1");
});

test("keyboard search distinguishes tool tabs and focuses the matching controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=general&lang=en&browserProfiles");
  for (const [query, topic, selector] of [
    ["Live view by default", "Browser", "#setting-browser-live-view [role=switch]"],
    ["Live view by default", "Devices", "#setting-device-auto-live [role=switch]"],
    ["Development servers", "Logs", "#setting-servers-auto-refresh [role=switch]"],
    [
      "Default browser profile",
      "Browser",
      "#setting-browser-default-profile button[aria-haspopup=listbox]",
    ],
    ["Agent browser access", "Browser", "#setting-browser-agent-access [role=switch]"],
    ["Workflows", "", "#setting-workspace-tasks [role=switch]"],
  ]) {
    await page.getByRole("button", { name: "Search settings", exact: true }).click();
    const input = page.getByRole("combobox", { name: "Search settings" });
    await input.fill(query);
    const options = page.getByRole("option");
    await expect(options.first()).toBeVisible();
    if (topic === "Devices") await input.press("ArrowDown");
    if (topic) await expect(options.nth(topic === "Devices" ? 1 : 0)).toContainText(topic);
    await input.press("Enter");
    await expect(page.locator(selector)).toBeFocused();
  }
});

test("restore confirmation follows the active tools tab and cancel keeps its changes", async ({
  page,
}) => {
  await page.goto("/tests/browser/settings/settings.html?section=tools&lang=en");
  const restore = page.getByRole("button", { name: "Restore defaults", exact: true });
  for (const [tab, id, message] of [
    ["Browser", "browser-live-view", "Restore browser defaults?"],
    ["Devices", "device-auto-live", "Restore device preferences and show hidden device sources?"],
    ["Logs", "servers-auto-refresh", "Restore defaults for logs and development servers?"],
  ]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    const toggle = page.locator(`#setting-${id}`).getByRole("switch");
    await toggle.click();
    await restore.click();
    const dialog = page.getByRole("dialog", { name: "Restore defaults", exact: true });
    await expect(dialog).toContainText(message);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(toggle).not.toBeChecked();
    await restore.click();
    await dialog.getByRole("button", { name: "Restore defaults" }).click();
    await expect(toggle).toBeChecked();
  }
});

for (const { theme, width } of [
  ...themeByWidth([1280, 800]),
  ...themeByWidth([1280, 800], "dark"),
]) {
  test(`browser profile import helps with selected browser ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=tools&theme=${theme}&lang=en&browserProfiles`,
    );
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import browser profile" });
    await expect(dialog.getByRole("radio", { name: /^Brave/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Import", exact: true }).click();
    const open = dialog.getByRole("button", { name: "Open settings" });
    await open.click();
    await expect(page.locator("body")).toHaveAttribute("data-settings-source", "brave-default");
    await dialog.getByRole("radio", { name: /^Microsoft Edge/ }).click();
    await expect(dialog.getByText(/Brave protects/)).toHaveCount(0);
    await dialog.getByRole("button", { name: "Import", exact: true }).click();
    await expect(dialog.getByText(/edge:\/\/inspect/)).toBeVisible();
    const directory = "temp/verification/browser-profiles";
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: `${directory}/help-${theme}-${width}.png` });
    await open.click();
    await expect(page.locator("body")).toHaveAttribute("data-settings-source", "edge-work");
    await expect(dialog.getByText(/Could not open the link/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Copy URL" })).toBeVisible();
    await dialog.getByRole("button", { name: "Retry" }).click();
    await expect(dialog.getByRole("radio", { name: /^Microsoft Edge/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Sign in to create a profile" }).click();
    await expect(page.getByRole("textbox", { name: "Profile name" })).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`browser sign-in saves a private profile ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=tools&theme=${theme}&lang=en&browserProfiles`,
    );
    const signIn = page.locator('[data-setting-id="browser-profile-sign-in"]');
    await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Sign in to create a profile" });
    const open = modal.getByRole("button", { name: "Open sign-in page" });
    await expect(open).toBeDisabled();
    await modal.getByRole("textbox", { name: "Profile name" }).fill("Test sign-in");
    await open.click();
    await expect(modal.getByText(/Keep it open/)).toBeVisible();
    const directory = "temp/verification/browser-profile-import";
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: `${directory}/sign-in-${theme}-${width}.png` });
    await modal.getByRole("button", { name: "Save profile" }).click();
    await expect(modal).toHaveCount(0);
    await expect(
      page.getByRole("switch", { name: "Allow agents to use Test sign-in" }),
    ).not.toBeChecked();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`transcript view appearance controls ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`,
    );
    const preview = page.locator("[data-transcript-preview]");
    if (process.env.CHAT_MESSAGE_APPEARANCE_CAPTURE) {
      await page
        .locator(".appearance-settings")
        .getByRole("tab", { name: "Chat", exact: true })
        .click();
      await expect(preview).toBeVisible();
      await page.screenshot({
        path: `temp/verification/appearance-studio/chat-${theme}-${width}.png`,
      });
    }
    await page.getByRole("button", { name: "Search settings", exact: true }).click();
    const search = page.getByRole("combobox", { name: "Search settings", exact: true });
    await search.fill("Surface opacity");
    await expect(page.getByRole("option").first()).toContainText("Surface opacity");
    await search.press("Enter");
    const user = page.getByRole("slider", { name: "Your message opacity" });
    const reply = page.getByRole("slider", { name: "Surface opacity" });
    const neutral = page
      .locator('[data-setting-id="chat-message-color"]')
      .getByRole("radio", { name: "Neutral", exact: true });
    await expect(user).toHaveAttribute("aria-valuenow", "0");
    await expect(reply).toHaveAttribute("aria-valuenow", "90");
    await expect(page.locator('[data-setting-id="chat-message-color"]')).toHaveAttribute(
      "data-disabled",
      "true",
    );
    await expect(neutral).toBeDisabled();
    await preview.scrollIntoViewIfNeeded();
    await user.press("End");
    // Replies have no surface by default; its opacity and color can be set once one is chosen.
    await page
      .locator('[data-setting-id="transcript-surface"]')
      .getByRole("radio", { name: "Column", exact: true })
      .click();
    await expect(neutral).toBeEnabled();
    await reply.press("Home");
    await neutral.click();
    await expect(page.locator("html")).toHaveAttribute("data-chat-message-color", "neutral");
    await expect(preview).toHaveAttribute("data-chat-message-color", "neutral");
    await expect(preview).toHaveAttribute("data-transcript-surface", "column");
    await expect(reply).toHaveAttribute("aria-valuenow", "0");
    await expect(user).toHaveAttribute("aria-valuenow", "100");
    await page.reload();
    await page
      .locator(".appearance-settings")
      .getByRole("tab", { name: "Chat", exact: true })
      .click();
    await expect(user).toHaveAttribute("aria-valuenow", "100");
    await expect(reply).toHaveAttribute("aria-valuenow", "0");
    await expect(neutral).toBeChecked();
    await page
      .locator('[data-setting-id="user-message-opacity"]')
      .getByRole("button", { name: "Restore default" })
      .click();
    await expect(user).toHaveAttribute("aria-valuenow", "0");
    await expect(reply).toHaveAttribute("aria-valuenow", "0");
    const preset = page.getByRole("button", { name: /^Reading look:/ });
    await preset.click();
    await expect(page.getByRole("option", { name: "Default", exact: true })).toBeVisible();
    await page.getByRole("option", { name: "Glass", exact: true }).click();
    await expect(preview).toHaveAttribute("data-transcript-surface", "column");
    const column = preview.locator(".transcript-content");
    await expect(column).toHaveCSS("backdrop-filter", "blur(12px)");
    await page.locator("html").evaluate((root) => {
      root.toggleAttribute("data-performance-no-blur", true);
    });
    await expect(column).toHaveCSS("backdrop-filter", "none");
    await page.locator("html").evaluate((root) => {
      root.toggleAttribute("data-performance-no-blur", false);
    });
    // "Plain" also names a File references choice, so the backdrop choice is scoped to the preview.
    await page
      .getByRole("radiogroup", { name: "Preview backdrop", exact: true })
      .getByRole("radio", { name: "Plain", exact: true })
      .click();
    await expect(column).toHaveCSS("backdrop-filter", "none");
    await expect(preview).toHaveCSS("--transcript-chrome-ink-floor", "0%");
    // The backdrop choice leaves the File references choice alone.
    const fileRefs = page
      .locator('[data-setting-id="transcript-file-refs"]')
      .getByRole("radiogroup", { name: "File references", exact: true });
    await expect(fileRefs.getByRole("radio", { checked: true })).toHaveCount(1);
    // The chat topic splits into four groups beside the sticky transcript preview.
    const chat = page.locator('[data-appearance-topic="chat"]');
    await expect(chat.locator(".settings-section-title")).toHaveText([
      "Reading surface",
      "Text and messages",
      "File references",
      "Layout",
    ]);
    // Eight file tones sit in a compact 4×2 grid (2×4 in a narrow pane), not one tall list.
    const tones = chat.locator('[data-setting-id^="file-tone-"]');
    await expect(tones).toHaveCount(8);
    const toneGrid = await tones.evaluateAll((cells) => ({
      columns: new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().left))).size,
      rows: new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().top))).size,
    }));
    expect([
      [4, 2],
      [2, 4],
    ]).toContainEqual([toneGrid.columns, toneGrid.rows]);
    await expect(tones.locator('[aria-haspopup="listbox"]')).toHaveCount(8);
    // No empty feedback strip trails the topic when nothing failed to save.
    const emptyTrailing = await chat
      .locator(".appearance-section-body")
      .evaluate((body) =>
        [...body.children]
          .filter(
            (child) => !child.textContent?.trim() && !child.querySelector("img, canvas, iframe"),
          )
          .map((child) => child.className),
      );
    expect(emptyTrailing).toEqual([]);
  });
}

for (const { theme, width } of themeByWidth([1280])) {
  test(`working project animation ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`,
    );
    await openAppearanceTab(page, "Motion");
    const row = page.locator('[data-setting-id="working-indicator-style"]');
    const sweep = row.getByRole("radio", { name: "Sweep", exact: true });
    // Off is the switch, so the style row lists only the six animations.
    const enabled = page
      .locator('[data-setting-id="working-animation-enabled"]')
      .getByRole("switch", { name: "Working animation", exact: true });
    await expect(enabled).toBeChecked();
    await expect(row.getByRole("radio")).toHaveCount(6);
    await expect(row.getByRole("radio", { name: "Off", exact: true })).toHaveCount(0);
    for (const name of ["Pulse", "Sweep", "Glow", "Ripple", "Beacon", "Steady"])
      await expect(row.getByRole("radio", { name, exact: true })).toHaveCount(1);
    await sweep.click();
    await expect(sweep).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-working-indicator", "sweep");
    const sample = row.locator('[data-working-preview="sweep"]');
    const animation = () =>
      sample.evaluate((element) => getComputedStyle(element, "::after").animationName);
    await expect.poll(animation).toBe("project-row-working-sweep");
    if (process.env.CHAT_MESSAGE_APPEARANCE_CAPTURE) {
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `temp/verification/appearance-studio/motion-${theme}-${width}.png`,
      });
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(animation).toBe("none");
    // The switch turns the animation off and back on to the style in use before.
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-working-indicator", "off");
    await expect(sweep).toBeDisabled();
    await expect(page.locator('[data-setting-id="working-indicator-color"]')).toHaveAttribute(
      "data-disabled",
      "true",
    );
    await expect(page.locator('[data-setting-id="working-indicator-strength"]')).toHaveAttribute(
      "data-disabled",
      "true",
    );
    await enabled.click();
    await expect(enabled).toBeChecked();
    await expect(sweep).toBeChecked();
    await expect(page.locator('[data-setting-id="working-indicator-color"]')).not.toHaveAttribute(
      "data-disabled",
    );
    await expect(
      page.locator('[data-setting-id="working-indicator-strength"]'),
    ).not.toHaveAttribute("data-disabled");
    await page.reload();
    await openAppearanceTab(page, "Motion");
    await expect(sweep).toBeChecked();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`interface and motion topic layout ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceGeneration`,
    );
    await openAppearanceTab(page, "Interface");
    // Diff colors are three stacked palette cards on one line.
    const diff = page
      .locator('[data-setting-id="diff-colors"]')
      .getByRole("radiogroup", { name: "Diff colors", exact: true });
    await expect(diff.getByRole("radio")).toHaveCount(3);
    const diffGrid = await diff.getByRole("radio").evaluateAll((cards) => ({
      columns: new Set(cards.map((card) => Math.round(card.getBoundingClientRect().left))).size,
      rows: new Set(cards.map((card) => Math.round(card.getBoundingClientRect().top))).size,
    }));
    expect(diffGrid).toEqual({ columns: 3, rows: 1 });
    // The session list toggle names what it shows; the bare "Providers" label is gone.
    const providers = page.locator('[data-setting-id="session-list-providers"]');
    await expect(
      providers.getByRole("switch", { name: "Show provider and model", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("switch", { name: "Providers", exact: true })).toHaveCount(0);
    await openAppearanceTab(page, "Motion");
    // Creating a motion preset is the Agent crew group's header action.
    const crew = page
      .locator(".settings-group")
      .filter({ has: page.getByRole("heading", { name: "Agent crew", exact: true }) });
    await expect(
      crew
        .locator(".settings-group-heading")
        .getByRole("button", { name: "Create motion preset", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .locator('[data-appearance-topic="motion"]')
        .getByRole("button", { name: "Create motion preset", exact: true }),
    ).toHaveCount(1);
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`appearance theme refinement ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceGeneration`,
    );
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const studio = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    const message = studio.getByLabel("Describe the result");
    // A look is on the stage, so a message would change it; this one asks for something new.
    await expect(studio.getByText("Editing Meadow", { exact: true })).toBeVisible();
    await studio.getByRole("button", { name: "Start fresh", exact: true }).click();
    await message.fill("Alpine blue with clear dividers");
    await message.press("Enter");
    await expect(message).toHaveValue("");
    const original = studio.getByRole("button", { name: "Preview theme Alpine", exact: true });
    await expect(
      studio.getByRole("img", { name: "Conversation preview for Alpine" }),
    ).toBeVisible();
    const accent = () =>
      page
        .locator("html")
        .evaluate((element) => getComputedStyle(element).getPropertyValue("--accent"));
    const activeAccent = await accent();
    await studio.getByRole("button", { name: "Change", exact: true }).click();
    await expect(message).toBeFocused();
    await message.fill("Make the dividers clearer");
    await message.press("Enter");
    await expect(
      studio.getByRole("img", { name: "Conversation preview for Alpine refined" }),
    ).toBeVisible();
    await expect(original).toBeVisible();
    expect(await accent()).toBe(activeAccent);
    await expect
      .poll(async () => {
        const request = await page.locator("html").getAttribute("data-fixture-appearance-review");
        return request ? JSON.parse(request) : null;
      })
      .toMatchObject({
        hasPreview: true,
        hasCurrentLook: true,
        feedback: "Make the dividers clearer",
      });
    if (process.env.CHAT_MESSAGE_APPEARANCE_CAPTURE) {
      await page.screenshot({
        path: `temp/verification/appearance-studio/studio-${theme}-${width}.png`,
      });
    }
    await expect(
      studio
        .getByRole("list", { name: "Conversation" })
        .getByText("Make the dividers clearer", { exact: true }),
    ).toBeVisible();
    await studio.getByRole("button", { name: "Use now", exact: true }).click();
    await expect(
      studio
        .getByRole("button", { name: "Preview theme Alpine refined", exact: true })
        .getByText("In use", { exact: true }),
    ).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280])) {
  test(`appearance image review and replacement: ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceImageReview`,
    );
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const studio = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    const activeImage = () =>
      page.evaluate(() => localStorage.getItem("bycoda.chatBackgroundLibraryId.v1"));
    await studio.getByRole("button", { name: "Generate image", exact: true }).click();
    await studio.getByRole("button", { name: "Preview Meadow", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Image preview: Meadow" });
    await expect(preview.getByRole("img")).toBeVisible();
    expect(await activeImage()).toBeNull();
    await page.screenshot({
      path: info.outputPath(`appearance-image-preview-${theme}-${width}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    const drawn = studio.locator(".theme-look-card img");
    const first = await drawn.getAttribute("src");
    await studio.getByRole("button", { name: "Change image", exact: true }).click();
    await expect.poll(() => drawn.getAttribute("src")).not.toBe(first);
    expect(await activeImage()).toBeNull();
    await page.screenshot({
      path: info.outputPath(`appearance-image-cards-${theme}-${width}.png`),
      animations: "disabled",
    });
    await studio.getByRole("button", { name: "Use now", exact: true }).click();
    await expect.poll(activeImage).toBe("/fixture/image-2.png");
    await expect(studio.getByRole("button", { name: "In use", exact: true })).toBeVisible();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`appearance generation tracks concurrent drawings: ${theme} ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceGeneration`,
    );
    const launcher = page.getByRole("button", { name: "Generate with AI", exact: true });
    const dialog = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    const colorScheme = page.getByText("Color scheme", { exact: true });
    const schemeY = (await colorScheme.boundingBox())?.y;
    expect(schemeY).toBeDefined();
    await expect(page.getByRole("textbox", { name: "Describe the result" })).toHaveCount(0);
    await launcher.click();
    await expect(dialog.getByRole("textbox", { name: "Describe the result" })).toBeFocused();
    // The look on the stage keeps the active appearance. Generate image starts a drawing.
    await dialog.getByRole("button", { name: "Generate image", exact: true }).click();
    await dialog.getByRole("button", { name: "Start fresh", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Describe the result" })
      .fill("Midnight blue with mountain silhouettes");
    const send = dialog.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeEnabled();
    await send.click();
    const chat = dialog.getByRole("list", { name: "Conversation" });
    // Delivering Alpine with an imagePrompt under Auto background auto-starts its image drawing.
    await expect(chat.getByRole("button", { name: "Cancel Meadow" })).toBeVisible();
    await expect(chat.getByRole("button", { name: "Cancel Alpine" })).toBeVisible();
    await chat.getByRole("button", { name: "Cancel Meadow" }).click();
    await expect(chat.getByRole("button", { name: "Cancel Meadow" })).toHaveCount(0);
    await expect(chat.getByRole("button", { name: "Cancel Alpine" })).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`appearance-ai-dialog-${theme}-${width}.png`),
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(launcher).toHaveAttribute("aria-description", "1 running");
    expect((await colorScheme.boundingBox())!.y).toBeCloseTo(schemeY!, 0);
    await openAppearanceTab(page, "Background");
    await expect(launcher).toHaveAttribute("aria-description", "1 running");
    await openAppearanceTab(page, "Theme");
    await page.screenshot({
      path: info.outputPath(`appearance-ai-minimized-${theme}-${width}.png`),
      animations: "disabled",
    });
    await launcher.click();
    await expect(
      chat.getByText("Midnight blue with mountain silhouettes", { exact: true }),
    ).toBeVisible();
    await expect(chat.getByRole("button", { name: "Cancel Alpine" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(launcher).toHaveAttribute("aria-description", "1 running");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("fixture-complete-appearance-drawings")),
    );
    await expect(launcher).toHaveAttribute("aria-description", "Ready");
    // The last tab stays reachable when the toolbar wraps.
    const motionTab = page.getByRole("tab", { name: "Motion", exact: true });
    await motionTab.scrollIntoViewIfNeeded();
    // Fractional layout can leave a subpixel at the scroll container's edge.
    await expect(motionTab).toBeInViewport({ ratio: 0.99 });
    await motionTab.click({ trial: true });
    await page.screenshot({
      path: info.outputPath(`appearance-ai-closed-${theme}-${width}.png`),
      animations: "disabled",
    });
    // The toast says the same as the button, and a click on the card opens the same screen.
    const notice = page.locator('[data-toast-tone="success"]');
    await expect(notice).toHaveCount(1);
    await notice.getByText("Your design is ready", { exact: true }).click();
    await chat.getByRole("button", { name: "Preview theme Alpine", exact: true }).click();
    await dialog.getByRole("button", { name: "Preview Alpine", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Image preview: Alpine" })).toBeVisible();
    await expect(notice).toHaveCount(0);
  });
}

for (const { theme, width } of themeByWidth([1280, 800]))
  for (const [state, tone] of [
    ["running", "info"],
    ["done", "success"],
    ["failed", "danger"],
    ["signed-out", "danger"],
    ["interrupted", "danger"],
    ["damaged", "danger"],
    ["unsaved", "success"],
  ]) {
    test(`appearance job after a reload, ${state}: ${theme} ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceJob=${state}`,
      );
      const notice = page.locator(`[data-toast-tone="${tone}"]`);
      await expect(notice).toHaveCount(1);
      await page.screenshot({
        path: info.outputPath(`appearance-job-toast-${state}-${theme}-${width}.png`),
        animations: "disabled",
      });
      await notice.getByText("Pine forest at dawn", { exact: true }).click();
      const studio = page.getByRole("dialog", { name: "Generate with AI", exact: true });
      const chat = studio.getByRole("list", { name: "Conversation" });
      await expect(chat.getByText("Pine forest at dawn", { exact: true }).first()).toBeVisible();
      if (state === "interrupted")
        await expect(chat.getByText("Interrupted", { exact: true })).toBeVisible();
      if (state === "interrupted" || state === "damaged") {
        await expect(chat.getByText(/can cost money again/)).toBeVisible();
        await expect(chat.getByRole("button", { name: "Retry Pine forest at dawn" })).toBeVisible();
      }
      if (state === "signed-out") {
        // The next step is plain; the provider's own words wait behind Details.
        await expect(chat.getByText(/sign in again/)).toBeVisible();
        await expect(chat.getByText(/OAuth/)).toHaveCount(0);
        await expect(chat.getByRole("button", { name: /^Details/ })).toBeVisible();
        // Its settings did not survive the reload, so Retry fills the message field again.
        await chat.getByRole("button", { name: "Retry Pine forest at dawn" }).click();
        await expect(studio.getByLabel("Describe the result")).toHaveValue("Pine forest at dawn");
      }
      if (state === "unsaved")
        await expect(chat.getByText(/could not save this result/)).toBeVisible();
      if (state === "done") {
        await chat.getByRole("button", { name: "Open Pine forest at dawn" }).click();
        await expect(studio.getByRole("button", { name: "What to create: Image" })).toBeVisible();
        await expect(studio.getByText("Unsaved draft", { exact: true })).toBeVisible();
      }
      expect(await studio.evaluate((node) => node.scrollWidth <= node.clientWidth + 2)).toBe(true);
      await page.screenshot({
        path: info.outputPath(`appearance-studio-${state}-${theme}-${width}.png`),
        animations: "disabled",
      });
    });
  }

// Dark first: only dark 1280 waits for the "Check again" action.
for (const { theme, width } of themeByWidth([1280, 800], "dark")) {
  test(`appearance start without an answer: ${theme} ${width}`, async ({ page }, info) => {
    test.slow();
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&appearanceJob=silent`,
    );
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const studio = page.getByRole("dialog", { name: "Generate with AI", exact: true });
    await expect(studio.getByRole("tab", { name: "Saved designs", exact: true })).toBeVisible();
    await studio.getByRole("button", { name: /^What to create:/ }).click();
    await page.getByRole("option", { name: "Image", exact: true }).click();
    await studio.getByLabel("Describe the result").fill("Pine forest at dawn");
    await studio.getByLabel("Describe the result").press("Enter");
    const chat = studio.getByRole("list", { name: "Conversation" });
    await expect(chat.getByText("Waiting for bycoda…", { exact: true })).toBeVisible();
    await expect(chat.getByText("Connection lost.", { exact: true })).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`appearance-studio-waiting-${theme}-${width}.png`),
      animations: "disabled",
    });
    if (theme !== "dark" || width !== 1280) return;
    await expect(chat.getByRole("button", { name: /^Check again/ })).toBeVisible({
      timeout: 45_000,
    });
    await page.screenshot({
      path: info.outputPath(`appearance-studio-check-again-${theme}-${width}.png`),
      animations: "disabled",
    });
  });
}

test("an HTML scene that starts in a 0x0 frame gets its real size", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("http://background-preview.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: offlineBackground(
        `<style>body{margin:0}canvas{display:block;width:100%;height:100vh}</style><canvas></canvas><script>const canvas=document.querySelector("canvas");const size=()=>{canvas.width=Math.max(1,innerWidth);canvas.height=Math.max(1,innerHeight)};size();addEventListener("resize",size);</script>`,
      ),
    }),
  );
  await page.setContent(
    `<div id="box" style="width:0;height:0;overflow:hidden"><iframe src="http://background-preview.test/scene/" sandbox="allow-scripts" style="width:100%;height:100%;border:0"></iframe></div>`,
  );
  const canvas = page.frameLocator("iframe").frameLocator("iframe").locator("canvas");
  await expect(canvas).toHaveAttribute("width", "1");
  await page.locator("#box").evaluate((box) => {
    box.style.width = "640px";
    box.style.height = "400px";
  });
  await expect(canvas).toHaveAttribute("width", "640");
  await expect(canvas).toHaveAttribute("height", "400");
});

/** Appearance is tabbed; every tab stays mounted but only the selected one is visible. */
async function openAppearanceTab(page: Page, name: string) {
  await page.getByRole("tab", { name, exact: true }).click();
}

/** Background layers are rows whose editors stay hidden until the row is opened. */
async function openBackgroundLayer(page: Page, layer: "Color" | "Glass") {
  await openAppearanceTab(page, "Background");
  const disclosure = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("switch", { name: layer, exact: true }) })
    .getByRole("button")
    .first();
  if ((await disclosure.getAttribute("aria-expanded")) !== "true") await disclosure.click();
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`workspace gradients retain custom designs and synchronize windows: ${theme} ${width}`, async ({
    page,
    context,
    browserName,
  }) => {
    const key = "bycoda.workspaceBackground.v1";
    const url = `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`;
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(url);
    const group = page.locator('[data-setting-id="workspace-background"]');
    // The Color layer's editor stays closed until its row is opened.
    const openColorLayer = async () => {
      await openBackgroundLayer(page, "Color");
      await expect(group).toBeVisible();
    };
    await openColorLayer();
    const stored = () =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), key);
    const previousGlass = await page.evaluate(() =>
      ["bycoda.bodyGlass", "bycoda.windowGlass"].map((key) => localStorage.getItem(key)),
    );
    await group.getByRole("button", { name: "Ocean", exact: true }).click();
    await expect.poll(stored).toMatchObject({ enabled: true });
    const type = group.getByRole("radiogroup", { name: "Gradient type", exact: true });
    // The bar is a pure preview; its colors are hex chips below it: one for Solid, three otherwise.
    const chips = group.getByRole("button", { name: /^Color \d$/ });
    await type.getByRole("radio", { name: "Solid", exact: true }).click();
    await expect(chips).toHaveCount(1);
    await expect(chips.first()).toHaveText(/^#[0-9A-F]{6}$/);
    await type.getByRole("radio", { name: "Linear", exact: true }).click();
    await expect(chips).toHaveCount(3);
    await expect(chips).toHaveText([/^#[0-9A-F]{6}$/, /^#[0-9A-F]{6}$/, /^#[0-9A-F]{6}$/]);
    const chipBoxes = await chips.evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().top)),
    );
    expect(new Set(chipBoxes).size).toBe(1);
    const dial = group.getByRole("slider", { name: "Gradient angle", exact: true });
    const initial = (await stored()).angle;
    await dial.press("ArrowRight");
    // Edits are applied on the next animation frame.
    await expect.poll(async () => (await stored()).angle).not.toBe(initial);
    const angle = (await stored()).angle;
    await type.getByRole("radio", { name: "Radial", exact: true }).click();
    await expect(dial).toHaveCount(0);
    await expect(chips).toHaveCount(3);
    expect((await stored()).angle).toBe(angle);
    await type.getByRole("radio", { name: "Linear", exact: true }).click();
    await group.getByRole("button", { name: "Color 1", exact: true }).click();
    await page.getByRole("textbox", { name: "Hex color", exact: true }).fill("#2244aa");
    await expect.poll(async () => (await stored()).colors[0]).toBe("#2244aa");
    await page.keyboard.press("Escape");
    const design = await stored();
    const toggle = page.getByRole("switch", { name: "Color", exact: true });
    await toggle.click();
    await expect(page.locator("html")).not.toHaveClass(/has-workspace-background/);
    expect((await stored()).colors).toEqual(design.colors);
    await toggle.click();
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/has-workspace-background/);
    expect(await stored()).toEqual(design);
    expect(
      await page.evaluate(() =>
        ["bycoda.bodyGlass", "bycoda.windowGlass"].map((key) => localStorage.getItem(key)),
      ),
    ).toEqual(previousGlass);
    const sibling = await context.newPage();
    try {
      await sibling.goto(url);
      await expect(sibling.locator("html")).toHaveClass(/has-workspace-background/);
      await openColorLayer();
      const before = (await stored()).angle;
      await dial.press("ArrowRight");
      // Edits are applied on the next animation frame.
      await expect.poll(async () => (await stored()).angle).not.toBe(before);
      const changed = await stored();
      await expect
        .poll(() =>
          sibling.evaluate(() => getComputedStyle(document.documentElement).backgroundImage),
        )
        .toContain(`${changed.angle}deg`);
      if (browserName === "chromium") {
        const cdp = await context.newCDPSession(page);
        try {
          await cdp.send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
          });
          await expect
            .poll(() =>
              page.evaluate(() => getComputedStyle(document.documentElement).backgroundImage),
            )
            .toBe("none");
          await expect(
            group.getByText(
              "Your accessibility settings hide workspace backgrounds. Your design is still saved.",
              { exact: true },
            ),
          ).toBeVisible();
          expect((await stored()).enabled).toBe(true);
        } finally {
          await cdp.send("Emulation.setEmulatedMedia", { features: [] });
          await cdp.detach();
        }
      }
    } finally {
      await sibling.close();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  });
}

for (const { theme, width } of themeByWidth([390, 1440])) {
  test(`terminal typography settings: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=tr`,
    );
    await openAppearanceTab(page, "Tipografi");
    // Terminal text follows the code font until the owner picks a separate terminal font.
    const font = page
      .locator('[data-setting-id="terminal-font"]')
      .getByRole("button", { name: /^Terminal yazı tipi:/ });
    await expect(font).toContainText("Kod fontuyla aynı");
    await font.click();
    await page.getByRole("combobox", { name: /Yazı tiplerinde ara/ }).fill("JetBrains Mono");
    await page.getByRole("option", { name: /^JetBrains Mono/ }).click();
    const size = page.getByRole("spinbutton", { name: "Terminal yazı boyutu", exact: true });
    await size.fill("14");
    await size.blur();
    await expect(size).toHaveValue("14");
    await page
      .locator('[data-setting-id="terminal-font-weight"]')
      .getByRole("radio", { name: "Kalın", exact: true })
      .click();
    await page
      .locator('[data-setting-id="terminal-line-height"]')
      .getByRole("radio", { name: "1,35×", exact: true })
      .click();
    const saved = () =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem("bycoda.appearancePreferences.v1") ?? "{}"),
      );
    await expect.poll(saved).toMatchObject({
      terminalFont: "JetBrains Mono",
      terminalFontSource: "custom",
      terminalSize: 14,
      terminalWeight: 700,
      terminalLineHeight: 1.35,
      codeSize: 13,
    });
    await page.reload();
    await openAppearanceTab(page, "Tipografi");
    await expect(font).toContainText("JetBrains Mono");
    await expect(size).toHaveValue("14");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  });
}
import { mkdirSync } from "node:fs";

for (const theme of ["dark", "light"]) {
  test(`code theme follows appearance and persists: ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=tr`,
    );
    const row = page.locator('[data-setting-id="code-theme"]');
    await openAppearanceTab(page, "Tipografi");
    await row.scrollIntoViewIfNeeded();
    await row.getByRole("radio", { name: "Dracula", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-code-theme", "dracula");
    const keyword = page.locator(".code-sample-keyword").first();
    await expect(keyword).toHaveCSS(
      "color",
      theme === "dark" ? "rgb(255, 121, 198)" : "rgb(207, 34, 46)",
    );
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-code-theme", "dracula");
    await openAppearanceTab(page, "Tipografi");
    await expect(row.getByRole("radio", { name: "Dracula", exact: true })).toBeChecked();
    await row.scrollIntoViewIfNeeded();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
    mkdirSync("temp/verification/2026-10-19-code-themes", { recursive: true });
    await row.screenshot({
      path: `temp/verification/2026-10-19-code-themes/${theme}-theme-control.png`,
    });
  });
}

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`general settings dependencies and language choices: ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?section=general&theme=${theme}&lang=en`);
    const general = page.locator(".general-settings");
    const awake = general.getByRole("switch", {
      name: "Prevent sleep while agents work",
      exact: true,
    });
    const screen = general.getByRole("switch", { name: "Keep the screen on", exact: true });
    const duration = general
      .locator('[data-setting-id="keep-awake-duration"]')
      .getByRole("button", { name: /^Stay awake after agents finish:/ });
    // Keeping the machine awake is on by default; turning it off disables its dependents.
    await expect(awake).toBeChecked();
    await expect(screen).toBeEnabled();
    await awake.click();
    await expect(screen).toBeDisabled();
    await expect(duration).toBeDisabled();
    await awake.focus();
    await page.keyboard.press("Space");
    await expect(screen).toBeEnabled();
    await screen.click();
    await duration.click();
    await page.getByRole("option", { name: "15 minutes", exact: true }).click();
    await awake.click();
    await expect(screen).toBeDisabled();
    await page.reload();
    await expect(screen).toBeChecked();
    await expect(screen).toBeDisabled();
    await awake.click();
    await expect(duration).toContainText("15 minutes");
    await expect(screen).toBeChecked();
    const language = general.locator(
      '[data-setting-id="git-language"] button[aria-haspopup="listbox"]',
    );
    await language.focus();
    await language.press("Enter");
    await page.getByRole("option", { name: "English", exact: true }).click();
    await expect(language).toContainText("English");
    await expect(general.locator('[data-setting-id="technical-language"]')).toContainText(
      "Follow application language",
    );
    await expect(general.getByText("Changes save automatically", { exact: true })).toHaveCount(0);
    const restoreDefaults = page.getByRole("button", { name: "Restore defaults", exact: true });
    await restoreDefaults.press("Enter");
    await expect(page.getByRole("dialog", { name: "Restore defaults", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(restoreDefaults).toBeFocused();
    await expect(general.locator('[data-setting-id="update"] code').first()).toBeVisible();
    const overflows = await general.evaluate((root) =>
      [...root.querySelectorAll(".settings-row, .settings-group-heading, .general-update-actions")]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.className),
    );
    expect(overflows).toEqual([]);
    mkdirSync("temp/verification/2026-10-18-general-settings", { recursive: true });
    await page.locator("[data-settings-scroller]").evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.screenshot({
      path: `temp/verification/2026-10-18-general-settings/${theme}-${width}-top.png`,
    });
    await general.locator('[data-setting-id="update"]').scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `temp/verification/2026-10-18-general-settings/${theme}-${width}-bottom.png`,
    });
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`appearance dialog header aligns its actions: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?dialog=1&section=appearance&theme=${theme}&lang=en`,
    );
    await page.getByTestId("open-settings").click();
    const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
    await dialog.getByRole("tab", { name: "Background", exact: true }).click();
    const evidence = "temp/verification/settings-header";
    mkdirSync(evidence, { recursive: true });
    await dialog.screenshot({ path: `${evidence}/appearance-${theme}-${width}.png` });

    const close = (await dialog.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
    for (const name of [
      "Search settings",
      "Preview in app",
      "Reset all appearance settings",
      "Maximize",
    ]) {
      const action = await dialog.getByRole("button", { name, exact: true }).boundingBox();
      expect(action, name).not.toBeNull();
      expect(
        Math.abs(action!.y + action!.height / 2 - close.y - close.height / 2),
        name,
      ).toBeLessThanOrEqual(1);
    }
    const maximize = (await dialog
      .getByRole("button", { name: "Maximize", exact: true })
      .boundingBox())!;
    expect(close.x - maximize.x - maximize.width).toBeLessThanOrEqual(8);
    await expect(dialog.getByRole("button", { name: "About this page", exact: true })).toHaveCount(
      0,
    );
    const reset = dialog.getByRole("button", {
      name: "Reset all appearance settings",
      exact: true,
    });
    await reset.press("Enter");
    const confirmation = page.getByRole("dialog", { name: "Restore defaults", exact: true });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(reset).toBeFocused();
    await expect(dialog.getByRole("tab", { name: "Background", selected: true })).toBeVisible();
  });
}

test("appearance topics stay visible and support search into nested controls", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=dark&lang=en");
  const topics = page.getByRole("tablist", { name: "Appearance", exact: true }).getByRole("tab");
  await expect(topics).toHaveText([
    "Theme",
    "Background",
    "Interface",
    "Chat",
    "Typography",
    "Motion",
    "Community",
  ]);
  await page.screenshot({ path: testInfo.outputPath("appearance-overview-dark.png") });
  await openAppearanceTab(page, "Typography");
  await expect(page.locator('[data-setting-id="code-font-size"]')).toBeVisible();
  // No setting is a collapsed section; the Transcript preview's sample step row is the only disclosure.
  await expect
    .poll(() =>
      page
        .locator(".appearance-settings details, .appearance-settings summary")
        .evaluateAll(
          (nodes) => nodes.filter((node) => !node.closest("[data-transcript-preview]")).length,
        ),
    )
    .toBe(0);

  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search settings", exact: true })
    .fill("Dark-mode lightness");
  await page.getByRole("option").filter({ hasText: "Dark-mode lightness" }).click();
  await expect(page.locator('[data-setting-id="dark-lightness"]')).toBeVisible();

  // Expanded content must stay contained at intermediate and narrow widths too.
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    // Open rows outset their hover surface into the form padding, so the padded form and the
    // scroller are the boundaries that must stay free of horizontal overflow.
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
  }
  await page.screenshot({ path: testInfo.outputPath("appearance-expanded.png") });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=light&lang=tr");
  await expect(
    page.getByRole("tablist", { name: "Görünüm", exact: true }).getByRole("tab"),
  ).toHaveCount(7);
  await page.screenshot({ path: testInfo.outputPath("appearance-overview-light-tr.png") });
});

test("control density persists shared control targets and resets without changing fonts", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("bycoda.appearancePreferences.v1"))
      localStorage.setItem(
        "bycoda.appearancePreferences.v1",
        JSON.stringify({ interfaceFont: "Verdana", codeSize: 15 }),
      );
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=light&lang=en");
  await openAppearanceTab(page, "Interface");
  const row = page.locator('[data-setting-id="control-density"]');
  const density = row.getByRole("radiogroup", { name: "Control density", exact: true });
  const radio = (name: string) => density.getByRole("radio", { name, exact: true });
  await expect(radio("Comfortable")).toBeChecked();
  await radio("Touch").click();
  await expect(page.locator("html")).toHaveAttribute("data-control-density", "touch");
  expect((await radio("Touch").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.reload();
  await openAppearanceTab(page, "Interface");
  await expect(radio("Touch")).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-control-density", "touch");
  await row.getByRole("button", { name: "Restore default", exact: true }).click();
  await expect(radio("Comfortable")).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-control-density", "comfortable");
  expect((await radio("Comfortable").boundingBox())!.height).toBeLessThan(44);
  expect(
    await page
      .locator("html")
      .evaluate((node) => (node as HTMLElement).style.getPropertyValue("--font-sans")),
  ).toBe('"Verdana", sans-serif');
});

test("elastic appearance adjustments retain bounds, persistence and light-mode gates", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Blur is adjustable on macOS only; present a Mac platform so the slider's bounds are exercised.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
    // The default live background covers the window, which leaves nothing for Glass to show.
    localStorage.setItem("bycoda.liveBackground.v1", "none");
  });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=dark&lang=en");
  await page.getByRole("radio", { name: /^Olive/ }).click();
  await openBackgroundLayer(page, "Glass");
  // Glass is off by default off Linux; the sliders only act while it is on.
  const glass = page.getByRole("switch", { name: "Glass", exact: true });
  if (!(await glass.isChecked())) await glass.click();
  const opacity = page
    .locator('[data-setting-id="sidebar-opacity"]')
    .getByRole("slider", { name: "Sidebar opacity", exact: true });
  await opacity.press("Home");
  await opacity.press("End");
  await expect(opacity).toHaveAttribute("aria-valuenow", "100");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("bycoda.sidebarOpacity")))
    .toBe("1");
  await opacity.press("ArrowLeft");
  await expect(opacity).toHaveAttribute("aria-valuetext", "99%");
  await page.screenshot({
    path: "temp/verification/2026-10-16-ui-system/W5a-SETTINGS-elastic-custom-dark.png",
  });
  await page.reload();
  await openBackgroundLayer(page, "Glass");
  await expect(opacity).toHaveAttribute("aria-valuenow", "99");
  const blur = page
    .locator('[data-setting-id="blur"]')
    .getByRole("slider", { name: "Blur radius", exact: true });
  await blur.press("Home");
  await expect(blur).toHaveAttribute(
    "aria-valuenow",
    (await blur.getAttribute("aria-valuemin")) ?? "",
  );
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=light&lang=en");
  await openBackgroundLayer(page, "Glass");
  await expect(opacity).toHaveAttribute("aria-disabled", "true");
  await expect(blur).toHaveAttribute("aria-disabled", "true");
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

const sections = [
  "general",
  "appearance",
  "notifications",
  "keybindings",
  "workspace",
  "terminal",
  "chat",
  "providers",
  "usage",
  "mcp",
  "skills",
  "inbox",
  "worktrees",
  "groupLock",
  "archive",
  "connections",
  "policies",
];

for (const { theme, width } of themeByWidth([390, 1280])) {
  test(`keybindings recording and filters: ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=keybindings&theme=${theme}&lang=en`,
    );
    const search = page.getByRole("searchbox", { name: "Filter keybindings", exact: true });
    const geometry = await page
      .locator('[data-settings-section="keybindings"]')
      .evaluate((form) => {
        const style = getComputedStyle(form);
        return {
          available:
            form.clientWidth -
            parseFloat(style.paddingInlineStart) -
            parseFloat(style.paddingInlineEnd),
          content: form.querySelector(".settings-group")!.getBoundingClientRect().width,
        };
      });
    expect(geometry.content).toBeGreaterThan(geometry.available * 0.98);
    await search.fill("Open Inbox");
    const recorder = page.getByRole("button", {
      name: "Change App: Open Inbox shortcut",
      exact: true,
    });
    await expect(recorder).toBeVisible();
    await recorder.click();
    await page.keyboard.press("Control+Alt+q");
    await expect(recorder).toContainText("Q");
    // The reset action marks a changed binding; the default sits in the row's info.
    await expect(
      page.getByRole("button", { name: "Reset App: Open Inbox shortcut", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/^Default:/)).toBeVisible();
    const feedback = page
      .locator(".settings-row")
      .filter({ has: recorder })
      .getByRole("status")
      .filter({ hasText: "Saved" });
    // Saved confirmation is a quiet status with no redundant details disclosure.
    await expect(feedback).toHaveText("Saved");
    await expect(feedback.getByRole("button")).toHaveCount(0);
    await page.reload();
    await search.fill("Open Inbox");
    await expect(recorder).toContainText("Q");
    await recorder.click();
    await page.keyboard.press("Escape");
    await expect(recorder).toContainText("Q");
    await recorder.click();
    await page.keyboard.press("Control+k");
    const conflict = page.getByRole("alert");
    await expect(conflict).toContainText("Could not save shortcut");
    // The conflicting owner is the cause, which opens from the alert's Details action.
    await conflict.getByRole("button", { name: "Details" }).click();
    await expect(page.getByText(/Already used by/).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(recorder).toContainText("Q");
    const recorderBounds = (await recorder.boundingBox())!;
    const resetBounds = (await page
      .getByRole("button", {
        name: "Reset App: Open Inbox shortcut",
        exact: true,
      })
      .boundingBox())!;
    // Conflict feedback must not collapse the recorder beneath its reset
    // action and leave pointer activation waiting behind another control.
    expect(recorderBounds.width).toBeGreaterThan(40);
    expect(recorderBounds.x + recorderBounds.width).toBeLessThanOrEqual(resetBounds.x + 1);
    if ([390, 800, 1280].includes(width)) {
      const conflictCaptures =
        "temp/verification/2026-11-01-release-performance/keybindings-conflict";
      mkdirSync(conflictCaptures, { recursive: true });
      await page.screenshot({ path: `${conflictCaptures}/${theme}-${width}.png` });
    }
    await recorder.click();
    await page.keyboard.press("Delete");
    await expect(recorder).toContainText("Disabled");
    // Status filters are one click, with no popover to open first.
    await page.getByRole("radio", { name: "Disabled", exact: true }).click();
    await expect(recorder).toBeVisible();
    await page.getByRole("button", { name: "Reset App: Open Inbox shortcut", exact: true }).click();
    await expect(page.getByText("No matching bindings")).toBeVisible();
    // With no rows the empty state owns the one reset action.
    await page.getByRole("button", { name: "Clear search and filters", exact: true }).click();
    await expect(recorder).toBeVisible();
    await expect(recorder).toContainText("I");
    // Filters reset independently of the search text, so clear it before searching by category.
    await search.clear();
    await page.getByRole("button", { name: "Category: All categories", exact: true }).click();
    await page.getByRole("option", { name: "Pane", exact: true }).click();
    await page.getByRole("radio", { name: "Unassigned", exact: true }).click();
    const layoutRecorder = page.getByRole("button", {
      name: "Change Pane: Arrange Grid shortcut",
      exact: true,
    });
    await expect(layoutRecorder).toContainText("Unassigned");
    const firstRow = page.locator(".settings-row").first();
    expect((await firstRow.boundingBox())!.height).toBeLessThan(120);
    await expect(firstRow).not.toContainText("When: Always");
    await page.getByRole("heading", { name: "Shortcuts", exact: true }).scrollIntoViewIfNeeded();
    await layoutRecorder.click();
    await page.keyboard.press("Control+Alt+g");
    await expect(layoutRecorder).toHaveCount(0);
    await page.getByRole("button", { name: "Reset filters", exact: true }).click();
    await expect(layoutRecorder).toContainText("G");
    await page
      .getByRole("button", { name: "Reset Pane: Arrange Grid shortcut", exact: true })
      .click();
    await expect(layoutRecorder).toContainText("Unassigned");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/2026-10-15-keybindings/${theme}-${width}.png`,
    });
    // The recording rules are no longer explained by an inline help popover.
    await expect(page.getByRole("button", { name: "Shortcut help", exact: true })).toHaveCount(0);
  });
}
const languages = ["en", "tr", "ja"];
const captures = "temp/verification/settings-integrated/screens";

test("shared appearance controls preserve palette persistence and provide color recovery", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`,
      );
      const studio = page.getByRole("region", { name: "Theme and colors", exact: true });
      // The 9 workspace-preview galleries were replaced by named palette chips and a segmented scheme.
      await expect(studio.locator(".appearance-workspace-preview")).toHaveCount(0);
      await expect(
        studio.getByRole("radiogroup", { name: "Color scheme", exact: true }).getByRole("radio"),
      ).toHaveCount(3);
      await expect(studio.locator("details, summary")).toHaveCount(0);
      const olive = studio.getByRole("radio", { name: /^Olive/ });
      const palettes = studio.getByRole("radiogroup", { name: "Theme palettes", exact: true });
      await expect(palettes.getByRole("radio")).toHaveCount(6);
      for (const name of ["bycoda", "Olive", "Tide", "Kiln", "Dusk", "Ink"]) {
        const palette = palettes.getByRole("radio", { name: new RegExp(`^${name}`) });
        await palette.scrollIntoViewIfNeeded();
        await expect(palette).toBeInViewport();
      }
      await olive.click();
      await expect(olive).toBeChecked();
      await page.reload();
      await expect(olive).toBeChecked();
      await studio.getByRole("button", { name: "Reset colors", exact: true }).click();
      await expect(studio.getByRole("radio", { name: /^bycoda/ })).toBeChecked();
      await studio
        .getByRole("radiogroup", { name: "Color scheme", exact: true })
        .getByRole("radio", { name: theme === "light" ? "Light" : "Dark", exact: true })
        .click();
      await expect(page.locator("html")).toHaveClass(
        theme === "light" ? /theme-light/ : /^(?!.*theme-light)/,
      );
      await studio
        .getByRole("radiogroup", { name: "Color scheme", exact: true })
        .evaluate((node) => {
          const scroller = node.closest<HTMLElement>("[data-settings-scroller]")!;
          scroller.scrollTop +=
            node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          window.scrollTo(0, 0);
        });
      await page.screenshot({
        path: testInfo.outputPath(`appearance-${width}-${theme}.png`),
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
});

test("category keyboard navigation retains focus and search opens an advanced control", async ({
  page,
}) => {
  await page.goto("/tests/browser/settings/settings.html");
  const tabs = page
    .getByRole("tablist", { name: "Settings categories", exact: true })
    .getByRole("tab");
  await expect(tabs.first()).toBeVisible();
  await tabs.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(tabs.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tabs.first()).toBeFocused();
  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Search settings", exact: true }).fill("Saturation");
  await expect(page.getByRole("option").first()).toContainText("Saturation");
  await page.getByRole("combobox", { name: "Search settings", exact: true }).press("Enter");
  const target = page.locator('[data-setting-id="saturation"]');
  await expect(target).toBeVisible();
  await expect(target.getByRole("slider")).toBeFocused();
  await expect(target.locator("xpath=ancestor::details")).toHaveCount(0);
  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Search settings", exact: true });
  await search.fill("Codex, Add existing account");
  await expect(page.getByRole("option").first()).toContainText("Codex");
  await search.press("Enter");
  const terminalProfiles = page.getByRole("dialog", {
    name: "Accounts on this computer",
    exact: true,
  });
  await expect(terminalProfiles).toBeVisible();
  await expect(
    page.locator('[data-setting-id="terminal-account-profiles-codex"] button').first(),
  ).toBeFocused();
  await expect(page.locator(".provider-cli-option[aria-current=true]")).toContainText("Codex");
  await page.keyboard.press("Escape");
  await expect(terminalProfiles).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add existing account", exact: true }),
  ).toBeFocused();
  await expect(page.getByRole("button", { name: "Search settings", exact: true })).toBeVisible();
});

test("automatic settings preserve values and dependent controls after reopening and reload", async ({
  page,
}) => {
  await page.goto("/tests/browser/settings/settings.html");
  const toggle = page.locator('[data-setting-id="keep-awake"] [role="switch"]');
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "Back to workspace" }).click();
  await page.getByRole("button", { name: "Reopen settings" }).click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.getByRole("tab", { name: "Notifications", exact: true }).click();
  const summary = page.getByRole("switch", { name: "Daily summary", exact: true });
  await expect(summary).toBeDisabled();
  await expect(page.locator('[data-setting-id="notifications"]')).toContainText(
    "Show desktop alerts while bycoda is in the background.",
  );
  await expect(
    page.locator('[data-setting-id="notification-event-finished"] input[type="checkbox"]'),
  ).toHaveCount(0);
  await page.getByRole("switch", { name: "Desktop notifications", exact: true }).click();
  await expect(summary).toBeEnabled();
});

test("explicit template validation, save status and persistence preserve the last saved value", async ({
  page,
}) => {
  await page.goto("/tests/browser/settings/settings.html?section=chat");
  await page.getByRole("button", { name: "Add template", exact: true }).click();
  await page.getByRole("button", { name: "Save templates", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("textbox", { name: "Template name", exact: true }).fill("Review code");
  await page
    .getByRole("textbox", { name: "Template text", exact: true })
    .fill("Find bugs and explain their impact.");
  await page.getByRole("button", { name: "Save templates", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
  await page.getByRole("textbox", { name: "Template text", exact: true }).fill("Unsaved revision");
  await page.getByRole("button", { name: "Back to workspace" }).click();
  await page.getByRole("button", { name: "Reopen settings" }).click();
  // The unsaved draft survives closing and reopening Settings and stays visibly unsaved;
  // discarding it restores the last saved value.
  await expect(page.getByRole("textbox", { name: "Template text", exact: true })).toHaveValue(
    "Unsaved revision",
  );
  await expect(page.getByRole("button", { name: "Save templates", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Discard changes and reload", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Template text", exact: true })).toHaveValue(
    "Find bugs and explain their impact.",
  );
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Template name", exact: true })).toHaveValue(
    "Review code",
  );
});

// Every locale/theme/size uses the same real 17-category screen. Screenshots
// support manual review; geometry assertions catch disappearing/overflowing fields.
for (const lang of languages)
  for (const [theme, width] of [
    ["light", 390],
    ["dark", 1440],
  ] as const) {
    test(`all categories and advanced fields: ${lang} ${theme} ${width}`, async ({ page }) => {
      test.setTimeout(180_000);
      mkdirSync(captures, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const section of sections) {
        await page.goto(
          `/tests/browser/settings/settings.html?lang=${lang}&theme=${theme}&section=${section}`,
        );
        await expect(page.locator(".bycoda-settings-panel")).toBeVisible();
        const categoryPicker = page.locator(".bycoda-settings-category-picker");
        await expect(
          (await categoryPicker.isVisible())
            ? categoryPicker.getByRole("button")
            : page.locator(".bycoda-settings-categories").getByRole("tab", { selected: true }),
        ).toBeVisible();
        await expect(page.locator(".bycoda-settings-panel")).toBeVisible();
        await page.waitForTimeout(100);
        const overflow = await page.locator(".bycoda-settings-panel").evaluate((panel) => {
          const bounds = panel.getBoundingClientRect();
          return [
            ...panel.querySelectorAll<HTMLElement>(
              "input,textarea,[role=switch],[role=slider],[aria-haspopup=listbox]",
            ),
          ]
            .filter((node) => node.getClientRects().length > 0)
            .filter((node) => {
              const rect = node.getBoundingClientRect();
              return rect.width < 1 || rect.left < bounds.left - 2 || rect.right > bounds.right + 2;
            })
            .map((node) => node.getAttribute("aria-label") ?? node.tagName);
        });
        expect(overflow, `${section} controls remain inside the panel`).toEqual([]);
        const squeezedDescriptions = await page
          .locator(".bycoda-settings-panel")
          .evaluate((panel) =>
            [...panel.querySelectorAll<HTMLElement>(".settings-group-title .settings-description")]
              .filter(
                (node) =>
                  !node.closest(".sr-only") &&
                  node.getClientRects().length > 0 &&
                  node.getBoundingClientRect().width < 150,
              )
              .map((node) => node.textContent),
          );
        expect(squeezedDescriptions, `${section} group descriptions retain readable width`).toEqual(
          [],
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        const scroller = page.locator("[data-settings-scroller]");
        if (await scroller.count()) {
          const dimensions = await scroller.evaluate((node) => ({
            height: node.clientHeight,
            total: node.scrollHeight,
          }));
          for (
            let top = 0, frame = 0;
            top < dimensions.total;
            top += Math.max(1, dimensions.height - 80), frame++
          ) {
            await scroller.evaluate((node, top) => {
              node.scrollTop = top;
            }, top);
            await page.screenshot({
              path: `${captures}/${lang}-${theme}-${width}-${section}-${frame}.png`,
            });
          }
        } else
          await page.screenshot({
            path: `${captures}/${lang}-${theme}-${width}-${section}-0.png`,
          });
      }
      // Direct sub-screens are opened and cancelled, never saved to native state.
      for (const section of ["mcp", "worktrees", "groupLock"] as const) {
        await page.goto(
          `/tests/browser/settings/settings.html?lang=${lang}&theme=${theme}&section=${section}`,
        );
        const main = page.locator("main");
        await expect(main).toHaveAttribute("data-fixture-labels", /mcp/);
        const labels = JSON.parse((await main.getAttribute("data-fixture-labels"))!) as Record<
          string,
          string
        >;
        if (section === "worktrees")
          await page.getByRole("tab", { name: labels.worktreesTab, exact: true }).click();
        const trigger = page.getByRole("button", {
          name: labels[section === "groupLock" ? "password" : section],
          exact: true,
        });
        await trigger.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 2)).toBe(
          true,
        );
        await page.screenshot({
          path: `${captures}/${lang}-${theme}-${width}-${section}-dialog.png`,
        });
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
      expect(errors).toEqual([]);
    });
  }

import { expect, test, type Locator, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`build details keep Copy in the header ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=policies&theme=${theme}&lang=en&buildDetails=1`,
    );
    const details = page.getByTestId("build-identity-details");
    const header = details.locator("summary");
    const copy = details.getByRole("button", { name: "Copy build details", exact: true });
    await header.click();
    await expect(details).toHaveAttribute("open", "");
    await expect(details.getByText(/4b9e2169b0bd3864cebb-local/)).toBeVisible();
    const group = page.getByRole("region", { name: "About", exact: true });
    await page.mouse.move(0, 0);
    await group.screenshot({
      path: `temp/verification/settings-setup-polish/about-${theme}-${width}.png`,
    });
    await expect(
      header.getByRole("button", { name: "Copy build details", exact: true }),
    ).toBeVisible({ timeout: 1500 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await copy.click();
    await expect(details).toHaveAttribute("open", "");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("4b9e2169b0bd3864cebb-local");
    await header.click();
    await expect(details).not.toHaveAttribute("open", "");
  });
}

/** Models is tabbed; provider accounts and the provider picker live under its Providers tab. */
async function openProvidersTab(page: Page, name = "Providers") {
  await page.getByRole("tab", { name, exact: true }).click();
}

/** A Background layer row: by its switch, or by its name for the chat background, which has none. */
function layerRow(page: Page, layer: "Chat background" | "Color" | "Glass" | "Live") {
  return page
    .getByRole("listitem")
    .filter({
      has:
        layer === "Chat background"
          ? page.getByText(layer, { exact: true })
          : page.getByRole("switch", { name: layer, exact: true }),
    })
    .getByRole("button")
    .first();
}

/** Enough saved looks to overflow the grid even at desktop width. */
const SAVED_LOOK_FIXTURES = [
  "Fixture look",
  "Harbor",
  "Ember",
  "Moss",
  "Slate",
  "Dune",
  "Orchid",
  "Glacier",
  ...Array.from({ length: 16 }, (_, i) => `Landscape ${i + 1}`),
].map((name, index) => ({
  id: `fixture-look-${index}`,
  name,
  createdAt: index + 1,
  updatedAt: index + 1,
  look: {},
}));

test.describe("provider identity touch access", () => {
  test.use({ hasTouch: true });
  for (const { theme, width } of themeByWidth([1280, 800])) {
    test(`long provider identities and paths ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/settings/settings.html?section=providers&providersFixture=1&providerIdentityStress=1&theme=${theme}&lang=en`,
      );
      await openProvidersTab(page);
      const row = page.locator(".provider-account-row:visible").first();
      const name = row.locator(".provider-account-name");
      await expect(name).toContainText("Aleksandra Wiśniewska-Kowalczyk");
      await expect(name).toHaveCSS("overflow-wrap", "anywhere");
      await expect(row.getByRole("button", { name: "Default account", exact: true })).toBeVisible();
      await row.getByRole("button", { name: "Reveal email", exact: true }).tap();
      const email = row.getByRole("button", { name: "Hide email", exact: true });
      await expect(email).toHaveAttribute("aria-pressed", "true");
      await expect(email).toContainText(
        "bartholomew.fitzgerald@northwind-industries-holdings.example.com",
      );
      await page.screenshot({
        path: `temp/verification/2026-11-13-ui-coherence/providers/account-${theme}-${width}.png`,
      });
      await page.getByRole("button", { name: "Add existing account", exact: true }).tap();
      const profiles = page.getByRole("dialog", {
        name: "Accounts on this computer",
        exact: true,
      });
      await profiles.getByRole("button", { name: "Find terminal profiles", exact: true }).tap();
      const path = profiles.getByText(
        "~/AppData/Local/Northwind Industries Holdings/research-and-development/claude-work-profile",
        { exact: true },
      );
      await expect(path).toHaveCSS("overflow-wrap", "anywhere");
      await expect(path).toHaveCSS("white-space", "normal");
      for (const zoom of [1, 2]) {
        await page.evaluate((value) => {
          document.documentElement.style.zoom = String(value);
          window.dispatchEvent(new Event("resize"));
        }, zoom);
        await path.scrollIntoViewIfNeeded();
        await expect(path).toBeInViewport();
        await page.screenshot({
          path: `temp/verification/2026-11-13-ui-coherence/providers/profile-${theme}-${width}-${zoom}x.png`,
        });
      }
      await page.evaluate(() => {
        document.documentElement.style.zoom = "1";
        window.dispatchEvent(new Event("resize"));
      });
      // Adding an existing sign-in asks for its name, kind and colour before saving it.
      await profiles.getByRole("button", { name: "Add", exact: true }).tap();
      await expect(profiles).toHaveCount(0);
      const naming = page.getByRole("dialog", { name: "Add existing account", exact: true });
      await expect(naming.getByRole("textbox", { name: "Account name" })).toHaveValue(
        "International research and development workspace 🧑🏽‍💻",
      );
      await expect(naming.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
      await naming.evaluate((node) =>
        Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)),
      );
      await page.screenshot({
        path: `temp/verification/2026-11-13-ui-coherence/providers/add-existing-${theme}-${width}.png`,
      });
      await naming.getByRole("button", { name: "Cancel", exact: true }).tap();
      await expect(naming).toHaveCount(0);
      await row.getByRole("button", { name: "Hide email", exact: true }).tap();
      await expect(row.getByRole("button", { name: "Reveal email", exact: true })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    });
  }
});

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`MCP enable and disable preserve connection identity: ${theme} ${width}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=mcp&mcp=1&theme=${theme}&lang=en`,
    );
    const connections = page.locator("#setting-mcp-servers");
    // A row opens its server; enable and disable is the per-provider switch in that detail sheet.
    await connections.getByRole("button", { name: "Open server-01", exact: true }).click();
    const toggle = page.getByRole("dialog").getByRole("switch", {
      name: "Enable server-01 in Codex, Global",
      exact: true,
    });
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    await page.screenshot({ path: info.outputPath(`mcp-enable-${theme}-${width}.png`) });
    await toggle.click();
    await expect
      .poll(() =>
        page.evaluate(() => JSON.parse(sessionStorage.getItem("fixture-mcp-toggle") ?? "null")),
      )
      .toMatchObject({
        provider: "codex",
        name: "server-01",
        scope: "user",
        enabled: true,
        expectedEnabled: false,
      });
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect
      .poll(() =>
        page.evaluate(() => JSON.parse(sessionStorage.getItem("fixture-mcp-toggle") ?? "null")),
      )
      .toMatchObject({
        provider: "codex",
        name: "server-01",
        scope: "user",
        enabled: false,
        expectedEnabled: true,
      });
    await expect(toggle).not.toBeChecked();
    await page.screenshot({ path: info.outputPath(`mcp-disabled-${theme}-${width}.png`) });
  });
}

for (const theme of ["light", "dark"]) {
  for (const lang of ["en", "tr"]) {
    test(`narrow provider search preserves selection across resize: ${theme} ${lang}`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto(
        `/tests/browser/settings/settings.html?section=providers&theme=${theme}&lang=${lang}`,
      );
      await openProvidersTab(page, lang === "tr" ? "Sağlayıcılar" : "Providers");
      const picker = page.locator(".provider-cli-select").getByRole("button");
      await expect(picker).toBeVisible();
      await expect(page.locator(".provider-cli-selector")).toBeHidden();
      await picker.click();
      const search = page.getByRole("combobox", {
        name: lang === "tr" ? "Sağlayıcı ara…" : "Search providers…",
        exact: true,
      });
      await expect(search).toBeFocused();
      await search.fill("Codex");
      const option = page.getByRole("option", { name: /^Codex/ });
      await expect(option).toBeVisible();
      await option.click();
      await expect(picker).toContainText("Codex");
      await expect(picker).toBeFocused();
      await expect(page.locator(".provider-cli-detail")).toHaveAccessibleName("Codex");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: info.outputPath("provider-narrow.png") });
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(picker).toBeHidden();
      const selected = page
        .locator(".provider-cli-selector")
        .getByRole("button", { name: /^Codex,/ });
      await expect(selected).toHaveAttribute("aria-current", "true");
      await page.setViewportSize({ width: 390, height: 800 });
      await expect(picker).toContainText("Codex");
      await picker.click();
      await page.keyboard.press("Escape");
      await expect(picker).toBeFocused();
    });
  }
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`general settings minimize to tray: ${theme} ${width}`, async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    // Exercise the Windows-only control on any browser test worker.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { get: () => "Win32" });
    });
    await page.goto(`/tests/browser/settings/settings.html?section=general&theme=${theme}&lang=en`);
    const row = page.locator('[data-setting-id="minimize-to-tray"]');
    await expect(row).toBeVisible();
    const card = page
      .locator(".general-settings > .settings-group > .settings-group-content")
      .filter({ has: row });
    const rowBounds = (await row.boundingBox())!;
    const cardBounds = (await card.boundingBox())!;
    expect(rowBounds.y).toBeGreaterThanOrEqual(cardBounds.y);
    expect(rowBounds.y + rowBounds.height).toBeLessThanOrEqual(
      cardBounds.y + cardBounds.height + 1,
    );
    expect(Math.abs(cardBounds.width - rowBounds.width)).toBeLessThan(4);
    const minimizeToTray = row.getByRole("switch", { name: "Minimize to tray" });
    await expect(minimizeToTray).not.toBeChecked();
    await page.screenshot({ path: info.outputPath(`minimize-to-tray-${theme}-${width}.png`) });
    await minimizeToTray.click();
    await expect(minimizeToTray).toBeChecked();
  });
}

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`MCP compact scope and add form ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=mcp&mcp=1&theme=${theme}&lang=en`,
    );
    const connections = page.locator("#setting-mcp-servers");
    await expect(connections.getByRole("radio", { name: "Global", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(connections.getByRole("button", { name: /^Switch project/ })).toHaveCount(0);
    await expect(connections.getByText("arc", { exact: true })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-11-10-mcp/global-${theme}-${width}.png`,
    });
    await connections.getByRole("radio", { name: "Project", exact: true }).click();
    await expect(connections.getByRole("button", { name: /^Switch project/ })).toBeVisible();
    await page.screenshot({
      path: `temp/verification/2026-11-10-mcp/project-${theme}-${width}.png`,
    });
    await connections.getByRole("button", { name: "Add server", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Add MCP server", exact: true });
    await expect(modal).toBeVisible();
    await expect(modal.getByText(/Advanced/)).toHaveCount(0);
    const selectedProject = modal.getByText(/Selected project:/);
    await expect(selectedProject).toBeVisible();
    await modal.getByRole("button", { name: /^Scope:/ }).click();
    await page.getByRole("option", { name: "Global", exact: true }).click();
    await expect(selectedProject).toHaveCount(0);
    await expect(modal.getByRole("button", { name: "Add server", exact: true })).toBeVisible();
    await page.screenshot({ path: `temp/verification/2026-11-10-mcp/add-${theme}-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

test("MCP rows keep scroll, filtered first edge and actions", async ({ page }) => {
  await page.goto("/tests/browser/settings/settings.html?section=mcp&mcp=1&theme=light&lang=en");
  const connections = page.locator("#setting-mcp-servers");
  const list = connections.locator("[data-continuous-list]");
  await expect(list.locator("[data-collection-key]")).toHaveCount(25);
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await connections.getByRole("searchbox", { name: "Search MCP servers" }).fill("server-24");
  const row = list.locator("[data-collection-key]");
  await expect(row).toHaveCount(1);
  await expect(row).not.toHaveAttribute("data-row-divider", "");
  await expect(row).toHaveCSS("border-block-start-width", "0px");
  // Opening a row shows its configuration in the detail sheet.
  await row.getByRole("button", { name: "Open server-24", exact: true }).click();
  const detail = page.getByRole("dialog", { name: "server-24", exact: true });
  await expect(detail.getByText("Configuration", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`provider account row appearance ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=providers&providersFixture=1&theme=${theme}&lang=en`,
    );
    await openProvidersTab(page);
    const row = page.locator(".provider-account-row[data-action-host]:visible").first();
    await expect(row).toBeVisible();
    await row.hover();
    await row.screenshot({
      path: info.outputPath(`provider-row-${theme}-${width}.png`),
      animations: "disabled",
    });
    const actions = row.getByRole("button", { name: /^Actions for / });
    await actions.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`appearance sticky border ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`,
    );
    const header = page.locator(".appearance-generator");
    await expect(header).toBeVisible();
    await expect(header).not.toHaveAttribute("data-stuck", "");
    await expect(header).toHaveAttribute("data-surface-frame", "transparent");
    await expect(header).toHaveCSS("border-block-end-width", "1px");
    await header.screenshot({
      path: info.outputPath(`appearance-unstuck-${theme}-${width}.png`),
      animations: "disabled",
    });
    const scroller = page.locator("[data-settings-scroller]");
    await scroller.evaluate((node) => {
      node.scrollTop = 600;
    });
    await expect(header).toHaveAttribute("data-stuck", "");
    await expect(header).toHaveAttribute("data-surface-frame", "pane");
    await expect(header).toHaveCSS("border-block-end-width", "1px");
    await header.screenshot({
      path: info.outputPath(`appearance-sticky-${theme}-${width}.png`),
      animations: "disabled",
    });
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(header).not.toHaveAttribute("data-stuck", "");
    await expect(header).toHaveAttribute("data-surface-frame", "transparent");
  });
}

for (const [theme, width] of [
  ["light", 800],
  ["dark", 1280],
] as const) {
  test(`responsive settings pane borders ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/settings.html?section=chat&theme=${theme}&lang=en`);
    await page.getByRole("button", { name: "Add template", exact: true }).click();
    const editor = page.locator(".template-manager-editor");
    await expect(editor).toBeVisible();
    const edgeValues = (node: Element) => {
      const style = getComputedStyle(node);
      const probe = document.createElement("span");
      probe.style.color = "var(--ui-pane-border)";
      node.appendChild(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return {
        block: style.borderBlockStartWidth,
        inline: style.borderInlineStartWidth,
        blockColor: style.borderBlockStartColor,
        inlineColor: style.borderInlineStartColor,
        expected,
      };
    };
    const chatEdges = await editor.evaluate(edgeValues);
    expect([chatEdges.block, chatEdges.inline]).toEqual(
      width === 800 ? ["1px", "0px"] : ["0px", "1px"],
    );
    expect(width === 800 ? chatEdges.blockColor : chatEdges.inlineColor).toBe(chatEdges.expected);
    await editor.screenshot({ path: info.outputPath(`template-edge-${theme}-${width}.png`) });
  });
}

test("provider account dialogs detect legacy Team and default other plans to Personal", async ({
  page,
}) => {
  await page.goto(
    "/tests/browser/settings/settings.html?section=providers&providersFixture=1&legacyPlanKind=1&theme=dark&lang=en",
  );
  await openProvidersTab(page);
  const selectProvider = (name: RegExp) =>
    page.locator(".provider-cli-selector").getByRole("button", { name }).click();
  const edit = page.getByRole("dialog", { name: "Edit account", exact: true });
  for (const [provider, account, kind] of [
    [/^Claude Code,/, "Engineering workspace", "Work"],
    [/^Codex,/, "Studio", "Personal"],
  ] as const) {
    await selectProvider(provider);
    const row = page.locator(".provider-account-row:visible").filter({ hasText: account });
    await expect(row.getByText(kind, { exact: true })).toBeVisible();
    await row.getByRole("button", { name: `Actions for ${account}` }).click();
    await page.getByRole("menuitem", { name: "Edit account" }).click();
    await expect(edit.getByRole("radio", { name: kind })).toBeChecked();
    await edit.getByRole("button", { name: "Cancel", exact: true }).click();
  }
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`appearance selected controls ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript((looks) => {
      localStorage.setItem("bycoda.chatBackgroundLibraryId.v1", "fixture-image");
      localStorage.setItem("bycoda.savedThemes.v1", JSON.stringify(looks));
    }, SAVED_LOOK_FIXTURES);
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en&libraryProbe`,
    );
    const palette = page.getByRole("radiogroup", { name: "Theme palettes" });
    await palette.getByRole("radio").first().click();
    const selected = palette.getByRole("radio", { checked: true });
    await expect(selected).toBeVisible();
    await selected.blur();
    await expect(selected).toHaveCSS("box-shadow", /2px/);
    const paletteStyle = await selected.evaluate((element) => ({
      shadow: getComputedStyle(element).boxShadow,
      border: getComputedStyle(element).borderColor,
      background: getComputedStyle(element).backgroundColor,
    }));
    console.log(JSON.stringify({ theme, width, paletteStyle }));
    await palette.screenshot({ path: info.outputPath(`palette-${theme}-${width}.png`) });
    // Long libraries scroll vertically within the grid, with no horizontal overflow.
    const savedList = page.getByRole("list", { name: "Saved themes", exact: true });
    await expect(savedList.getByRole("listitem")).toHaveCount(SAVED_LOOK_FIXTURES.length);
    expect(
      await savedList.evaluate((list) => ({
        horizontal: list.scrollWidth > list.clientWidth + 1,
        vertical: list.scrollHeight > list.clientHeight,
      })),
    ).toEqual({ horizontal: false, vertical: true });
    await savedList.screenshot({ path: info.outputPath(`saved-${theme}-${width}.png`) });
    const lastCard = savedList.getByRole("listitem").last();
    await lastCard.scrollIntoViewIfNeeded();
    await expect(lastCard).toBeInViewport();
    expect(await savedList.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
    const savedRows = await savedList.getByRole("listitem").evaluateAll((cards) => {
      const list = cards[0]!.parentElement!.getBoundingClientRect();
      return {
        rows: new Set(cards.map((card) => Math.round(card.getBoundingClientRect().top))).size,
        inside: cards.every((card) => {
          const box = card.getBoundingClientRect();
          return box.left >= list.left - 1 && box.right <= list.right + 1;
        }),
      };
    });
    expect(savedRows.inside).toBe(true);
    expect(savedRows.rows).toBeGreaterThan(1);
    const saved = page.locator(".theme-saved-card").filter({ hasText: "Fixture look" });
    const savedActions = saved.locator(".theme-saved-actions");
    const savedMenu = saved.getByRole("button", { name: "More actions", exact: true });
    // The menu sits in its own reserved slot: visible without hover and never over the title.
    await page.mouse.move(0, 0);
    await expect(savedActions).toHaveCSS("opacity", "1");
    await expect(savedMenu).toBeVisible();
    await saved.scrollIntoViewIfNeeded();
    const savedBox = await savedActions.boundingBox();
    const titleBox = await saved.getByText("Fixture look", { exact: true }).boundingBox();
    expect(savedBox && titleBox).toBeTruthy();
    expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(savedBox!.x + 0.5);
    expect(savedBox!.width).toBeGreaterThanOrEqual(27);
    await saved
      .getByRole("button")
      .first()
      .click({ position: { x: 10, y: 10 } });
    await expect(savedActions).toHaveCSS("opacity", "1");
    expect(await savedActions.boundingBox()).toEqual(savedBox);
    await savedMenu.focus();
    await expect(savedActions).toHaveCSS("opacity", "1");
    await saved.screenshot({ path: info.outputPath(`saved-actions-${theme}-${width}.png`) });
    await selected.hover();
    await expect(selected).toHaveCSS("box-shadow", paletteStyle.shadow);
    await selected.focus();
    await selected.press("ArrowRight");
    await expect(palette.getByRole("radio").nth(1)).toBeChecked();
    await expect(palette.getByRole("radio").nth(1)).toBeFocused();
    await page.getByRole("tab", { name: "Background", exact: true }).click();
    await layerRow(page, "Chat background").click();
    // Library tiles are named after the media's display name ("Image" for an unnamed one).
    const tile = page.getByRole("button", { name: "Image", exact: true });
    await expect(tile).toBeVisible();
    const tileStyle = await tile.evaluate((element) => ({
      shadow: getComputedStyle(element).boxShadow,
      background: getComputedStyle(element).backgroundColor,
    }));
    console.log(JSON.stringify({ theme, width, tileStyle }));
    await tile.screenshot({ path: info.outputPath(`library-${theme}-${width}.png`) });
    // A library card has one menu in its reserved slot instead of per-card text buttons.
    const card = page.getByRole("list", { name: "Library", exact: true }).getByRole("listitem");
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("button")).toHaveCount(2);
    await expect(card.getByRole("button", { name: "Delete image" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Save background", exact: true })).toHaveCount(0);
    const menu = card.getByRole("button", { name: "More actions, Image", exact: true });
    await page.mouse.move(0, 0);
    await page.getByRole("tab", { name: "Background", exact: true }).focus();
    await expect(menu).toBeVisible();
    await tile.hover();
    await expect(tile).toHaveCSS("box-shadow", tileStyle.shadow);
    await tile.focus();
    await card.screenshot({ path: info.outputPath(`library-actions-${theme}-${width}.png`) });
    // The menu follows the tile in tab order and offers naming and deletion.
    await page.keyboard.press("Tab");
    await expect(menu).toBeFocused();
    await page.keyboard.press("Enter");
    const actions = page.getByRole("menu", { name: "More actions", exact: true });
    await expect(actions.getByRole("menuitem")).toHaveText(["Name", "Delete"]);
    await page.keyboard.press("Escape");
    await expect(actions).toHaveCount(0);
    await expect(menu).toBeFocused();
  });
}

test("appearance selection controls respond to touch", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("bycoda.chatBackgroundLibraryId.v1", "fixture-image");
    localStorage.setItem(
      "bycoda.savedThemes.v1",
      JSON.stringify([
        { id: "fixture-look", name: "Fixture look", createdAt: 1, updatedAt: 1, look: {} },
      ]),
    );
  });
  await page.goto(
    "/tests/browser/settings/settings.html?section=appearance&theme=dark&lang=en&libraryProbe",
  );
  await expect(
    page
      .locator(".theme-saved-card")
      .filter({ hasText: "Fixture look" })
      .locator(".theme-saved-actions"),
  ).toHaveCSS("opacity", "1");
  const palettes = page.getByRole("radiogroup", { name: "Theme palettes" });
  const option = palettes.getByRole("radio").nth(1);
  await option.tap();
  await expect(option).toBeChecked();
  await expect(option).toHaveCSS("box-shadow", /2px/);
  await page.getByRole("tab", { name: "Background", exact: true }).tap();
  await layerRow(page, "Chat background").tap();
  const image = page.getByRole("button", { name: "Image", exact: true });
  // Touch has no hover: the card menu is always shown in its own slot.
  const menu = page.getByRole("button", { name: "More actions, Image", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("opacity", "1");
  await image.tap();
  // The applied card is marked current; ActionHost paints its selected fill on the card.
  await expect(image).toHaveAttribute("aria-current", "true");
  await menu.tap();
  await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
  await context.close();
});

for (const [theme, width] of [
  ["light", 800],
  ["dark", 1280],
] as const) {
  test(`managed workspace row action states ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?collectionWorktrees=1&theme=${theme}&lang=en`,
    );
    const row = page.getByRole("listitem").filter({ hasText: "Managed workspace" });
    const actions = row.locator(".settings-collection-actions");
    await expect(actions).toHaveCSS("opacity", "0.6");
    const box = await actions.boundingBox();
    await row.hover();
    await expect(actions).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await row.getByRole("button", { name: "Review changes" }).focus();
    await expect(actions).toHaveCSS("opacity", "1");
    await row.getByRole("button", { name: "Review changes" }).blur();
    await row.locator("summary").click();
    await page.mouse.move(0, 0);
    await expect(actions).toHaveCSS("opacity", "1");
    expect(await actions.boundingBox()).toEqual(box);
    await row.screenshot({ path: info.outputPath(`managed-workspace-${theme}-${width}.png`) });
  });
}
test("managed workspace actions remain visible on coarse pointer", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 800, height: 900 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.goto("/tests/browser/settings/settings.html?collectionWorktrees=1&theme=dark&lang=en");
  const row = page.getByRole("listitem").filter({ hasText: "Managed workspace" });
  await expect(row.locator(".settings-collection-actions")).toHaveCSS("opacity", "1");
  await context.close();
});

test("settings heading responsive visibility baseline", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/settings/settings.html?section=chat&theme=light&lang=en");
    const title = page.locator(".settings-page-bar .settings-page-title");
    const style = await title.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        position: s.position,
        width: s.width,
        height: s.height,
        overflow: s.overflow,
        margin: s.marginTop,
        clip: s.clipPath,
      };
    });
    // The one h1 is the route title; a settings page title is an h2 (Heading default for page).
    expect(await title.evaluate((el) => el.tagName)).toBe("H2");
    if (width === 390)
      expect(style).toEqual({
        position: "absolute",
        width: "1px",
        height: "1px",
        overflow: "hidden",
        margin: "-1px",
        clip: "inset(50%)",
      });
    else expect(style.position).toBe("static");
  }
});

test("background layer row interaction baseline", async ({ page }) => {
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=light&lang=en");
  await page.getByRole("tab", { name: "Background", exact: true }).click();
  await layerRow(page, "Chat background").click();
  const toggle = page.getByRole("switch", { name: "Chat background layer" });
  const row = toggle.locator("xpath=ancestor::*[@data-settings-part='row'][1]");
  const read = () =>
    row.evaluate((el) => {
      const s = getComputedStyle(el);
      return { background: s.backgroundColor, border: s.borderTopWidth };
    });
  const rest = await read();
  await row.hover();
  const hover = await read();
  await toggle.focus();
  const focus = await read();
  expect(rest).toEqual({ background: "rgba(0, 0, 0, 0)", border: "0px" });
  expect(hover).toEqual(rest);
  expect(focus).toEqual(rest);
  const checked = await toggle.getAttribute("aria-checked");
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-checked", checked === "true" ? "false" : "true");
});

for (const { theme, width } of themeByWidth([800, 1280]))
  for (const empty of [false, true]) {
    test(`provider account dialogs ${empty ? "empty" : "populated"} ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `/tests/browser/settings/settings.html?section=providers&providersFixture=1${empty ? "&emptyProvider" : ""}&theme=${theme}&lang=en`,
      );
      await openProvidersTab(page);
      await page.evaluate(() => {
        document.documentElement.dataset.canvasBackground = "pure";
      });
      const group = page.locator("#setting-provider-accounts");
      const body = group.locator(".provider-accounts-body:visible");
      if (empty) await expect(body.locator(".provider-account-empty")).toBeVisible();
      else await expect(body.locator(".provider-account-row")).toHaveCount(1);
      const add = group.getByRole("button", { name: "Add account" });
      await add.click();
      const editor = page.getByRole("dialog", { name: "Add account", exact: true });
      await expect(editor).toBeVisible();
      // A dialog paints its fill on the shared backdrop layer inside the frame.
      const background = async (dialog: Locator) =>
        dialog.evaluate(
          (element) =>
            getComputedStyle(element.querySelector(".popover-backdrop") ?? element).backgroundColor,
        );
      const addBackground = await background(editor);
      expect(addBackground).not.toBe("rgba(0, 0, 0, 0)");
      const draft = editor.getByRole("textbox", { name: "Account name", exact: true });
      await expect(draft).toBeFocused();
      await expect(draft).not.toHaveAttribute("aria-invalid", "true");
      await expect(editor.getByRole("radio")).toHaveCount(3);
      await expect(editor.getByRole("radio", { name: "Personal" })).toBeChecked();
      await expect(editor.getByRole("radio", { name: "Work" })).not.toBeChecked();
      await expect(editor.getByRole("radio", { name: "Shared" })).not.toBeChecked();
      await expect(editor.getByRole("button", { name: "Sign in and add" })).toBeDisabled();
      await draft.fill("Unsaved test account");
      await expect(editor.getByRole("button", { name: "Sign in and add" })).toBeEnabled();
      await editor.getByText("Work", { exact: true }).click({ timeout: 5000 });
      await expect(editor.getByRole("radio", { name: "Work" })).toBeChecked();
      await expect(editor.getByRole("button", { name: "Sign in and add" })).toBeEnabled();
      await editor.getByRole("button", { name: /^Color for Unsaved test account:/ }).click();
      await page.getByRole("button", { name: "Blue", exact: true }).click();
      await expect(
        editor.getByRole("button", { name: "Color for Unsaved test account: Blue" }),
      ).toBeVisible();
      if (!empty) {
        await page.screenshot({
          path: `temp/verification/provider-account-dialog/add-pure-${theme}-${width}.png`,
        });
      }
      await editor.getByRole("button", { name: "Cancel" }).click();
      await expect(editor).toHaveCount(0);
      await expect(add).toBeFocused();
      if (!empty) {
        await body.getByRole("button", { name: /^Actions for / }).click();
        await page.getByRole("menuitem", { name: "Edit account" }).click();
        const edit = page.getByRole("dialog", { name: "Edit account", exact: true });
        expect(await background(edit)).toBe(addBackground);
        await page.screenshot({
          path: `temp/verification/provider-account-dialog/edit-pure-${theme}-${width}.png`,
        });
      }
    });
  }

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`image dropzone states ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/settings/settings.html?dropzoneProbe&theme=${theme}&lang=en`);
    // Empty and busy zones are the one chooser button; a set image is a plain framed preview
    // (Replace and Remove sit beside it), so it is not a second "Choose background" button.
    const zones = page.locator("main > div > :first-child");
    await expect(zones).toHaveCount(3);
    await expect(page.locator("main").getByRole("button")).toHaveCount(2);
    // The busy zone announces its loading label instead of a second "Choose background".
    await expect(
      page.locator("main").getByRole("button", { name: "Choose background", exact: true }),
    ).toHaveCount(1);
    await expect(zones.nth(0)).toHaveAccessibleName("Choose background");
    await expect(zones.nth(1)).not.toHaveAttribute("role", /.+/);
    expect(await zones.nth(1).evaluate((el) => el.tagName)).toBe("DIV");
    const buttons = zones;
    const read = (i: number) =>
      buttons.nth(i).evaluate((el) => {
        const s = getComputedStyle(el),
          r = el.getBoundingClientRect();
        return {
          border: s.borderTopWidth,
          style: s.borderTopStyle,
          color: s.borderTopColor,
          radius: s.borderTopLeftRadius,
          width: r.width,
          height: r.height,
        };
      });
    const empty = await read(0),
      filled = await read(1),
      disabled = await read(2);
    expect(empty).toMatchObject({
      border: "1px",
      style: "dashed",
      radius: "8px",
      width: 176,
      height: 110,
    });
    expect(filled).toMatchObject({
      border: "1px",
      style: "solid",
      radius: "8px",
      width: 176,
      height: 110,
    });
    expect(disabled).toMatchObject({
      border: "1px",
      style: "dashed",
      radius: "8px",
      width: 176,
      height: 110,
      color: "rgba(0, 0, 0, 0)",
    });
    await expect(buttons.nth(2)).toBeDisabled();
    await buttons
      .nth(0)
      .locator("..")
      .evaluate((el) => el.setAttribute("data-over", ""));
    await expect.poll(async () => (await read(0)).color).not.toBe(empty.color);
    expect(await read(0)).toMatchObject({
      border: "1px",
      style: "dashed",
      radius: "8px",
      width: 176,
      height: 110,
    });
    await page
      .locator("main")
      .screenshot({ path: info.outputPath(`dropzone-${theme}-${width}.png`) });
  });
}

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`gradient controls ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`,
    );
    await page.getByRole("tab", { name: "Background", exact: true }).click();
    await layerRow(page, "Color").click();
    const button = page.getByRole("button", { name: "Color 1", exact: true });
    // The chip's color dot (the button also has an aria-hidden icon wrapper).
    const swatch = button.locator('span[data-surface-variant="user-color"]');
    await expect(button).toHaveText(/^#[0-9A-F]{6}$/);
    await expect(swatch).toHaveCSS("border-top-width", "2px");
    await expect(swatch).toHaveCSS("border-top-left-radius", "50%");
    const dial = page.getByRole("slider", { name: "Gradient angle", exact: true });
    await expect(dial).toHaveCSS("width", "18px");
    await expect(dial).toHaveCSS("border-top-left-radius", "9999px");
    await page.keyboard.press("Tab");
    await dial.focus();
    expect(await dial.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    await expect(dial).toHaveCSS("outline-width", "1px");
    await expect(dial).toHaveCSS("outline-offset", "-1px");
    const value = Number(await dial.getAttribute("aria-valuenow"));
    await dial.press("ArrowRight");
    await expect(dial).toHaveAttribute("aria-valuenow", String(value + 1));
    await dial.screenshot({ path: info.outputPath(`gradient-dial-${theme}-${width}.png`) });
    await button.click();
    await expect(page.getByRole("textbox", { name: "Hex color" })).toBeVisible();
    await page.keyboard.press("Escape");
  });
}

for (const [theme, width] of [
  ["light", 800],
  ["dark", 1280],
] as const) {
  test(`settings reveal and provider separators ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&theme=${theme}&lang=en`,
    );
    await page.getByRole("button", { name: "Search settings", exact: true }).click();
    const search = page.getByRole("combobox", { name: "Search settings", exact: true });
    await search.fill("Saturation");
    await expect(page.getByRole("option").first()).toContainText("Saturation");
    await search.press("Enter");
    const row = page.locator('[data-setting-id="saturation"]');
    await expect(row).toHaveAttribute("data-revealed", "true");
    await expect(row).toHaveCSS("animation-name", "none");
    expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
      "rgba(0, 0, 0, 0)",
    );
    await row.screenshot({ path: info.outputPath(`reveal-${theme}-${width}.png`) });
    await page.goto(
      `/tests/browser/settings/settings.html?section=providers&providersFixture=1&theme=${theme}&lang=en`,
    );
    await openProvidersTab(page);
    const selectProvider = async (name: string) => {
      const picker = page.locator(".provider-cli-select").getByRole("button");
      if (await picker.isVisible()) {
        await picker.click();
        await page.getByRole("combobox", { name: "Search providers…" }).fill(name);
        await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
      } else {
        await page.locator(".provider-cli-option").filter({ hasText: name }).click();
      }
    };
    await selectProvider("Claude");
    const hooks = page.locator('[data-setting-id="claude-hooks"]');
    await expect(hooks).toBeVisible();
    await expect(hooks).toHaveCSS("border-top-width", "1px");
    await hooks.screenshot({ path: info.outputPath(`hooks-${theme}-${width}.png`) });
    await selectProvider("Cursor");
    const standalone = page.locator(
      "#setting-provider-accounts > .settings-group-content > .settings-row",
    );
    await expect(standalone).toBeVisible();
    await expect(standalone).toHaveCSS("border-top-width", "0px");
    await standalone.screenshot({ path: info.outputPath(`standalone-${theme}-${width}.png`) });
  });
}
test("settings search reveal normal motion settles", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/browser/settings/settings.html?section=appearance&theme=light&lang=en");
  await page.getByRole("button", { name: "Search settings", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Search settings", exact: true });
  await search.fill("Saturation");
  await expect(page.getByRole("option").first()).toContainText("Saturation");
  await search.press("Enter");
  const row = page.locator('[data-setting-id="saturation"]');
  await expect(row).toHaveAttribute("data-revealed", "true");
  expect(await row.evaluate((el) => getComputedStyle(el).animationName)).not.toBe("none");
  await expect
    .poll(() => row.evaluate((el) => getComputedStyle(el).backgroundColor), { timeout: 5000 })
    .toMatch(/^(rgba\(0, 0, 0, 0\)|oklab\(0 0 0 \/ 0\))$/);
});
for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`generated suggestion and group reveal ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(
      `/tests/browser/settings/settings.html?section=appearance&generatorSuggestions&theme=${theme}&lang=en`,
    );
    await page.getByRole("button", { name: "Generate with AI", exact: true }).click();
    const suggestion = page
      .getByRole("list", { name: "Suggested themes" })
      .getByRole("button", { name: "Preview theme Fixture meadow", exact: true });
    await expect(suggestion).toBeVisible();
    await expect(suggestion.locator(".look-art-swatches > span")).toHaveCount(4);
    await suggestion.screenshot({ path: info.outputPath(`suggestion-${theme}-${width}.png`) });
    await page
      .getByRole("dialog", { name: "Generate with AI", exact: true })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await page.getByRole("button", { name: "Search settings", exact: true }).click();
    const search = page.getByRole("combobox", { name: "Search settings", exact: true });
    await search.fill("Interface font");
    await expect(page.getByRole("option").first()).toContainText("Interface font");
    await search.press("Enter");
    // "Interface font" is now the Font row inside the Interface font group (with Text size and
    // Text color), so the search lands on that row.
    const fontRow = page.locator('[data-setting-id="interface-font"]');
    await expect(fontRow).toHaveAttribute("data-revealed", "true");
    await expect(fontRow).toBeVisible();
    await expect(fontRow.getByRole("button", { name: /^Interface font:/ })).toBeVisible();
    // A whole group still reveals as a group: the Code font group.
    await page.getByRole("button", { name: "Search settings", exact: true }).click();
    await search.fill("Monospace font");
    await expect(page.getByRole("option").first()).toContainText("Monospace font");
    await search.press("Enter");
    const group = page.locator('[data-setting-id="monospace-font"]');
    await expect(group).toHaveAttribute("data-revealed", "true");
    // The reveal switches Appearance to the tab that holds the group; wait for it to be shown.
    await expect(group).toBeVisible();
    const content = group.locator('[data-surface-reveal="group"]');
    expect(await content.evaluate((el) => getComputedStyle(el).animationName)).not.toBe("none");
    await content.screenshot({ path: info.outputPath(`group-reveal-${theme}-${width}.png`) });
    await expect
      .poll(() => content.evaluate((el) => getComputedStyle(el).backgroundColor), {
        timeout: 5000,
      })
      .toMatch(/^(rgba\(0, 0, 0, 0\)|oklab\(0 0 0 \/ 0\))$/);
  });
}
test("service tabs keep account and failure details", async ({ page }) => {
  const settings = "/tests/browser/settings/settings.html?section=integrations&lang=en";
  await page.addInitScript(() =>
    localStorage.setItem("bycoda.experimental.messaging-email.v1", "true"),
  );
  await page.goto(settings);
  const jira = page.locator('[data-service="jira"]');
  await expect(jira).toHaveAttribute("aria-description", "Not connected");
  const email = page.locator('[data-service="email"]');
  await expect(email).toHaveAttribute("aria-description", "Check failed");
  await email.click();
  await expect(
    page
      .getByRole("tabpanel", { name: "Email" })
      .getByRole("button", { name: "Retry", exact: true }),
  ).toBeVisible();
  await page.goto(`${settings}&collectionMessaging=1`);
  await expect(email).toHaveAttribute("aria-description", /Connected.*Work email/);
});

for (const theme of ["dark", "light"])
  for (const width of [1280, 800]) {
    test(`service tabs and bounded Jira mappings ${theme} ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(() =>
        localStorage.setItem("bycoda.experimental.messaging-email.v1", "true"),
      );
      await page.goto(
        `/tests/browser/settings/settings.html?section=integrations&lang=en&collectionJira=1&manyProjects&collectionMessaging=1&theme=${theme}`,
      );
      const tabs = page.getByRole("tablist", { name: "Services", exact: true });
      const github = tabs.getByRole("tab", { name: "GitHub" });
      const jira = tabs.getByRole("tab", { name: "Jira" });
      const capture = async (name: string) => {
        await page.mouse.move(0, 0);
        const panel = page.getByRole("tabpanel").filter({ visible: true }).last();
        expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
          1,
        );
        await page.screenshot({
          path: info.outputPath(`${name}-${theme}-${width}.png`),
          animations: "disabled",
        });
      };
      await expect(github).toHaveAttribute("aria-selected", "true");
      await expect(jira).toHaveAttribute("aria-description", /Connected/);
      await capture("github");
      await github.focus();
      await github.press("ArrowRight");
      await expect(jira).toHaveAttribute("aria-selected", "true");
      await jira.blur();
      const panel = page.getByRole("tabpanel", { name: "Jira" });
      await expect(panel.getByText("Engineering team 18", { exact: true })).toBeAttached();
      await expect(panel.getByText("Delivery 10", { exact: true })).toBeAttached();
      await expect(panel.getByText("Default bycoda project", { exact: true })).toHaveCount(1);
      await capture("jira");
      const edit = panel.getByRole("button", { name: "Edit", exact: true });
      const disconnect = panel.getByRole("button", { name: "Disconnect", exact: true });
      expect(
        Math.abs((await edit.boundingBox())!.y - (await disconnect.boundingBox())!.y),
      ).toBeLessThanOrEqual(1);
      await panel.getByText("Project overrides", { exact: true }).click();
      const mappings = panel.locator(".jira-project-overrides");
      expect(await mappings.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await capture("overrides");
      await tabs.getByRole("tab", { name: "Email" }).click();
      await expect(
        page.getByRole("tabpanel", { name: "Email" }).getByText("Work email", { exact: true }),
      ).toBeVisible();
      await capture("email");
      await jira.click();
      await expect(mappings).toBeVisible();
    });
  }

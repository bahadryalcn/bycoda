import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { BYWIRE_LABEL } from "../../../src/shared/model/bycoda-tool-guidance";
import { settleLayout, THEMES, themeByWidth, WINDOW_WIDTHS } from "../support/uiLayoutAssertions";

const catalogList = (page: Page, name: RegExp) =>
  page.getByRole("tabpanel", { name }).or(page.getByRole("region", { name }));
const out = "temp/verification/overnight-wave3/mcp";

// Neither theme nor width changes what this asserts: one run at the default width.
for (const { theme, width } of themeByWidth([1280]))
  test(`MCP project override ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
    await page.getByRole("radio", { name: "Project", exact: true }).click();
    const list = catalogList(page, /^MCP servers/);
    await expect(list.getByText(/Overrides global connection/)).toHaveCount(1);
    await list.getByRole("button", { name: "Open hostinger" }).click();
    const detail = page.getByRole("dialog", { name: "hostinger" });
    await expect(
      detail
        .getByRole("list")
        .filter({ hasText: "Overrides global connection" })
        .getByRole("listitem"),
    ).toHaveText(["Project", "Overrides global connection"]);
    await expect(detail.getByRole("switch", { name: "Enable hostinger in Project" })).toBeChecked();
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`MCP process sharing and source update ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
    const list = catalogList(page, /^MCP servers/);
    const warningSummary = page.getByRole("img", { name: "Warnings: 2" });
    const rowWarning = list.getByRole("img", {
      name: "Source settings changed. Open to update.",
    });
    await expect(warningSummary).toBeVisible();
    await expect(rowWarning).toBeVisible();
    await page.screenshot({ path: `${out}/warnings-${theme}-${width}.png`, fullPage: true });
    const enabled = list.getByRole("switch", { name: "Enable cloudflare in Global" });
    await expect(enabled).toBeChecked();
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await list.getByRole("button", { name: "Open cloudflare" }).click();
    const detail = page.getByRole("dialog", { name: "cloudflare" });
    const detailEnabled = detail.getByRole("switch", { name: "Enable cloudflare in Global" });
    await expect(detailEnabled).not.toBeChecked();
    await detailEnabled.click();
    await expect(detailEnabled).toBeChecked();
    await expect(detail.getByText("Each session starts its own process.")).toBeVisible();
    await expect(detail.getByText("Source changed", { exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "Server process: Automatic" }).click();
    await page.getByRole("option", { name: "One for all projects" }).click();
    await expect(detail.getByText("All sessions share one process.")).toBeVisible();
    await expect(
      detail.getByRole("button", { name: "Server process: One for all projects" }),
    ).toBeVisible();
    // The owner names the tools that only read; the server says nothing about two of its three.
    const readTools = detail.getByRole("button", { name: /^Read-only tools/ });
    await expect(readTools).toBeDisabled();
    await detail.getByRole("button", { name: "Test connection" }).click();
    await readTools.click();
    await expect(page.getByRole("option")).toHaveText(["ask_question", "purge_cache"]);
    await page.getByRole("option", { name: "ask_question" }).click();
    await page.keyboard.press("Escape");
    await expect(readTools).toContainText("ask_question");
    await readTools.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/read-tools-${theme}-${width}.png` });
    await detail.getByRole("button", { name: "Update from source" }).click();
    await expect(detail.getByText("Source changed", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(rowWarning).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Warnings: 1" })).toBeVisible();
  });

test("MCP Hub setup supports manual OAuth client and opens the new connection details", async ({
  page,
}) => {
  mkdirSync(out, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/settings/mcp-servers.html?theme=dark");
  await page.getByRole("button", { name: "Add server", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Add MCP server" });
  await expect(add.getByRole("button", { name: /^Provider:/ })).toHaveCount(0);
  await add.getByRole("textbox", { name: "Name", exact: true }).fill("example");
  await add.getByRole("textbox", { name: "Server URL" }).fill("https://example.test/mcp");
  await add.getByRole("radio", { name: "Manual", exact: true }).click();
  await add.getByRole("textbox", { name: "Client ID", exact: true }).fill("example-client-id");
  await page.screenshot({ path: `${out}/add-manual-oauth-dark-1280.png` });
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  const detail = page.getByRole("dialog", { name: "example" });
  await expect(detail.getByRole("button", { name: "Test connection" })).toBeVisible();
  await expect(detail.getByText("Manual OAuth client (example-client-id)")).toBeVisible();
});

test("Found in your agents adds a Claude Desktop command without a URL prompt", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await page.getByRole("tab", { name: /^Found in your agents/ }).click();
  const found = catalogList(page, /^Found in your agents/);
  const row = found.getByRole("button", { name: "Open search-console" }).locator("..");
  await expect(row.getByRole("listitem")).toHaveText(["STDIO", "Claude Desktop"]);
  await row.getByRole("button", { name: "Add", exact: true }).click();
  const primary = catalogList(page, /^MCP servers/);
  await expect(primary.getByRole("button", { name: "Open search-console" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Found in your agents imports a server with one click and starts sign-in", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await expect(page.getByRole("region", { name: "Found in your agents" })).toBeVisible();
  const found = catalogList(page, /^Found in your agents/);
  const notionBtn = found.getByRole("button", { name: "Open notion" });
  await expect(notionBtn).toBeVisible();
  const notionRow = notionBtn.locator("..");
  await notionRow.getByRole("button", { name: "Add", exact: true }).click();
  // Moves into the primary MCP servers list and automatically starts sign-in for HTTP servers.
  const primary = catalogList(page, /^MCP servers/);
  const importedBtn = primary.getByRole("button", { name: "Open notion" });
  await expect(importedBtn).toBeVisible();
  const importedRow = importedBtn.locator("..");
  const cancelBtn = importedRow.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancelBtn).toBeVisible();
  await cancelBtn.click();
  await expect(importedRow.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
});

// Neither theme nor width changes what this asserts: one run at the default width.
for (const { theme, width } of themeByWidth([1280]))
  test(`MCP server picker ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?picker&theme=${theme}`);
    await expect(page.getByText(`${BYWIRE_LABEL}, Global`).first()).toBeVisible();
    await page.getByRole("option", { name: /stripe/ }).click();
    await expect(page.locator("body")).toHaveAttribute("data-picked-mcp", "stripe");
  });

// Neither theme nor width changes what this asserts: one run at the default width.
for (const { theme, width } of themeByWidth([1280]))
  test(`MCP account identity ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?theme=${theme}`);
    await page.getByRole("button", { name: "Open linear" }).click();
    const detail = page.getByRole("dialog", { name: "linear" });
    const profile = detail.getByText("workspace-owner@example.test", { exact: true });
    await expect(profile).toBeVisible();
    await expect(detail.getByText("Edit provider JSON")).toHaveCount(0);
    await detail.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(profile).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(detail.getByText("Not signed in", { exact: true })).toHaveCount(0);
  });

for (const width of [1280, 800, 480])
  test(`MCP Session startup row stays one row at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/browser/settings/mcp-servers.html");
    const group = page.getByRole("region", { name: "Session startup" });
    await expect(group.getByText("Applies to new sessions on this computer.")).toBeVisible();
    await expect(group.getByText("bycoda starts servers when requested.")).toHaveCount(0);
    await expect(group.getByText("Open a server to start just that one")).toHaveCount(0);
    const mode = group.getByRole("button", { name: "Start MCP servers: When needed" });
    await expect(mode).toBeEnabled();
    await mode.focus();
    await expect(mode).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: "With every session" })).toBeVisible();
  });

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 800])
    test(`MCP memory stop ${theme} ${width}`, async ({ page }) => {
      const memoryOut = "temp/verification/mcp-memory";
      mkdirSync(memoryOut, { recursive: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?memoryStop&theme=${theme}`);
      const list = catalogList(page, /^MCP servers/);
      await list.getByRole("button", { name: "Open firebase" }).click();
      const detail = page.getByRole("dialog", { name: "firebase" });
      await expect(
        detail.getByText(
          /^Stopped for using 2\.5 GB \(limit 2 GB\) at .+; it restarts on its next use\.$/,
        ),
      ).toBeVisible();
      await page.screenshot({ path: `${memoryOut}/detail-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      await list.getByRole("button", { name: "Open stripe" }).click();
      await expect(
        page.getByRole("dialog", { name: "stripe" }).getByText(/^Stopped for using/),
      ).toHaveCount(0);
    });

test("MCP without a profile shows the sign-out action", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html?noProfile");
  await page.getByRole("button", { name: "Open linear" }).click();
  const detail = page.getByRole("dialog", { name: "linear" });
  await expect(detail.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect(detail.getByText("Signed in", { exact: true })).toHaveCount(0);
  await expect(detail.getByText("Account information unavailable", { exact: true })).toBeVisible();
});

test("MCP connection failure shows an account recovery step", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await page.getByRole("button", { name: "Open linear" }).click();
  const detail = page.getByRole("dialog", { name: "linear" });
  await detail.getByRole("button", { name: "Test connection" }).click();
  await expect(
    detail.getByText("Check whether the connected account has access to this server."),
  ).toBeVisible();
  await expect(detail.getByRole("button", { name: "Test connection" })).toBeEnabled();
});

test("MCP expiration keeps a warning badge beside the reconnect action", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await page.getByRole("button", { name: "Open stripe" }).click();
  const detail = page.getByRole("dialog", { name: "stripe" });
  const badge = detail
    .locator('[data-variant="label"][data-tone]')
    .filter({ hasText: /^Expired$/ });
  await expect(badge).toHaveAttribute("data-tone", "warning");
  await expect(detail.getByRole("button", { name: "Reconnect", exact: true })).toBeVisible();
});

test("MCP large catalog resizes without losing search and routes rejected tokens to credentials", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 960 });
  await page.goto("/tests/browser/settings/mcp-servers.html?adopted&largeCatalog&theme=dark");
  const primary = page.getByRole("region", { name: "MCP servers" });
  const found = page.getByRole("region", { name: "Found in your agents" });
  await expect(primary.getByRole("heading")).toHaveText(/MCP servers\s*19/);
  await expect(found.getByRole("heading")).toHaveText(/Found in your agents\s*41/);
  await settleLayout(page);
  expect((await primary.boundingBox())!.height).toBeGreaterThan(400);
  await page.screenshot({ path: `${out}/large-catalog.png` });
  const input = page.getByRole("searchbox", { name: "Search MCP servers" });
  await input.fill("atlassian");
  await page.setViewportSize({ width: 760, height: 900 });
  await expect(page.getByRole("tab", { name: /MCP servers/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(input).toHaveValue("atlassian");
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Environment variable" })).toHaveValue(
    "JIRA_API_TOKEN",
  );
  await expect(page.getByRole("button", { name: "Save credentials" })).toBeVisible();
});

test("MCP sign-in failure keeps a danger badge beside the retry action", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html?oauthError");
  await page.getByRole("button", { name: "Open stripe" }).click();
  const detail = page.getByRole("dialog", { name: "stripe" });
  const badge = detail
    .locator('[data-variant="label"][data-tone]')
    .filter({ hasText: /^Sign-in failed$/ });
  await expect(badge).toHaveAttribute("data-tone", "danger");
  await expect(detail.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

// Neither theme nor width changes what this asserts: one run at the default width.
for (const { theme, width } of THEMES.flatMap((theme) =>
  WINDOW_WIDTHS.map((width) => ({ theme, width })),
))
  test(`MCP servers ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
    const list = catalogList(page, /^MCP servers/);
    const found = catalogList(page, /^Found in your agents/);
    const serversTab = page.getByRole("tab", { name: /^MCP servers/ });
    const foundTab = page.getByRole("tab", { name: /^Found in your agents/ });
    // Built-in tool history is collapsed by default and opens on demand.
    const historySummary = page.locator("summary").filter({ hasText: "Built-in tool history" });
    await expect(historySummary).toBeVisible();
    await expect(page.getByText("Integration cleanup")).toBeHidden();
    // Active Bycoda servers show in the primary list; untouched agent configs appear under Found in your agents.
    await expect(list.getByRole("button", { name: "Open firebase" })).toHaveCount(1);
    await expect(list.getByRole("button", { name: "Open stripe" })).toBeVisible();
    await expect(list.getByText(/Global, When needed/)).toHaveCount(0);
    const split = width >= 932;
    if (split) {
      await expect(foundTab).toHaveCount(0);
      await expect(found.getByRole("heading")).toHaveText(/Found in your agents\s*\d/);
      const left = await list.boundingBox();
      const right = await found.boundingBox();
      expect(right!.x).toBeGreaterThan(left!.x + left!.width - 1);
      expect(right!.y).toBeCloseTo(left!.y, 0);
    } else {
      await expect(foundTab).toBeVisible();
      await expect(foundTab).toHaveText(/Found in your agents\s*\d/);
    }
    await expect(list.getByRole("switch", { name: "Enable cloudflare in Global" })).toBeVisible();
    await settleLayout(page);
    await page.screenshot({ path: `${out}/servers-${theme}-${width}.png`, animations: "disabled" });
    if (!split) {
      await serversTab.focus();
      await page.keyboard.press("ArrowRight");
      await expect(foundTab).toHaveAttribute("aria-selected", "true");
    }
    await expect(found.getByRole("button", { name: "Open blender" })).toHaveCount(1);
    await expect(found.getByRole("button", { name: "Open notion" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `${out}/discovered-${theme}-${width}.png`,
      animations: "disabled",
    });

    if (!split) await serversTab.click();
    await historySummary.click();
    await expect(page.getByText("Integration cleanup")).toBeVisible();
    await expect(page.getByText(/^Attached, Last verified/)).toBeVisible();
    await expect(page.getByText(/^Detached, Last verified/)).toBeVisible();
    await expect(page.getByText("Unverified")).toBeVisible();
    await historySummary.click();

    await list.getByRole("button", { name: "Open firebase" }).click();
    const sheet = page.getByRole("dialog", { name: "firebase" });
    await expect(sheet).toBeVisible();
    await settleLayout(page);
    await page.screenshot({ path: `${out}/detail-${theme}-${width}.png`, animations: "disabled" });
    await sheet.getByRole("button", { name: "Test connection" }).click();
    await expect(sheet.getByText(/STDIO, Ready/)).toBeVisible();
    await sheet.getByText("Tools", { exact: true }).click();
    await expect(sheet.getByText("list_projects", { exact: true })).toBeVisible();
    await sheet.getByRole("searchbox", { name: "Search" }).fill("read_");
    await expect(sheet.getByText("list_projects", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("read_project", { exact: true })).toBeVisible();
    await expect(
      sheet.getByRole("switch", { name: /Start firebase with every session/ }),
    ).toBeChecked();
    await expect(sheet.getByText("Edit provider JSON")).toHaveCount(0);

    // Closing and reopening preserves the Ready connection check state.
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await list.getByRole("button", { name: "Open firebase" }).click();
    await expect(
      page.getByRole("dialog", { name: "firebase" }).getByText(/STDIO, Ready/),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Add server", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add MCP server" });
    await expect(add.getByRole("textbox", { name: "Server URL" })).toBeVisible();
    await expect(add.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
    await page.screenshot({ path: `${out}/add-${theme}-${width}.png`, animations: "disabled" });

    await page.goto(`/tests/browser/settings/external-mcp.html?theme=${theme}&visual-rows`);
    const external = page.getByRole("region", { name: "External MCP access" });
    await expect(
      external.getByRole("heading", { name: /External MCP access\s*This computer/ }),
    ).toBeVisible();
    await expect(external.getByRole("button", { name: "Copy address", exact: true })).toBeEnabled();
    await expect(external.getByRole("button", { name: "Create token", exact: true })).toBeEnabled();
    await page.screenshot({
      path: `${out}/external-${theme}-${width}.png`,
      animations: "disabled",
    });
  });

// A failed server is re-tested from its row; status, sign-in and switches read at a glance.
for (const theme of THEMES)
  for (const width of [1280, 800])
    test(`MCP one-click recheck ${theme} ${width}`, async ({ page }) => {
      const dir = "temp/verification/wave4/mcp-skills";
      mkdirSync(dir, { recursive: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?theme=${theme}`);
      await page.getByRole("button", { name: "Open linear" }).click();
      const detail = page.getByRole("dialog", { name: "linear" });
      await detail.getByRole("button", { name: "Test connection" }).click();
      await expect(
        detail.getByText("Check whether the connected account has access to this server."),
      ).toBeVisible();
      await page.screenshot({ path: `${dir}/mcp-detail-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      const list = catalogList(page, /^MCP servers/);
      const row = list.locator("[data-collection-row]").filter({
        has: page.getByRole("button", { name: "Open linear" }),
      });
      await expect(row.getByText("Connection failed", { exact: true })).toBeVisible();
      const recheck = row.getByRole("button", { name: "Check again", exact: true });
      await expect(recheck).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: `${dir}/mcp-list-${theme}-${width}.png` });
      await recheck.click();
      await expect(recheck).toBeEnabled();
    });

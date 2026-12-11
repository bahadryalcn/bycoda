import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

const out = "temp/verification/mcp-ux-polish";

// Neither theme nor width changes what this asserts: one run at the default width.
for (const { theme, width } of themeByWidth([1280]))
  test(`MCP project override ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
    await page.getByRole("radio", { name: "Project", exact: true }).click();
    const list = page.getByRole("region", { name: "MCP servers" });
    await expect(list.getByText(/Overrides global connection/)).toHaveCount(1);
    await list.getByRole("button", { name: "Open hostinger" }).click();
    const detail = page.getByRole("dialog", { name: "hostinger" });
    await expect(detail.getByText("Project · Overrides global connection")).toBeVisible();
    await expect(detail.getByRole("switch", { name: "Enable hostinger in Project" })).toBeChecked();
  });

for (const { theme, width } of themeByWidth([1280, 800]))
  test(`MCP process sharing and source update ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
    const list = page.getByRole("region", { name: "MCP servers" });
    const warningSummary = page.getByRole("img", { name: "2 warnings" });
    const rowWarning = list.getByRole("img", {
      name: "Source settings changed. Open to update.",
    });
    await expect(warningSummary).toBeVisible();
    await expect(rowWarning).toBeVisible();
    await page.screenshot({ path: `${out}/warnings-${theme}-${width}.png`, fullPage: true });
    await list.getByRole("button", { name: "Open cloudflare" }).click();
    const detail = page.getByRole("dialog", { name: "cloudflare" });
    await expect(detail.getByText("Each session starts its own process.")).toBeVisible();
    await expect(detail.getByText("Source changed", { exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "Server process: Automatic" }).click();
    await page.getByRole("option", { name: "One for all projects" }).click();
    await expect(detail.getByText("All sessions share one process.")).toBeVisible();
    await expect(
      detail.getByRole("button", { name: "Server process: One for all projects" }),
    ).toBeVisible();
    await detail.getByRole("button", { name: "Update from source" }).click();
    await expect(detail.getByText("Source changed", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(rowWarning).toHaveCount(0);
    await expect(page.getByRole("img", { name: "1 warnings" })).toBeVisible();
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

test("Found in your agents imports a server with one click and starts sign-in", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/settings/mcp-servers.html");
  // Configured servers lead; agent discoveries start folded once servers exist.
  const foundToggle = page.getByRole("button", { name: /^Found in your agents/ });
  await expect(foundToggle).toHaveAttribute("aria-expanded", "false");
  await foundToggle.click();
  const found = page.getByRole("region", { name: "Found in your agents" });
  const notionBtn = found.getByRole("button", { name: "Open notion" });
  await expect(notionBtn).toBeVisible();
  const notionRow = notionBtn.locator("..");
  await notionRow.getByRole("button", { name: "Add", exact: true }).click();
  // Moves into the primary MCP servers list and automatically starts sign-in for HTTP servers.
  const primary = page.getByRole("region", { name: "MCP servers" });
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
  test(`MCP Hub picker ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?picker&theme=${theme}`);
    await expect(page.getByText("bycoda Hub · Global").first()).toBeVisible();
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
    await expect(group.getByText("Applies to new sessions on This computer.")).toBeVisible();
    await expect(group.getByText("The Host starts servers when requested.")).toBeVisible();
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
      const list = page.getByRole("region", { name: "MCP servers" });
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

test("MCP expiration keeps a warning badge beside the sign-in action", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await page.getByRole("button", { name: "Open stripe" }).click();
  const detail = page.getByRole("dialog", { name: "stripe" });
  const badge = detail
    .locator('[data-variant="label"][data-tone]')
    .filter({ hasText: /^Expired$/ });
  await expect(badge).toHaveAttribute("data-tone", "warning");
  await expect(detail.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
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
for (const { theme, width } of themeByWidth([1280]))
  test(`MCP servers ${theme} ${width}`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/mcp-servers.html?theme=${theme}`);
    const list = page.getByRole("region", { name: "MCP servers" });
    const found = page.getByRole("region", { name: "Found in your agents" });
    // Built-in tool history is collapsed by default and opens on demand.
    const historySummary = page.locator("summary").filter({ hasText: "Built-in tool history" });
    await expect(historySummary).toBeVisible();
    await expect(page.getByText("Integration cleanup")).toBeHidden();
    // Active Bycoda servers show in the primary list; untouched agent configs appear under Found in your agents.
    await expect(list.getByRole("button", { name: "Open firebase" })).toHaveCount(1);
    await expect(list.getByRole("button", { name: "Open stripe" })).toBeVisible();
    await expect(found).toHaveCount(0);
    await page.getByRole("button", { name: /^Found in your agents/ }).click();
    await expect(found.getByRole("button", { name: "Open blender" })).toHaveCount(1);
    await expect(found.getByRole("button", { name: "Open notion" })).toBeVisible();
    await page.screenshot({ path: `${out}/list-${theme}-${width}.png`, fullPage: true });

    await historySummary.click();
    await expect(page.getByText("Integration cleanup")).toBeVisible();
    await expect(page.getByText(/^Attached · Last verified/)).toBeVisible();
    await expect(page.getByText(/^Detached · Last verified/)).toBeVisible();
    await expect(page.getByText("Unverified")).toBeVisible();

    await list.getByRole("button", { name: "Open firebase" }).click();
    const sheet = page.getByRole("dialog", { name: "firebase" });
    await sheet.getByRole("button", { name: "Test connection" }).click();
    await expect(sheet.getByText(/STDIO · Ready/)).toBeVisible();
    await sheet.getByText("Tools", { exact: true }).click();
    await expect(sheet.getByText("list_projects", { exact: true })).toBeVisible();
    await sheet.getByRole("searchbox", { name: "Search" }).fill("read_");
    await expect(sheet.getByText("list_projects", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("read_project", { exact: true })).toBeVisible();
    await expect(
      sheet.getByRole("switch", { name: /Start firebase with every session/ }),
    ).toBeChecked();
    await expect(sheet.getByText("Edit provider JSON")).toHaveCount(0);
    await page.screenshot({ path: `${out}/detail-${theme}-${width}.png` });

    // Closing and reopening preserves the Ready connection check state.
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await list.getByRole("button", { name: "Open firebase" }).click();
    await expect(
      page.getByRole("dialog", { name: "firebase" }).getByText(/STDIO · Ready/),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  });

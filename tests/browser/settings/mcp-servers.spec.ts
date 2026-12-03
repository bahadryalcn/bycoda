import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";

const out = "temp/verification/mcp-hub-guidance";
const profileOut = out;
const adoptionOut = "temp/verification/mcp-hub-registry";
const architectureOut = "temp/verification/mcp-hub-architecture";

for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`MCP project override ${theme} ${width}`, async ({ page }) => {
      mkdirSync(adoptionOut, { recursive: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
      await page.getByRole("radio", { name: "Project", exact: true }).click();
      const list = page.getByRole("region", { name: "MCP servers" });
      await expect(list.getByText(/Overrides global connection/)).toHaveCount(1);
      await expect(
        page.getByText(/Native MCP loading may still be enabled for Grok, Cursor/),
      ).toBeVisible();
      await page.screenshot({ path: `${adoptionOut}/list-${theme}-${width}.png`, fullPage: true });
      await list.getByRole("button", { name: "Open hostinger" }).click();
      const detail = page.getByRole("dialog", { name: "hostinger" });
      await expect(detail.getByText("Project · Overrides global connection")).toBeVisible();
      await expect(
        detail.getByRole("switch", { name: "Enable hostinger in Project" }),
      ).toBeChecked();
      await page.screenshot({ path: `${adoptionOut}/detail-${theme}-${width}.png` });
    });

for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`MCP process sharing and source update ${theme} ${width}`, async ({ page }) => {
      mkdirSync(architectureOut, { recursive: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?adopted&theme=${theme}`);
      const list = page.getByRole("region", { name: "MCP servers" });
      const drift = page.getByText(/Open a server to update or remove it\./);
      await expect(drift).toBeVisible();
      // A server only a provider can sign in to is labelled as that provider's connection.
      await expect(list.getByText(/Provider connection/).first()).toBeVisible();
      await page.screenshot({
        path: `${architectureOut}/list-${theme}-${width}.png`,
        fullPage: true,
      });
      await list.getByRole("button", { name: "Open cloudflare" }).click();
      const detail = page.getByRole("dialog", { name: "cloudflare" });
      await expect(detail.getByText("Each session starts its own process.")).toBeVisible();
      await expect(detail.getByText("Source changed", { exact: true })).toBeVisible();
      await page.screenshot({ path: `${architectureOut}/sharing-${theme}-${width}.png` });
      await detail.getByRole("button", { name: "Server process: Automatic" }).click();
      await page.getByRole("option", { name: "One for all projects" }).click();
      await expect(detail.getByText("All sessions share one process.")).toBeVisible();
      await expect(
        detail.getByRole("button", { name: "Server process: One for all projects" }),
      ).toBeVisible();
      await detail.getByRole("button", { name: "Update from source" }).click();
      await expect(detail.getByText("Source changed", { exact: true })).toHaveCount(0);
      await page.screenshot({ path: `${architectureOut}/shared-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      await expect(drift).toHaveCount(0);
      await list.getByRole("button", { name: "Open notion" }).click();
      const notion = page.getByRole("dialog", { name: "notion" });
      await expect(notion.getByText("Provider connection", { exact: true })).toBeVisible();
      await expect(notion.getByRole("switch", { name: /with every session/ })).toHaveCount(0);
      await page.screenshot({ path: `${architectureOut}/provider-${theme}-${width}.png` });
    });

test("MCP Hub setup opens the new connection details", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await page.getByRole("button", { name: "Add server", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Add MCP server" });
  await add.getByRole("textbox", { name: "Name", exact: true }).fill("example");
  await add.getByRole("textbox", { name: "Server URL" }).fill("https://example.test/mcp");
  await add.getByRole("button", { name: "Add server", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "example" }).getByRole("button", {
      name: "Test connection",
    }),
  ).toBeVisible();
});

test("MCP Source offers logo choices and filters the server list", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/settings/mcp-servers.html");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Filter MCP servers" });
  const source = filters.getByRole("button", { name: "Filter MCP servers by source: All" });
  await source.click();
  const listbox = page.getByRole("listbox", { name: "Filter MCP servers by source" });
  for (const option of await listbox.getByRole("option").all())
    await expect(option.locator(':scope > span[aria-hidden="true"] > *').first()).toBeVisible();
  await listbox.getByRole("option", { name: "Plugins and accounts" }).click();
  await expect(
    filters.getByRole("button", { name: "Filter MCP servers by source: Plugins and accounts" }),
  ).toBeVisible();
  const servers = page.getByRole("region", { name: "MCP servers" });
  await expect(servers.getByRole("button", { name: "Open notion" })).toBeVisible();
  await expect(servers.getByRole("button", { name: "Open blender" })).toHaveCount(0);
  await expect(filters.getByRole("button", { name: "Off", exact: true })).toBeVisible();
});

for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`MCP Hub picker ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?picker&theme=${theme}`);
      await expect(page.getByText("bycoda Hub · Global").first()).toBeVisible();
      await page.screenshot({ path: `${out}/picker-${theme}-${width}.png` });
      await page.getByRole("option", { name: /stripe/ }).click();
      await expect(page.locator("body")).toHaveAttribute("data-picked-mcp", "stripe");
    });

for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`MCP account identity ${theme} ${width}`, async ({ page }) => {
      mkdirSync(profileOut, { recursive: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?theme=${theme}`);
      await page.getByRole("button", { name: "Open linear" }).click();
      const detail = page.getByRole("dialog", { name: "linear" });
      const profile = detail.getByText("workspace-owner@example.test", { exact: true });
      await expect(profile).toBeVisible();
      await expect(
        detail.getByRole("button", { name: "Sign in again", exact: true }),
      ).toBeVisible();
      await expect(
        detail.getByText("Account information unavailable", { exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${profileOut}/account-${theme}-${width}.png` });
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
    // The old help paragraphs must not sit in the heading row.
    await expect(group.getByText("Open a server to start just that one")).toHaveCount(0);
    const mode = group.getByRole("button", { name: "Start MCP servers: When needed" });
    // The control is disabled until the Host's policy has loaded, and cannot take focus before.
    await expect(mode).toBeEnabled();
    await mode.focus();
    await expect(mode).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: "With every session" })).toBeVisible();
  });

test("MCP without a profile shows the sign-out action", async ({ page }) => {
  await page.goto("/tests/browser/settings/mcp-servers.html?noProfile");
  await page.getByRole("button", { name: "Open linear" }).click();
  const detail = page.getByRole("dialog", { name: "linear" });
  await expect(detail.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect(detail.getByText("Signed in", { exact: true })).toHaveCount(0);
  await expect(detail.getByText("Account information unavailable", { exact: true })).toHaveCount(2);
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

for (const theme of ["light", "dark"])
  for (const width of [1280, 800])
    test(`MCP servers ${theme} ${width}`, async ({ page }) => {
      mkdirSync(out, { recursive: true });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/tests/browser/settings/mcp-servers.html?theme=${theme}`);
      const list = page.getByRole("region", { name: "MCP servers" });
      const builtIn = page.getByRole("region", { name: "Built-in bycoda tools" });
      await expect(builtIn.getByText("Integration cleanup")).toBeVisible();
      await expect(builtIn.getByText(/^Attached · Last verified/)).toBeVisible();
      await expect(builtIn.getByText(/^Detached · Last verified/)).toBeVisible();
      await expect(builtIn.getByText("Unverified")).toBeVisible();
      // One row per server name: blender and firebase come from two providers but list once.
      await expect(list.getByRole("button", { name: "Open blender" })).toHaveCount(1);
      await expect(list.getByRole("button", { name: "Open firebase" })).toHaveCount(1);
      // Plugin-only servers from the Host inventory are listed too.
      await expect(list.getByRole("button", { name: "Open stripe" })).toBeVisible();
      await expect(list.getByRole("button", { name: "Open notion" })).toBeVisible();
      await page.screenshot({ path: `${out}/list-${theme}-${width}.png`, fullPage: true });

      await list.getByRole("button", { name: "Open firebase" }).click();
      const sheet = page.getByRole("dialog", { name: "firebase" });
      await sheet.getByRole("button", { name: "Test connection" }).click();
      await expect(sheet.getByText(/STDIO · Ready/)).toBeVisible();
      await sheet.getByText("Tools", { exact: true }).click();
      await expect(sheet.getByText("list_projects", { exact: true })).toBeVisible();
      await sheet.getByRole("searchbox", { name: "Search" }).fill("read_");
      await expect(sheet.getByText("list_projects", { exact: true })).toHaveCount(0);
      await expect(sheet.getByText("read_project", { exact: true })).toBeVisible();
      await page.screenshot({ path: `${out}/connection-${theme}-${width}.png` });
      await expect(
        sheet.getByRole("switch", { name: /Start firebase with every session/ }),
      ).toBeChecked();
      const editors = sheet.getByRole("textbox");
      // Provider JSON loads only when its disclosure opens; one editor per provider entry.
      await expect(editors).toHaveCount(0);
      const disclosures = sheet.getByText("Edit provider JSON", { exact: true });
      await expect(disclosures).toHaveCount(2);
      for (const disclosure of await disclosures.all()) await disclosure.click();
      await expect(editors).toHaveCount(2);
      await editors
        .first()
        .fill('{\n  "command": "npx",\n  "args": ["-y", "firebase-tools", "mcp"]\n}');
      await sheet.getByRole("button", { name: "Save" }).first().click();
      await expect(sheet.getByRole("button", { name: "Save" }).first()).toBeDisabled();
      await page.screenshot({ path: `${out}/detail-${theme}-${width}.png` });

      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      const notion = list.getByRole("button", { name: "Open notion" });
      const row = notion.locator("..");
      await notion.hover();
      await row.getByRole("button", { name: "Sign in" }).click();
      await page.mouse.move(1, 1);
      const listCancel = row.getByRole("button", { name: "Cancel" });
      await expect(listCancel).toBeVisible();
      await page.screenshot({ path: `${out}/cancel-list-${theme}-${width}.png` });
      await listCancel.click();
      await expect(row.getByRole("button", { name: "Sign in" })).toBeEnabled();

      await notion.click();
      const notionSheet = page.getByRole("dialog", { name: "notion" });
      const signIn = notionSheet.getByRole("button", { name: "Sign in", exact: true });
      await expect(notionSheet.getByText("Not signed in", { exact: true })).toHaveCount(0);
      await signIn.click();
      const detailCancel = notionSheet.getByRole("button", { name: "Cancel", exact: true });
      await expect(detailCancel).toBeVisible();
      await page.screenshot({ path: `${out}/cancel-detail-${theme}-${width}.png` });
      await detailCancel.click();
      await expect(signIn).toBeEnabled();
    });

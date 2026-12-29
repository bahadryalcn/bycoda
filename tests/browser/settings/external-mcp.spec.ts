import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

// Neither theme nor width changes what this body asserts: one run.
for (const { theme, width } of themeByWidth([1280]))
  test(`external MCP Hub permission ${theme} ${width}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/external-mcp.html?theme=${theme}`);
    await page.getByRole("button", { name: "Create token", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /MCP servers: No access/ }).click();
    await expect(page.getByRole("option", { name: "Read", exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: "Write", exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: "Read", exact: true }).click();
    await expect(dialog.getByRole("button", { name: /MCP servers: Read/ })).toBeEnabled();
    await page.screenshot({
      path: `temp/verification/mcp-hub-gateway/grant-${theme}-${width}.png`,
    });
  });

async function prepareClipboard(
  page: Parameters<Parameters<typeof test>[1]>[0]["page"],
  context: Parameters<Parameters<typeof test>[1]>[0]["context"],
  browserName: string,
  testInfo: Parameters<Parameters<typeof test>[1]>[1],
) {
  if (browserName === "webkit") {
    // WebKit cannot grant clipboard permissions through Playwright. Capture the actual
    // clipboard API payload; Chromium still checks its real clipboard.
    testInfo.annotations.push({
      type: "clipboard",
      description:
        "WebKit verifies clipboard API payloads with a fixture shim; Chromium verifies the real clipboard.",
    });
    await page.addInitScript(() => {
      let clipboardText = "";
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            clipboardText = text;
          },
          readText: async () => clipboardText,
        },
      });
    });
  } else {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
}

for (const { theme, width } of themeByWidth([390, 768, 1024, 1440])) {
  test(`external MCP lifecycle ${theme} ${width}`, async ({
    page,
    context,
    browserName,
  }, testInfo) => {
    await prepareClipboard(page, context, browserName, testInfo);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/external-mcp.html?theme=${theme}`);
    await expect(page.getByText("Previously revoked")).toBeVisible();
    const create = page.getByRole("button", { name: "Create token", exact: true });
    await create.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("textbox", { name: "Token name" })).toBeFocused();
    await dialog
      .getByRole("textbox", { name: "Token name" })
      .fill("A long client access token name to check narrow layout containment");
    // The duration is an advanced option, collapsed by default.
    await dialog.getByText("Advanced", { exact: true }).click();
    await dialog.getByRole("spinbutton").fill("367");
    await dialog.getByRole("button", { name: "Create token", exact: true }).click();
    await expect(page.locator("body")).not.toHaveAttribute("data-creates");
    await dialog.getByRole("spinbutton").fill("366");
    // Submit twice synchronously, before React commits its loading render.
    await dialog.locator("form").evaluate((form) => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await expect(page.locator("body")).toHaveAttribute("data-creates", "1");
    const token = dialog.getByRole("textbox", { name: "Token", exact: true });
    await expect(token).toHaveValue("synthetic-secret-do-not-render");
    await dialog.getByRole("button", { name: "Copy token", exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "synthetic-secret-do-not-render",
    );
    const grant = JSON.parse((await page.locator("body").getAttribute("data-grant"))!);
    expect(grant.projectId).toBe("project");
    expect(grant.scopes).toEqual({ conversation: ["read"] });
    expect(grant.expiresAt - Date.now()).toBeGreaterThan(365 * 86400_000);
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(create).toBeFocused();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
      "synthetic-secret",
    );
    expect(page.url()).not.toContain("synthetic-secret");
    await page.getByRole("button", { name: "MCP connection examples" }).click();
    await expect(page.getByRole("dialog")).toContainText("http://127.0.0.1:47321/mcp");
    await page.getByRole("button", { name: "Copy Codex example" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      'bearer_token_env_var = "BYCODA_MCP_TOKEN"',
    );
    await page.getByRole("button", { name: "Copy Claude Code example" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "Bearer ${BYCODA_MCP_TOKEN}",
    );
    await page.keyboard.press("Escape");
    const revoke = page.getByRole("button", { name: "Revoke token" });
    // Revoking asks in place first; declining the question revokes nothing.
    await revoke.click();
    await expect(
      page.getByText("Connected clients will lose access immediately.").first(),
    ).toBeVisible();
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    await expect(cancel).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveAttribute("data-revokes");
    await revoke.click();
    // A press right after the question opens is its own tail, not an answer.
    await page.waitForTimeout(400);
    await page
      .getByRole("button", { name: "Revoke token", exact: true })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    await expect(page.locator("body")).toHaveAttribute("data-revokes", "1");
    await expect(revoke).toHaveCount(0);
    await expect(page.getByText("Revoked", { exact: false })).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    mkdirSync("temp/verification/2026-10-16-external-mcp", { recursive: true });
    await page.screenshot({
      path: `temp/verification/2026-10-16-external-mcp/${theme}-${width}.png`,
    });
  });
}

test("RPC errors cannot reveal secrets and the form can recover", async ({ page }) => {
  await page.goto("/tests/browser/settings/external-mcp.html");
  await page.getByRole("button", { name: "Create token", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Token name" }).fill("Client");
  await page.evaluate(() => {
    document.body.dataset.fail = "create";
    document.body.dataset.failList = "once";
  });
  await dialog.getByRole("button", { name: "Create token" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Token creation failed");
  await expect(page.locator("body")).not.toContainText("synthetic-secret");
  await expect(dialog.getByRole("button", { name: "Create token" })).not.toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(dialog.getByRole("button", { name: "Create token" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(dialog.getByRole("textbox", { name: "Token name" })).toHaveValue("Client");

  // Failed in-dialog refresh keeps create blocked and retains the draft without leaking payloads.
  await dialog.getByRole("button", { name: "Refresh tokens" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Could not refresh the token list");
  await expect(page.locator("body")).not.toContainText("synthetic-secret");
  await expect(dialog.getByRole("button", { name: "Create token" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(dialog.getByRole("textbox", { name: "Token name" })).toHaveValue("Client");
  await expect(page.locator("body")).toHaveAttribute("data-creates", "1");

  // Successful in-dialog refresh unlocks deliberate retry without replaying create automatically.
  await dialog.getByRole("button", { name: "Refresh tokens" }).click();
  await expect(dialog).toContainText('No new token was created for "Client"');
  await expect(page.locator("body")).toHaveAttribute("data-creates", "1");
  await expect(dialog.getByRole("button", { name: "Create token" })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );

  // Lost reply after creation: refresh surfaces the created token and prevents an accidental duplicate.
  await page.evaluate(() => {
    document.body.dataset.fail = "create-after-save";
  });
  await dialog.getByRole("button", { name: "Create token" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-creates", "2");
  await expect(page.locator("body")).not.toContainText("synthetic-secret");
  await dialog.getByRole("button", { name: "Refresh tokens" }).click();
  await expect(dialog).toContainText('"Client" was already created on this host');
  await expect(page.locator("body")).not.toContainText("synthetic-secret");
  await expect(dialog.getByRole("button", { name: "Create token" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );

  // Changing the details allows creating a separate token intentionally.
  await page.evaluate(() => {
    delete document.body.dataset.fail;
  });
  await dialog.getByRole("textbox", { name: "Token name" }).fill("Client 2");
  await dialog.getByRole("button", { name: "Create token" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-creates", "3");
  await expect(dialog.getByRole("textbox", { name: "Token", exact: true })).toHaveValue(
    "synthetic-secret-do-not-render",
  );
});

test("scope choices, Turkish copy and keyboard selection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/browser/settings/external-mcp.html?lang=tr&theme=dark");
  await expect(page.getByRole("heading", { name: "Dış MCP erişimi" })).toBeVisible();
  await page.getByRole("button", { name: "Token oluştur", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Token adı" }).fill("Claude ve Codex");
  const choose = async (group: string, option: string) => {
    await dialog.getByRole("button", { name: new RegExp(`^${group}:`) }).focus();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  await choose("Konuşma", "Erişim yok");
  await dialog.getByRole("button", { name: "Token oluştur", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("en az bir yetki");
  await expect(page.locator("body")).not.toHaveAttribute("data-creates");
  await choose("Konuşma", "Okuma ve yazma");
  await choose("Çalışma zamanı logları", "Okuma");
  await choose("Sosyal medya", "Yazma");
  // Let the shared select's outgoing label finish before visual capture.
  await expect(
    dialog.getByRole("button", { name: "Sosyal medya: Yazma", exact: true }),
  ).not.toContainText("Erişim yok");
  mkdirSync("temp/verification/2026-10-16-external-mcp", { recursive: true });
  await page.screenshot({ path: "temp/verification/2026-10-16-external-mcp/tr-dark-form.png" });
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await dialog.getByRole("button", { name: "Token oluştur", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Token", exact: true })).toBeVisible();
  const grant = JSON.parse((await page.locator("body").getAttribute("data-grant"))!);
  expect(grant.scopes).toEqual({
    conversation: ["read", "write"],
    "runtime-logs": ["read"],
    social: ["write"],
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "MCP bağlantı örnekleri" }).click();
  await expect(page.getByRole("dialog")).toContainText("BYCODA_MCP_TOKEN");
  await expect
    .poll(() =>
      page.getByRole("dialog").evaluate((node) => {
        for (let element: Element | null = node; element; element = element.parentElement) {
          if (Number(getComputedStyle(element).opacity) < 1) return false;
        }
        return true;
      }),
    )
    .toBe(true);
  await page.screenshot({ path: "temp/verification/2026-10-16-external-mcp/tr-dark-help.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  test(`external MCP OAuth consent ${theme} ${width}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 1100 });
    await page.goto(`/tests/browser/settings/external-mcp.html?theme=${theme}&consent`);
    const request = page.getByRole("article").filter({ hasText: "Fixture MCP client" });
    await expect(request).toBeVisible();
    await expect(request.getByText("Unverified", { exact: true })).toBeVisible();
    await expect(request.getByText("Returns to 127.0.0.1:53682")).toBeVisible();
    mkdirSync("temp/verification/mcp-oauth-consent", { recursive: true });
    await page.screenshot({
      path: `temp/verification/mcp-oauth-consent/request-${theme}-${width}.png`,
    });
    const code = request.getByRole("textbox", { name: "Match code" });
    await code.fill("zzz999");
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(request).toContainText("The code does not match. 2 attempts left.");
    await expect(code).toHaveValue("");
    await request.getByRole("checkbox", { name: "MCP servers: Read" }).uncheck();
    await code.fill("abc-234");
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(request).toHaveCount(0);
    const decision = JSON.parse((await page.locator("body").getAttribute("data-decision"))!);
    expect(decision).toMatchObject({
      approve: true,
      code: "ABC234",
      projectId: "project",
      scopes: ["conversation:read"],
      expiresInDays: 30,
    });
    await expect(
      page
        .getByRole("list")
        .filter({ has: page.getByText("OAuth client", { exact: true }) })
        .getByText("Returns to 127.0.0.1:53682", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Fixture MCP client with a long display name")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `temp/verification/mcp-oauth-consent/approved-${theme}-${width}.png`,
    });
  });

  test(`external MCP remote access ${theme} ${width}`, async ({
    page,
    context,
    browserName,
  }, testInfo) => {
    const address = "https://remote-fixture.trycloudflare.com/mcp";
    await prepareClipboard(page, context, browserName, testInfo);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/external-mcp.html?theme=${theme}`);
    const remote = page.getByRole("switch", { name: "Remote MCP access" });
    await expect(remote).not.toBeChecked();
    await remote.click();
    await expect(remote).toBeChecked();
    expect(JSON.parse((await page.locator("body").getAttribute("data-remote-set"))!)).toEqual({
      enabled: true,
    });
    // No public tunnel in this fixture: a clear state instead of an address.
    await expect(page.getByText("No public tunnel is running for this computer.")).toBeVisible();
    await expect(page.getByText(address)).toHaveCount(0);
    mkdirSync("temp/verification/mcp-remote", { recursive: true });
    await page.screenshot({ path: `temp/verification/mcp-remote/no-tunnel-${theme}-${width}.png` });
    for (const shown of ["light", "dark"] as const) {
      await page.goto(`/tests/browser/settings/external-mcp.html?theme=${shown}&remote=on&tunnel`);
      await expect(page.getByText(address)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: `temp/verification/mcp-remote/on-${shown}-${width}.png` });
    }
    await page.getByRole("button", { name: "Copy public MCP address" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);
    await page.getByRole("switch", { name: "Remote MCP access" }).click();
    await expect(page.getByRole("switch", { name: "Remote MCP access" })).not.toBeChecked();
    await expect(page.getByText(address)).toHaveCount(0);
  });

  test(`external MCP row appearance ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/settings/external-mcp.html?theme=${theme}&visual-rows`);
    // Token rows only; the remote access setting above them is a settings row too.
    const rows = page
      .locator('[data-action-host][data-variant="settings"]')
      .filter({ hasText: "revoked" });
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toHaveCSS("border-block-start-width", "1px");
    await rows.nth(1).hover();
    await page.screenshot({
      path: info.outputPath(`external-rows-${theme}-${width}.png`),
      animations: "disabled",
    });
  });
}

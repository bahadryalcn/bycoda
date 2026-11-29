import { expectErrorDetail } from "../assistant/error-details";
import { pickAddMenuItem } from "./servers-add-menu";
import { expect, test, type Locator } from "@playwright/test";
import { mkdir } from "node:fs/promises";
const evidence = "temp/verification/2026-10-19-servers-ux/browser";

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`server shared surfaces ${theme} ${width}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/terminal/servers.html?phonePairingFixture&theme=${theme}`);
      const qr = page.locator(".phone-pairing-code > div").first();
      await expect(qr.locator("svg")).toBeVisible();
      expect(await qr.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("1px");
      expect(
        await qr.evaluate((el) => {
          const probe = document.createElement("span");
          probe.style.backgroundColor = "var(--color-on-solid)";
          el.append(probe);
          const equal =
            getComputedStyle(el).backgroundColor === getComputedStyle(probe).backgroundColor;
          probe.remove();
          return equal;
        }),
      ).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("phone-qr.png"), animations: "disabled" });
      await page.goto(
        `/tests/browser/terminal/servers.html?sshFixture&identityColorFixture&httpProxyFixture&proxyAuthFixture&terminalWorkspace&theme=${theme}`,
      );
      const identity = page.locator(
        '[data-server-row="ssh-duplicate"] [data-surface-variant="user-color-tint"]',
      );
      await expect(identity).toBeVisible();
      await identity.scrollIntoViewIfNeeded();
      await expect(identity).toBeInViewport();
      expect(
        await identity.evaluate((el) => ({
          color: getComputedStyle(el).getPropertyValue("--surface-user-color").trim(),
          width: getComputedStyle(el).width,
        })),
      ).toEqual({ color: "#123456", width: "32px" });
      await page.screenshot({
        path: testInfo.outputPath("server-identity.png"),
        animations: "disabled",
      });
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
        .click();
      await page
        .getByRole("region", { name: "Server details" })
        .getByRole("button", { name: "Server actions", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
      const editor = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
      const advanced = editor
        .locator("details")
        .filter({ has: page.locator("summary", { hasText: "Advanced SSH settings" }) })
        .first();
      await advanced.scrollIntoViewIfNeeded();
      // The editor's Advanced section is a plain (unframed) disclosure in the shared design.
      await expect(advanced.locator("summary")).toBeVisible();
      expect(await advanced.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
      await page.screenshot({
        path: testInfo.outputPath("ssh-editor.png"),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace&theme=${theme}`);
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^Server 01/ })
        .dblclick();
      const tabs = page.getByRole("tablist", { name: "SSH terminals", exact: true });
      await expect(tabs).toBeVisible();
      // The pane hairline is on the tab strip that wraps the list (Surface frame), not on the list itself.
      expect(
        await tabs.evaluate(
          (el) => getComputedStyle(el.closest("[data-surface-frame]") ?? el).borderBottomWidth,
        ),
      ).toBe("1px");
      await page.screenshot({ path: testInfo.outputPath("ssh-tabs.png"), animations: "disabled" });
    });

for (const theme of ["light", "dark"])
  for (const width of [800, 1280])
    test(`connections caller visual ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const folder = "temp/verification/connections-callers";
      await mkdir(folder, { recursive: true });
      await page.goto(
        `/tests/browser/terminal/servers.html?sshFixture&groupFixture&terminalWorkspace&theme=${theme}`,
      );
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
        .click();
      const details = page.getByRole("region", { name: "Server details" });
      await expect(details).toBeVisible();
      await page.screenshot({ path: `${folder}/servers-${theme}-${width}.png` });
      await details.getByRole("tab", { name: "Automation", exact: true }).click();
      await expect(
        details.getByRole("heading", { name: "Saved commands", exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${folder}/runbooks-${theme}-${width}.png` });
      await details.getByRole("tab", { name: "Organization", exact: true }).click();
      await expect(details.getByRole("combobox", { name: "Group", exact: true })).toBeVisible();
      await page.screenshot({ path: `${folder}/group-${theme}-${width}.png` });
      await details.getByRole("button", { name: "SSH group settings", exact: true }).click();
      await expect(page.getByRole("dialog", { name: /^SSH group settings/ })).toBeVisible();
      await page.screenshot({ path: `${folder}/group-dialog-${theme}-${width}.png` });
      await page.goto(`/tests/browser/terminal/servers.html?forwardFixture=1&theme=${theme}`);
      await page.locator("summary").filter({ hasText: "Port forwarding" }).click();
      await page.locator("summary").filter({ hasText: "Add forwarding rule" }).click();
      await expect(
        page.getByRole("textbox", { name: "Destination host", exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${folder}/forwards-${theme}-${width}.png` });
      await page.goto(
        `/tests/browser/terminal/servers.html?sshFixture=1&terminalWorkspace=1&serverRestoreFixture=1&theme=${theme}`,
      );
      await expect(page.getByRole("region", { name: "Saved SSH tabs", exact: true })).toBeVisible();
      await page.screenshot({ path: `${folder}/restore-${theme}-${width}.png` });
      await page.goto(
        `/tests/browser/terminal/servers.html?sshFixture&httpProxyFixture&proxyAuthFixture&terminalWorkspace&runbookFixture&theme=${theme}`,
      );
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
        .click();
      await page
        .getByRole("region", { name: "Server details" })
        .getByRole("button", { name: "Server actions", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
      const editor = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
      await expect(editor.getByRole("textbox", { name: "Proxy host", exact: true })).toBeVisible();
      await page.screenshot({ path: `${folder}/editor-${theme}-${width}.png` });
      await editor
        .getByRole("textbox", { name: "Proxy host", exact: true })
        .scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${folder}/editor-proxy-${theme}-${width}.png` });
      await page.goto(
        `/tests/browser/terminal/servers.html?sshFixture&httpProxyFixture&proxyAuthFixture&terminalWorkspace&runbookFixture&theme=${theme}`,
      );
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
        .click();
      await page.getByRole("tab", { name: "Automation", exact: true }).click();
      await page.getByRole("button", { name: "SSH runbooks", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "SSH runbooks", exact: true })).toBeVisible();
      await page.screenshot({ path: `${folder}/runbook-dialog-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Files", exact: true }).click();
      await expect(
        page.getByRole("dialog", { name: "HTTP proxy authentication", exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${folder}/proxy-approval-${theme}-${width}.png` });
    });

// The details popover closes on an outside press, so hide/show goes through the keyboard to keep the
// selection that the retained panel is expected to keep (and a narrow popover can cover the button).
async function toggleServers(page: import("@playwright/test").Page) {
  const toggle = page.getByRole("button", { name: "Toggle servers" });
  await toggle.focus();
  await page.keyboard.press("Enter");
}

test("narrow workspace tools keep labels and keyboard focus across retained panels", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const theme of ["light", "dark"]) {
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/terminal/servers.html?theme=${theme}`);
      const picker = page.getByRole("button", { name: /^Workspace tools:/ });
      await expect(picker).toBeVisible();
      await expect(picker).toContainText("Servers");
      await expect(page.getByRole("tablist", { name: "Workspace tools" })).toBeHidden();
      await picker.focus();
      await page.keyboard.press("Enter");
      const search = page.getByRole("combobox");
      await expect(search).toBeFocused();
      await search.fill("Notes");
      await page.keyboard.press("Enter");
      await expect(picker).toContainText("Notes");
      await expect(picker).toBeFocused();
      await page.keyboard.press("Enter");
      await search.fill("Servers");
      await page.keyboard.press("Escape");
      await expect(picker).toContainText("Notes");
      await expect(picker).toBeFocused();
      await picker.click();
      await page.getByRole("option", { name: "Servers", exact: true }).click();
      await expect(picker).toContainText("Servers");
      await expect(picker).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await mkdir("temp/verification/2026-10-22-design-audit/usability", { recursive: true });
      await page.screenshot({
        path: `temp/verification/2026-10-22-design-audit/usability/tool-picker-${theme}-${width}.png`,
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      const tabs = page.getByRole("tablist", { name: "Workspace tools" });
      await expect(tabs).toBeVisible();
      await expect(picker).toBeHidden();
      const server = tabs.getByRole("tab", { name: "Servers", exact: true });
      await server.focus();
      await page.keyboard.press("ArrowRight");
      await expect(tabs.getByRole("tab", { name: "Social Media", exact: true })).toBeFocused();
    }
  }
  expect(errors).toEqual([]);
});

async function openAdvancedSshSettings(editor: Locator) {
  const closed = editor
    .locator("details:not([open]) > summary")
    .filter({ hasText: "Advanced SSH settings" });
  if (await closed.count()) await closed.click();
}

for (const theme of ["light", "dark"]) {
  for (const width of [390, 1024, 1440]) {
    test(`server activation keeps rows stable and connects once by double click or Enter ${theme} ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 860 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace&theme=${theme}`);
      const inventory = page.getByRole("list", { name: "Servers" });
      const requests = () =>
        page.evaluate(() =>
          (window as any).serversFixtureRequests.filter(
            (entry: any) => entry.command === "ssh_terminal_spawn",
          ),
        );
      const row = inventory.getByRole("button", { name: /^Server 01/ });
      // The row swaps its trailing status for the actions on selection, so the identity button
      // may narrow; the row itself must not move or resize.
      const frame = row.locator("xpath=ancestor::*[@data-action-host][1]");
      const before = (await frame.boundingBox())!;
      await row.click();
      const after = (await frame.boundingBox())!;
      expect(Math.abs(after.x - before.x)).toBeLessThan(1);
      expect(Math.abs(after.y - before.y)).toBeLessThan(1);
      expect(Math.abs(after.width - before.width)).toBeLessThan(1);
      expect(Math.abs(after.height - before.height)).toBeLessThan(1);
      expect(await requests()).toHaveLength(0);
      await page.getByRole("button", { name: "Close server details", exact: true }).click();
      await expect(row).toBeFocused();
      await inventory.getByRole("button", { name: /^Server 03/ }).dblclick();
      await expect(page.getByRole("region", { name: "SSH terminal", exact: true })).toBeVisible();
      await expect.poll(async () => (await requests()).length).toBe(1);
      expect((await requests())[0].input.connectionId).toBe("fixture-3");
      // The active session's actions sit at the end of the SSH tab row.
      const session = page.locator("[data-server-terminal-actions]:visible");
      const typography = session.getByRole("group", { name: "Terminal text size" });
      await expect(typography).toHaveCount(0);
      await session.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
      await expect(
        page.getByRole("menuitem", { name: "Bash suggestions", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      expect(await requests()).toHaveLength(1);
      await page.evaluate(
        (id) =>
          (window as any).serversFixtureTerminalOutput(
            id,
            "\x1b[32mubuntu@server-3\x1b[0m:~$ ls -lah\r\ntotal 24K\r\ndrwxr-xr-x  ubuntu ubuntu 4.0K  projects\r\n-rw-r--r--  ubuntu ubuntu 1.2K  README.md\r\n\x1b[32mubuntu@server-3\x1b[0m:~$ ",
          ),
        (await requests())[0].input.id,
      );
      await page.screenshot({
        path: `temp/verification/2026-10-19-server-terminal/session-${theme}-${width}.png`,
      });
      await page.getByRole("button", { name: "Servers", exact: true }).click();
      const search = page.getByRole("textbox", { name: "Search servers" });
      await search.fill("Server 02");
      const next = inventory.locator("[data-server-row]");
      await next.focus();
      await page.keyboard.press("Space");
      await expect(page.getByRole("region", { name: "Server details" })).toBeVisible();
      expect(await requests()).toHaveLength(1);
      const folder = "temp/verification/2026-10-19-server-activation";
      await mkdir(folder, { recursive: true });
      await page.screenshot({ path: `${folder}/selection-${theme}-${width}.png` });
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await requests()).length).toBe(2);
      expect((await requests())[1].input.connectionId).toBe("fixture-2");
      await expect(
        page.getByRole("tablist", { name: "SSH terminals" }).getByRole("tab"),
      ).toHaveCount(2);
      await page.getByRole("button", { name: "Servers", exact: true }).click();
      await expect(search).toHaveValue("Server 02");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    });
  }
  test(`server activation never opens SSH for a Host without SSH ${theme}`, async ({ page }) => {
    await page.goto(
      `/tests/browser/terminal/servers.html?terminalWorkspace&hostOnlyFixture&theme=${theme}`,
    );
    const row = page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^Server 00/ });
    await row.dblclick();
    await expect(page.getByRole("region", { name: "Server details" })).toBeVisible();
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some((entry: any) =>
          entry.command.startsWith("ssh_terminal_"),
        ),
      ),
    ).toBe(false);
  });
}

for (const [query, title] of [
  ["groupFixture&inheritedFixture", "Review SSH configuration"],
  ["httpProxyFixture&proxyAuthFixture", "HTTP proxy authentication"],
]) {
  test(`server double click preserves ${title}`, async ({ page }) => {
    await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace&sshFixture&${query}`);
    await page
      .getByRole("list", { name: "Servers" })
      .locator('[data-server-row="ssh-duplicate"]')
      .dblclick();
    const review = page.getByRole("dialog", { name: title, exact: true });
    await expect(review).toBeVisible();
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some(
          (entry: any) => entry.command === "ssh_terminal_spawn",
        ),
      ),
    ).toBe(false);
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(review).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some(
          (entry: any) => entry.command === "ssh_terminal_spawn",
        ),
      ),
    ).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  for (const width of [390, 1240]) {
    test(`SSH terminal tab close stays inside its surface and exit recovery is explicit ${theme} ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace&theme=${theme}`);
      for (let index = 0; index < 2; index++) {
        await pickAddMenuItem(page, "Quick connect");
        const editor = page.getByRole("dialog", { name: "Quick connect", exact: true });
        await editor
          .getByRole("textbox", { name: "Hostname", exact: true })
          .fill(`server-${index}.example.invalid`);
        await editor.getByRole("textbox", { name: "Name", exact: true }).fill("106");
        await editor.getByRole("button", { name: "Connect", exact: true }).click();
        await expect(
          page.getByRole("tablist", { name: "SSH terminals" }).getByRole("tab"),
        ).toHaveCount(index + 1);
        if (index === 0) await page.getByRole("button", { name: "Servers", exact: true }).click();
      }
      const list = page.getByRole("tablist", { name: "SSH terminals" });
      const tabs = list.getByRole("tab");
      await tabs.last().focus();
      await page.keyboard.press("Home");
      await expect(tabs.first()).toBeFocused();
      await page.keyboard.press("End");
      await expect(tabs.last()).toBeFocused();
      for (const group of await list.locator("[data-server-terminal-tab]").all()) {
        // The close action sits inside the tab surface (the host), beside the tab button.
        const tab = (await group.boundingBox())!;
        const close = (await group
          .getByRole("button", { name: "Close terminal: 106", exact: true })
          .boundingBox())!;
        expect(close.x).toBeGreaterThanOrEqual(tab.x);
        expect(close.x + close.width).toBeLessThanOrEqual(tab.x + tab.width + 1);
        expect(close.y).toBeGreaterThanOrEqual(tab.y);
        expect(close.y + close.height).toBeLessThanOrEqual(tab.y + tab.height + 1);
      }
      const activeId = await tabs.last().getAttribute("aria-controls");
      const folder = "temp/verification/2026-10-19-server-terminal-ux";
      await mkdir(folder, { recursive: true });
      await page.screenshot({ path: `${folder}/tabs-${theme}-${width}.png` });
      await list.locator("[data-server-terminal-tab]").first().getByRole("button").click();
      await expect(tabs).toHaveCount(1);
      await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
      await expect(tabs.first()).toHaveAttribute("aria-controls", activeId!);
      await page.evaluate(() => {
        const fixture = window as any;
        const request = fixture.serversFixtureRequests
          .filter((entry: any) => entry.command === "ssh_terminal_quick_spawn")
          .at(-1);
        fixture.serversFixtureEmit("pty-exit", { id: request.input.id, code: 255 });
      });
      // The exit notice is a warning-tone polite `role="status"` (the tab badge is one too).
      await expect(
        page.getByRole("status").filter({ hasText: "Terminal closed · Exit code: 255" }),
      ).toHaveCount(1);
      await expect(page.getByRole("button", { name: "Resume input", exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: `${folder}/exit-${theme}-${width}.png` });
      await page.getByRole("button", { name: "Servers", exact: true }).click();
      await expect(page.getByRole("list", { name: "Servers" })).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            (window as any).serversFixtureRequests.filter(
              (entry: any) => entry.command === "ssh_terminal_quick_spawn",
            ).length,
        ),
      ).toBe(2);
    });
  }
}

for (const theme of ["light", "dark"]) {
  for (const width of [390, 1280]) {
    test(`server purpose panels retain drafts and require explicit SSH connect ${theme} ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/terminal/servers.html?sshFixture&terminalWorkspace&theme=${theme}`,
      );
      const search = page.getByRole("textbox", { name: "Search servers" });
      expect((await search.boundingBox())!.width).toBeGreaterThan(150);
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
        .click();
      const details = page.getByRole("region", { name: "Server details" });
      const navigation = details.getByRole("tablist", { name: "Server tools" });
      const choose = (name: string) => navigation.getByRole("tab", { name, exact: true }).click();
      await expect(
        details.getByRole("button", { name: "Connect via SSH", exact: true }),
      ).toBeVisible();
      await expect(details.getByRole("button", { name: "SSH runbooks", exact: true })).toBeHidden();
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: `${evidence}/connection-${theme}-${width}.png` });
      await choose("Automation");
      await expect(
        details.getByRole("heading", { name: "Saved commands", exact: true }),
      ).toBeVisible();
      await choose("Organization");
      await details
        .getByRole("combobox", { name: "Group", exact: true })
        .fill("Unfinished server group");
      // The group saves itself when the field is left; leave it before switching tools.
      await details.getByRole("combobox", { name: "Group", exact: true }).blur();
      await choose("Activity");
      await expect(details.getByText("No connection activity yet.", { exact: true })).toBeVisible();
      await choose("Organization");
      await expect(details.getByRole("combobox", { name: "Group", exact: true })).toHaveValue(
        "Unfinished server group",
      );
      await page.screenshot({ path: `${evidence}/settings-${theme}-${width}.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(
        await page.evaluate(() =>
          (window as any).serversFixtureRequests.some(
            (entry: any) => entry.command === "ssh_terminal_spawn",
          ),
        ),
      ).toBe(false);
      await details.getByRole("button", { name: "Connect via SSH", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("region", { name: "SSH terminal", exact: true })).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as any).serversFixtureRequests.filter(
                (entry: any) => entry.command === "ssh_terminal_spawn",
              ).length,
          ),
        )
        .toBe(1);
      expect(
        await page.evaluate(() =>
          (window as any).serversFixtureRequests.some(
            (entry: any) => entry.command === "pty_write",
          ),
        ),
      ).toBe(false);
    });
  }
}

for (const theme of ["dark", "light"]) {
  test(`SFTP recovery review and scoped progress ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/terminal/servers.html?sftpFixture&theme=${theme}`);
    const dialog = page.getByRole("dialog", { name: "SFTP files", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Paused transfers", { exact: false })).toBeVisible();
    expect(
      await page.evaluate(() =>
        (window as unknown as { serversFixtureCalls: string[] }).serversFixtureCalls.includes(
          "ssh_sftp_resume",
        ),
      ),
    ).toBe(false);
    await expect(dialog.getByRole("button", { name: "Review resume", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Review resume", exact: true }).click();
    const review = dialog.getByRole("region", { name: "Resume transfer review" });
    await expect(review).toContainText("C:/Fixture files/large-source.bin");
    await expect(review.getByRole("button", { name: "Resume", exact: true })).toBeDisabled();
    await review.getByRole("checkbox").check();
    await review.getByRole("button", { name: "Resume", exact: true }).click();
    const request = await page.evaluate(
      () =>
        (
          window as unknown as {
            serversFixtureRequests: { command: string; input: Record<string, unknown> }[];
          }
        ).serversFixtureRequests.find((entry) => entry.command === "ssh_sftp_resume")!.input,
    );
    expect(request.connectionId).toBe("ssh-sftp-fixture");
    expect(request.recoveryId).toBe("fixture-recovery");
    await page.evaluate((operationId) => {
      const fixture = window as unknown as { serversFixtureProgress: (value: unknown) => void };
      fixture.serversFixtureProgress({
        operationId,
        phase: "resume upload",
        transferredBytes: 524288,
        totalBytes: 1048576,
        state: "running",
      });
      fixture.serversFixtureProgress({
        operationId: "other-owner-operation",
        phase: "upload",
        transferredBytes: 999999,
        totalBytes: 1048576,
        state: "running",
      });
    }, request.operationId);
    await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "524288");
    await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "1048576");
    await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "50%");
    await expect(dialog).toContainText("512 KB / 1 MB");
    const folder = "temp/verification/2026-10-18-termius-goal/sftp-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-progress.png` });
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.evaluate(() =>
      (
        window as unknown as { serversFixtureFinishTransfer: () => void }
      ).serversFixtureFinishTransfer(),
    );
    await expect(dialog).toContainText("Transfer completed");
  });
}

for (const theme of ["dark", "light"])
  for (const width of [320, 390, 1024]) {
    test(`Servers ${theme} ${width}px retained state and keyboard`, async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/terminal/servers.html?theme=${theme}`);
      const search = page.getByRole("textbox", { name: "Search servers" });
      await expect(
        page.getByRole("list", { name: "Servers" }).locator("[data-server-row]"),
      ).toHaveCount(35);
      await expect(page.getByRole("list", { name: "Servers" })).toContainText("Not connected");
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: `${evidence}/servers-${theme}-${width}-inventory.png` });
      // Select from the unfiltered long inventory: actions must not live below it.
      const inventory = page.getByRole("list", { name: "Servers" });
      const first = inventory.getByRole("button").first();
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(first).toBeFocused();
      await expect(first).not.toContainText("The machine did not answer");
      const details = page.getByRole("region", { name: "Server details" });
      await expect(details).toBeInViewport();
      await expect(
        details.getByRole("button", { name: "Server actions", exact: true }),
      ).toBeInViewport();
      await expect(
        details.getByRole("button", { name: "Reconnect", exact: true }),
      ).toBeInViewport();
      const connectionError = details.getByRole("button", { name: /^Details/ });
      await expect(connectionError).toBeVisible();
      await expectErrorDetail(page, "The machine did not answer", details);
      const disclosure = details
        .locator("details")
        .filter({ has: page.locator("summary").filter({ hasText: /^Diagnostics/ }) });
      await expect(disclosure).not.toHaveAttribute("open");
      await disclosure.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      await expect(disclosure).toHaveAttribute("open", "");
      await expect(disclosure.getByRole("status")).toBeVisible();
      await expect(disclosure.getByRole("term").filter({ hasText: /^Host$/ })).toBeVisible();
      await disclosure.locator(":scope > summary").press("Enter");
      await expect(disclosure).not.toHaveAttribute("open");
      await expect(connectionError).toBeVisible();
      expect(await inventory.evaluate((node) => node.parentElement!.scrollTop)).toBe(0);
      await inventory.evaluate((node) => {
        node.parentElement!.scrollTop = 300;
      });
      await expect
        .poll(() => inventory.evaluate((node) => node.parentElement!.scrollTop))
        .toBe(300);
      await toggleServers(page);
      await toggleServers(page);
      await expect
        .poll(() => inventory.evaluate((node) => node.parentElement!.scrollTop))
        .toBe(300);
      await expect(
        details.getByRole("button", { name: "Server actions", exact: true }),
      ).toBeInViewport();
      await expect(first).toHaveAttribute("aria-pressed", "true");
      await expect(search).toHaveValue("");
      await page.screenshot({
        path: `${evidence}/servers-${theme}-${width}-unfiltered-selection.png`,
      });
      await search.fill("Server 01");
      const machine = page.getByRole("list", { name: "Servers" }).locator("[data-server-row]");
      await machine.focus();
      await page.keyboard.press("Enter");
      await expect(machine).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("region", { name: "Server details" })).toContainText("2222");
      await toggleServers(page);
      await expect(search).toBeHidden();
      await toggleServers(page);
      await expect(search).toHaveValue("Server 01");
      await expect(machine).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.getByRole("button", { name: "Open in new window", exact: true }),
      ).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      if (width >= 1024) {
        const serversTab = page.getByRole("tab", { name: "Servers", exact: true });
        await serversTab.focus();
        await page.keyboard.press("ArrowRight");
        await expect(page.getByRole("tab", { name: "Social Media", exact: true })).toBeFocused();
        await page.keyboard.press("Home");
        await expect(page.getByRole("tab", { name: "Servers", exact: true })).toBeFocused();
      } else {
        // Narrow shells replace the tablist with a tool picker (covered by the narrow-tools test).
        await expect(
          page.getByRole("button", { name: "Workspace tools: Servers", exact: true }),
        ).toBeVisible();
      }
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: `${evidence}/servers-${theme}-${width}.png` });
    });
  }

test("projectless rail opens Servers and scroll is retained", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto("/tests/browser/terminal/servers.html?rail=expanded");
  const list = page.getByRole("list", { name: "Servers" });
  await expect(list.locator("[data-server-row]")).toHaveCount(35);
  await list.evaluate((element) => {
    element.parentElement!.scrollTop = 300;
  });
  await expect.poll(() => list.evaluate((element) => element.parentElement!.scrollTop)).toBe(300);
  await toggleServers(page);
  await page
    .getByRole("navigation", { name: "Projects", exact: true })
    .getByRole("button", { name: "Servers", exact: true })
    .click();
  await expect(list).toBeVisible();
  await expect.poll(() => list.evaluate((element) => element.parentElement!.scrollTop)).toBe(300);
});

for (const theme of ["light", "dark"]) {
  test(`Servers ${theme} refresh failure keeps one notice and working recovery`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/terminal/servers.html?theme=${theme}&refreshError=1`);
    const inventory = page.getByRole("list", { name: "Servers" });
    await expect(inventory.locator("[data-server-row]")).toHaveCount(35);
    await inventory.getByRole("button").first().click();
    // The inventory has no refresh button; it reloads on the same change signal the app raises after any server edit.
    await page.evaluate(() => window.dispatchEvent(new Event("bycoda:server-inventory")));
    // The failed refresh keeps the last data and raises one `role="alert"` notice; scope to it by its text.
    const alert = page.getByRole("alert").filter({ hasText: "Showing last loaded data" });
    await expect(alert).toHaveCount(1);
    await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
    await expect(inventory.locator("[data-server-row]")).toHaveCount(35);
    await expect(inventory.getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
    await alert.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/servers-${theme}-refresh-error.png` });
  });
}

test("saved SSH command previews its target and copies without terminal input or startup execution", async ({
  page,
  context,
  browserName,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 780 });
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
  await page.goto("/tests/browser/terminal/servers.html");
  await page.getByRole("list", { name: "Servers" }).getByRole("button").first().click();
  await page
    .getByRole("tablist", { name: "Server tools" })
    .getByRole("tab", { name: "Automation", exact: true })
    .click();
  const dialog = page.getByRole("region", { name: "Saved SSH commands", exact: true });
  await expect(dialog).toContainText("Target: Server 00");
  await dialog
    .getByRole("textbox", { name: "Name (optional)", exact: true })
    .fill("Inspect directory");
  await dialog.getByRole("textbox", { name: "Command preview", exact: true }).fill("pwd");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("list", { name: "Saved commands" })).toContainText(
    "Inspect directory",
  );
  await expect(
    dialog.getByRole("button", { name: "Insert into terminal", exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Copy command", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("pwd");
  expect(
    await page.evaluate(() =>
      (window as unknown as { serversFixtureCalls: string[] }).serversFixtureCalls.some(
        (command) => command === "pty_write" || command === "ssh_terminal_spawn",
      ),
    ),
  ).toBe(false);
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/saved-command-390.png` });
});

test("saves and reopens a command from a saved SSH tab without a verified shell prompt", async ({
  page,
}) => {
  await page.goto("/tests/browser/terminal/servers.html?terminalWorkspace=1");
  await page
    .getByRole("list", { name: "Servers" })
    .getByRole("button", { name: /^Server 03/ })
    .dblclick();
  await page.getByRole("button", { name: "Save command", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save command", exact: true });
  await expect(dialog).toContainText("Target: Server 03");
  const command = dialog.getByRole("textbox", { name: "Command preview", exact: true });
  await expect(command).toHaveValue("");
  await dialog
    .getByRole("textbox", { name: "Name (optional)", exact: true })
    .fill("Inspect directory");
  await command.fill("pwd");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Insert into terminal", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as unknown as { serversFixtureCalls: string[] }).serversFixtureCalls.includes(
        "ssh_terminal_suggestions_request",
      ),
    ),
  ).toBe(false);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Saved commands", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "Saved SSH commands", exact: true });
  await manager.getByRole("button", { name: /^Inspect directory/ }).click();
  await expect(manager.getByRole("textbox", { name: "Command preview", exact: true })).toHaveValue(
    "pwd",
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as { serversFixtureCalls: string[] }).serversFixtureCalls.some(
        (operation) => operation === "pty_write" || operation === "ssh_terminal_command_insert",
      ),
    ),
  ).toBe(false);
});

for (const theme of ["light", "dark"]) {
  for (const width of [800, 1280]) {
    test(`saved SSH command dialog ${theme} ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace=1&theme=${theme}`);
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^Server 03/ })
        .dblclick();
      await page.getByRole("button", { name: "Save command", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Save command", exact: true });
      await dialog
        .getByRole("textbox", { name: "Name (optional)", exact: true })
        .fill("Inspect directory");
      await dialog.getByRole("textbox", { name: "Command preview", exact: true }).fill("pwd");
      await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeInViewport();
      const folder = "temp/verification/servers-agent/saved-commands";
      await mkdir(folder, { recursive: true });
      await page.screenshot({ path: `${folder}/${theme}-${width}.png` });
    });
  }
}

for (const theme of ["light", "dark"]) {
  for (const width of [800, 1280]) {
    test(`Servers Ask AI live activity and selection ${theme} ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/terminal/servers.html?terminalWorkspace=1&agentFixture=1&theme=${theme}`,
      );
      await page
        .getByRole("list", { name: "Servers" })
        .getByRole("button", { name: /^Server 03/ })
        .dblclick();
      const header = page.locator("[data-server-terminal-session]");
      const actions = page.locator("[data-server-terminal-actions]:visible");
      const ask = actions.getByRole("button", { name: "Ask AI", exact: true });
      const find = actions.getByRole("button", { name: "Find in terminal", exact: true });
      const more = actions.getByRole("button", { name: "Terminal pane actions", exact: true });
      await expect(ask).toBeVisible();
      await expect(find).toBeInViewport();
      await expect(more).toBeInViewport();
      const directory = "temp/verification/server-session-chat";
      await mkdir(directory, { recursive: true });
      await more.click();
      await expect(
        page.getByRole("menuitem", { name: "Saved commands", exact: true }),
      ).toBeInViewport();
      await page.screenshot({ path: `${directory}/menu-${theme}-${width}.png` });
      await page.keyboard.press("Escape");
      await ask.click();
      // With a single project the pane opens straight away; no project picker is needed.
      const pane = page.getByRole("region", { name: "Ask AI" });
      await expect(pane.getByText("Check whether the server is ready.")).toBeVisible();
      await expect(pane.locator("[data-session-composer]")).toBeVisible();
      await expect(pane.getByText("SSH command activity")).toHaveCount(0);
      await page.evaluate(() => {
        const fixture = window as unknown as { serversFixtureAgentOutput(text: string): void };
        fixture.serversFixtureAgentOutput("Connecting…");
      });
      const command = pane.locator(
        "summary[aria-label^='Show output for'][aria-label*=\"printf 'ready'\"]",
      );
      await command.click();
      const commandRow = pane.locator(".transcript-tool-row").filter({ hasText: "printf 'ready'" });
      await expect(commandRow).toBeVisible();
      await expect(commandRow).toContainText("Running");
      await expect(pane.getByText("Connecting…", { exact: true })).toBeVisible();
      await page.screenshot({ path: `${directory}/running-${theme}-${width}.png` });
      await page.evaluate(() => {
        const fixture = window as unknown as { serversFixtureAgentOutput(text: string): void };
        fixture.serversFixtureAgentOutput("ready");
      });
      await expect(pane.getByText("ready", { exact: true })).toBeVisible();
      await expect(commandRow).not.toContainText("Running");
      const terminal = header.locator(".xterm-screen");
      const [terminalBounds, paneBounds] = await Promise.all([
        terminal.boundingBox(),
        pane.boundingBox(),
      ]);
      expect(paneBounds!.x).toBeGreaterThan(terminalBounds!.x);
      const sash = page.getByRole("separator", { name: "Resize panel" });
      await sash.focus();
      await sash.press("ArrowLeft");
      await expect
        .poll(async () => (await pane.boundingBox())!.width)
        .toBeGreaterThan(paneBounds!.width);
      const edge = (await sash.boundingBox())!;
      await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
      await page.mouse.down();
      await page.mouse.move(edge.x + 32, edge.y + edge.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect
        .poll(async () => (await pane.boundingBox())!.width)
        .toBeLessThan(paneBounds!.width);
      const [askBounds, findBounds, moreBounds] = await Promise.all([
        ask.boundingBox(),
        find.boundingBox(),
        more.boundingBox(),
      ]);
      expect(Math.abs(askBounds!.y - findBounds!.y)).toBeLessThan(5);
      expect(Math.abs(findBounds!.y - moreBounds!.y)).toBeLessThan(5);
      await page.evaluate(() => {
        const fixture = window as unknown as {
          serversFixtureRequests: Array<{ command: string; input: { id: string } }>;
          serversFixtureTerminalOutput(id: string, text: string): void;
        };
        const { input } = fixture.serversFixtureRequests.find(
          ({ command }) => command === "ssh_terminal_spawn",
        )!;
        fixture.serversFixtureTerminalOutput(input.id, "\x1b[2J\x1b[Hprivate log");
      });
      await page.screenshot({ path: `${directory}/ask-ai-${theme}-${width}.png` });
      const selectExcerpt = () =>
        page.evaluate(() =>
          (
            window as unknown as { serversFixtureSelectAgentText(): void }
          ).serversFixtureSelectAgentText(),
        );
      await selectExcerpt();
      await expect(page.getByRole("button", { name: "Send to Host", exact: true })).toBeVisible();
      await page.screenshot({ path: `${directory}/selection-${theme}-${width}.png` });
      await page.getByRole("button", { name: "Send to agent", exact: true }).click();
      const selections = await page.evaluate(
        () =>
          (
            window as unknown as {
              serversFixtureSharedSelections: Array<{ sessionId: string; text: string }>;
            }
          ).serversFixtureSharedSelections,
      );
      expect(selections).toEqual([{ sessionId: "agent-fixture-3", text: "private log" }]);
      await expect(pane.locator("[data-session-composer]")).toContainText("private log");
      await selectExcerpt();
      await page.getByRole("button", { name: "Send to Host", exact: true }).click();
      const sends = await page.evaluate(
        () =>
          (
            window as unknown as {
              serversFixtureHostSelections: Array<{ sessionId: string; cwd: string; text: string }>;
            }
          ).serversFixtureHostSelections,
      );
      expect(sends).toEqual([
        { sessionId: "agent-fixture-3", cwd: "/fixture", text: "private log" },
      ]);
      await selectExcerpt();
      await page
        .locator("[data-selection-menu]")
        .getByRole("button", { name: "Save command", exact: true })
        .click();
      const save = page.getByRole("dialog", { name: "Save command" });
      await expect(save.getByRole("textbox", { name: "Command preview" })).toHaveValue(
        "private log",
      );
      await expect(save.getByRole("textbox", { name: "Name" })).toHaveValue("");
      await page.screenshot({ path: `${directory}/save-command-${theme}-${width}.png` });
      await save.getByRole("button", { name: "Save", exact: true }).click();
      await expect(save.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await selectExcerpt();
      await page
        .locator("[data-selection-menu]")
        .getByRole("button", { name: "Save command", exact: true })
        .click();
      await expect(page.getByText("Command already saved.", { exact: true })).toBeVisible();
      await expect(save).toHaveCount(0);
      await pane.getByRole("button", { name: "Close", exact: true }).click();
      await expect(pane).toHaveCount(0);
      await expect(terminal).toBeVisible();
      await selectExcerpt();
      await more.click();
      await page
        .getByRole("menuitem", { name: "Send to agent", exact: true })
        .filter({ visible: true })
        .click();
      await expect(pane).toBeVisible();
    });
  }
}

test("pastes local clipboard text into the active SSH terminal with both gestures", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Requires Chromium clipboard permissions");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/tests/browser/terminal/servers.html?terminalWorkspace=1");
  await pickAddMenuItem(page, "Quick connect");
  const dialog = page.getByRole("dialog", { name: "Quick connect", exact: true });
  await dialog
    .getByRole("textbox", { name: "Hostname", exact: true })
    .fill("paste.example.invalid");
  await dialog.getByRole("textbox", { name: "SSH user", exact: true }).fill("fixture");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  const terminal = page.locator(".xterm-helper-textarea");
  await page.locator(".xterm-screen").click();
  await expect(terminal).toBeFocused();
  const clipboardWrites = () =>
    page.evaluate(() => {
      const { serversFixtureRequests } = window as unknown as {
        serversFixtureRequests: { command: string; input: { id: string; data: string } }[];
      };
      const connection = serversFixtureRequests.find(
        ({ command }) => command === "ssh_terminal_quick_spawn",
      );
      return serversFixtureRequests
        .filter(
          ({ command, input }) => command === "pty_write" && input.id === connection?.input.id,
        )
        .map(({ input }) => input.data);
    });
  await page.evaluate(() => navigator.clipboard.writeText("ssh shift insert"));
  await terminal.press("Shift+Insert");
  await expect.poll(clipboardWrites).toEqual(["ssh shift insert"]);
  await page.evaluate(() => navigator.clipboard.writeText("ssh right click"));
  await page.locator(".xterm-screen").click({ button: "right" });
  await expect.poll(clipboardWrites).toEqual(["ssh shift insert", "ssh right click"]);
});

test("quick connect is explicit, leaves inventory unsaved and keeps the raw tab on inventory return", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 780 });
  await page.goto("/tests/browser/terminal/servers.html?terminalWorkspace=1");
  const calls = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            serversFixtureRequests: { command: string; input: Record<string, unknown> }[];
          }
        ).serversFixtureRequests,
    );
  expect((await calls()).some((item) => item.command.startsWith("ssh_terminal"))).toBe(false);
  await pickAddMenuItem(page, "Quick connect");
  const dialog = page.getByRole("dialog", { name: "Quick connect", exact: true });
  await dialog
    .getByRole("textbox", { name: "Hostname", exact: true })
    .fill("quick.example.invalid");
  await dialog.getByRole("textbox", { name: "SSH user", exact: true }).fill("alice");
  // The endpoint preview is the Name field's placeholder.
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveAttribute(
    "placeholder",
    "alice@quick.example.invalid:22",
  );
  expect((await calls()).some((item) => item.command.startsWith("ssh_terminal"))).toBe(false);
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("tab", { name: /^alice@quick\.example\.invalid:22/ })).toBeVisible();
  await expect
    .poll(
      async () => (await calls()).filter((item) => item.command.startsWith("ssh_terminal")).length,
    )
    .toBe(1);
  expect((await calls()).some((item) => item.command === "server_ssh_save")).toBe(false);
  await page.getByRole("button", { name: "Servers", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "Servers" }).locator("[data-server-row]"),
  ).toHaveCount(35);
  expect((await calls()).some((item) => item.command === "pty_kill")).toBe(false);
  // Raw-tab survival on Bash integration is asserted in the provider lifecycle test;
  // this real xterm fixture has no remote integration capability response.
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/quick-connect-returned-inventory.png` });
});

test("SSH config duplicate choice opens the existing record without importing over it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 780 });
  await page.goto("/tests/browser/terminal/servers.html?sshFixture=1");
  await page
    .getByRole("list", { name: "Servers" })
    .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
    .click();
  await page
    .getByRole("tablist", { name: "Server tools" })
    .getByRole("tab", { name: "Organization", exact: true })
    .click();
  await page
    .getByRole("region", { name: "Server details" })
    .getByRole("button", { name: "SSH settings", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "SSH settings", exact: true });
  await dialog.getByRole("tab", { name: "Import SSH config", exact: true }).click();
  await dialog
    .getByRole("textbox", { name: "SSH config", exact: true })
    .fill("Host imported\n HostName duplicate.example.invalid\n User fixture");

  await expect(dialog).toContainText("Existing SSH target");
  await expect(dialog.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Skip", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Open existing", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Server details" }).getByText("Existing SSH target").first(),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { serversFixtureCalls: string[] }).serversFixtureCalls.includes(
        "server_ssh_save",
      ),
    ),
  ).toBe(false);
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/config-duplicate-existing-editor.png` });
});

for (const theme of ["light", "dark"])
  test(`narrow new SSH forms visual review ${theme} 390px`, async ({ page }) => {
    const folder = "temp/verification/2026-10-18-termius-personal/frontend-final/narrow-visual";
    await mkdir(folder, { recursive: true });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace=1&theme=${theme}`);
    await pickAddMenuItem(page, "Quick connect");
    const quick = page.getByRole("dialog", { name: "Quick connect", exact: true });
    await quick
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Production deployment connection with a deliberately long name");
    const address = "application.production.example.invalid";
    await quick.getByRole("textbox", { name: "Hostname", exact: true }).fill(address);
    await quick.getByRole("textbox", { name: "SSH user", exact: true }).fill("deployment");
    await openAdvancedSshSettings(quick);
    await quick.locator("summary").filter({ hasText: "Use a key file path" }).click();
    await quick
      .getByRole("textbox", { name: "Identity file", exact: true })
      .fill("C:/Users/fixture/ssh/production-deployment-identity-ed25519");
    await quick
      .getByRole("textbox", { name: "Jump host", exact: true })
      .fill("operations@bastion.production.example.invalid:2222");
    await expect(quick.getByRole("textbox", { name: "Name", exact: true })).toHaveAttribute(
      "placeholder",
      `deployment@${address}:22`,
    );
    await expect(quick.getByRole("textbox", { name: "Jump host", exact: true })).toHaveValue(
      "operations@bastion.production.example.invalid:2222",
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `${folder}/quick-${theme}-390-preview.png` });
    await quick.getByRole("textbox", { name: "Hostname", exact: true }).fill("-invalid-host");
    await quick.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(quick.getByRole("alert")).toHaveText("Enter a valid SSH endpoint.");
    await expect(quick.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
    await page.screenshot({ path: `${folder}/quick-${theme}-390-error.png` });
    await quick.getByRole("textbox", { name: "Hostname", exact: true }).fill(address);
    await quick.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(
      page.getByRole("tab", {
        name: /^Production deployment connection with a deliberately long name/,
      }),
    ).toBeVisible();
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture=1&longLabels=1&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Organization", exact: true })
      .click();
    await page
      .getByRole("region", { name: "Server details" })
      .getByRole("button", { name: "SSH settings", exact: true })
      .click();
    const config = page.getByRole("dialog", { name: "SSH settings", exact: true });
    await config.getByRole("tab", { name: "Import SSH config", exact: true }).click();
    await config
      .getByRole("textbox", { name: "SSH config", exact: true })
      .fill("Host imported\n HostName duplicate.example.invalid\n User fixture");

    await expect(config.getByRole("button", { name: "Open existing", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `${folder}/duplicate-${theme}-390-choices.png` });
  });

test("certificate and ordered jump chain edit retains canonical ID and previews an existing import", async ({
  page,
}) => {
  const folder = "temp/verification/2026-10-18-termius-personal/remaining-wave1-ui/browser";
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/terminal/servers.html?sshFixture=1&chainCertificate=1");
  await page
    .getByRole("list", { name: "Servers" })
    .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
    .click();
  await page
    .getByRole("region", { name: "Server details" })
    .getByRole("button", { name: "Server actions", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
  await openAdvancedSshSettings(editor);
  await expect(editor.getByRole("textbox", { name: "Jump host", exact: true })).toHaveValue(
    "legacy@first.example.invalid:22",
  );
  await editor
    .getByRole("textbox", { name: "Public SSH certificate file", exact: true })
    .fill("C:/keys/public-user-certificate");
  expect(
    await page.evaluate(
      () =>
        (window as any).serversFixtureRequests.filter(
          (entry: any) => entry.command === "ssh_certificate_inspect",
        ).length,
    ),
  ).toBe(0);
  await editor.getByRole("button", { name: "Inspect certificate", exact: true }).click();
  await editor.locator("summary").filter({ hasText: "Certificate details" }).click();
  await expect(editor.getByText("SHA256:FixturePublicKey", { exact: true })).toBeVisible();
  await expect(editor.getByText("fixture-user", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Add jump host", exact: true }).click();
  await editor
    .getByRole("textbox", { name: "Jump host 2", exact: true })
    .fill("operator@second.example.invalid:2222");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await editor
    .getByRole("textbox", { name: "Public SSH certificate file", exact: true })
    .scrollIntoViewIfNeeded();
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: `${folder}/certificate-two-hop-editor-390.png` });
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(
    () =>
      (
        window as unknown as {
          serversFixtureRequests: { command: string; input: Record<string, unknown> }[];
        }
      ).serversFixtureRequests.find((record) => record.command === "server_ssh_save")!.input,
  );
  expect(saved.id).toBe("ssh-duplicate");
  expect(saved.endpoint).toMatchObject({
    certificateFile: "C:/keys/public-user-certificate",
    jumpHosts: ["legacy@first.example.invalid:22", "operator@second.example.invalid:2222"],
  });
  expect((saved.endpoint as Record<string, unknown>).jumpHost).toBeUndefined();
  await page
    .getByRole("tablist", { name: "Server tools" })
    .getByRole("tab", { name: "Organization", exact: true })
    .click();
  await page
    .getByRole("region", { name: "Server details" })
    .getByRole("button", { name: "SSH settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "SSH settings", exact: true });
  await settings.getByRole("tab", { name: "Import SSH config", exact: true }).click();
  await settings
    .getByRole("textbox", { name: "SSH config", exact: true })
    .fill(
      "Host imported\n CertificateFile C:/keys/public-user-certificate\n ProxyJump legacy@first.example.invalid:22,operator@second.example.invalid:2222",
    );

  await expect(settings).toContainText(
    "Public SSH certificate file: C:/keys/public-user-certificate",
  );
  await expect(settings).toContainText(
    "legacy@first.example.invalid:22 → operator@second.example.invalid:2222",
  );
  await expect(settings.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Open existing", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `${folder}/certificate-two-hop-existing-import-390.png` });
});
for (const theme of ["light", "dark"]) {
  test(`PowerShell suggestions opens a separate explicit tab ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/terminal/servers.html?terminalWorkspace=1&theme=${theme}`);
    await pickAddMenuItem(page, "Quick connect");
    const dialog = page.getByRole("dialog", { name: "Quick connect", exact: true });
    await dialog
      .getByRole("textbox", { name: "Hostname", exact: true })
      .fill("windows.example.invalid");
    await dialog.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "About shell suggestions", exact: true }).click();
    await expect(page.getByText(/Custom profile bindings are not loaded/)).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
    const option = page.getByRole("menuitem", { name: /PowerShell suggestions/ });
    await expect(option).toBeVisible();
    const folder = "temp/verification/2026-10-18-termius-goal/powershell-browser";
    await mkdir(folder, { recursive: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `${folder}/${theme}-390-mode-review.png` });
    await option.click();
    // The explicit PowerShell mode opens a second tab for the same target (the mode shows as an icon, not in the name).
    await expect(
      page.getByRole("tab", { name: "windows.example.invalid:22", exact: true }),
    ).toHaveCount(2);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as any).serversFixtureRequests.filter(
              (r: any) => r.command === "ssh_terminal_quick_spawn",
            ).length,
        ),
      )
      .toBe(2);
    const calls = await page.evaluate(
      () =>
        (window as any).serversFixtureRequests as {
          command: string;
          input: Record<string, unknown>;
        }[],
    );
    expect(
      calls
        .filter((r) => r.command === "ssh_terminal_quick_spawn")
        .map((r) => r.input.shellIntegration),
    ).toEqual(["auto", "powershell"]);
    expect(calls.some((r) => r.command === "pty_write" || r.command === "pty_kill")).toBe(false);
  });

  test(`SOCKS5 saves without starting and preserves local draft at 390px ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/terminal/servers.html?forwardFixture=1&theme=${theme}`);
    await page.locator("summary").filter({ hasText: "Port forwarding" }).click();
    await page.locator("summary").filter({ hasText: "Add forwarding rule" }).click();
    await page
      .getByRole("textbox", { name: "Destination host", exact: true })
      .fill("database.example.invalid");
    await page.getByRole("spinbutton", { name: "Destination port", exact: true }).fill("5432");
    const socks = page.getByRole("radio", { name: "SOCKS5", exact: true });
    await page.locator("label").filter({ has: socks }).click();
    await expect(socks).toBeChecked();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Development proxy");
    await page.getByRole("spinbutton", { name: "Local port", exact: true }).fill("1080");
    await page.getByRole("button", { name: "Save rule", exact: true }).click();
    await expect(page.getByText("Development proxy", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as any).serversFixtureRequests.filter(
            (r: any) => r.command === "ssh_forward_start",
          ).length,
      ),
    ).toBe(0);
    const local = page.getByRole("radio", { name: "Local", exact: true });
    await page.locator("label").filter({ has: local }).click();
    await expect(local).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Destination host", exact: true })).toHaveValue(
      "database.example.invalid",
    );
    await expect(
      page.getByRole("spinbutton", { name: "Destination port", exact: true }),
    ).toHaveValue("5432");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(page.getByText("Running", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as any).serversFixtureRequests.find((r: any) => r.command === "ssh_forward_start")
            .input,
      ),
    ).toMatchObject({
      connectionId: "ssh-duplicate",
      kind: "dynamic",
      localPort: 1080,
      targetHost: "",
      targetPort: 0,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const folder = "temp/verification/2026-10-18-termius-goal/forward-restore-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/socks5-${theme}-390.png` });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  });

  test(`cold SSH restore waits for explicit Connect at 390px ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture=1&terminalWorkspace=1&serverRestoreFixture=1&theme=${theme}`,
    );
    await expect(page.getByRole("switch", { name: "Remember saved SSH tabs" })).toBeChecked();
    const preview = page.getByRole("region", { name: "Saved SSH tabs", exact: true });
    // With no active terminal, the shared section disclosure exposes the saved
    // preview directly. Only an explicit Connect may start its fresh shell.
    await expect(preview.getByRole("button", { name: /^Saved SSH tabs \d+$/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(
      preview.getByText("fixture@duplicate.example.invalid:22", { exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as any).serversFixtureRequests.filter(
            (r: any) => r.command === "ssh_terminal_spawn" || r.command === "pty_write",
          ).length,
      ),
    ).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const folder = "temp/verification/2026-10-18-termius-goal/forward-restore-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/restore-${theme}-390.png` });
    await preview.getByRole("button", { name: "Connect", exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as any).serversFixtureRequests.filter(
              (r: any) => r.command === "ssh_terminal_spawn",
            ).length,
        ),
      )
      .toBe(1);
    const input = await page.evaluate(
      () =>
        (window as any).serversFixtureRequests.find((r: any) => r.command === "ssh_terminal_spawn")
          .input,
    );
    expect(input.connectionId).toBe("ssh-duplicate");
    expect(input.id).not.toBe("old-ui-reference");
    expect(input.shellIntegration).toBe("auto");
    expect(
      await page.evaluate(
        () =>
          (window as any).serversFixtureRequests.filter((r: any) => r.command === "pty_write")
            .length,
      ),
    ).toBe(0);
  });
}

for (const theme of ["light", "dark"]) {
  test(`Automatic remote suggestions insert one line without running it ${theme} 390px`, async ({
    page,
  }) => {
    // The terminal may take up to 30 s to attach on a cold WebKit runner; the steps need room after it.
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/tests/browser/terminal/servers.html?autocompleteFixture&theme=${theme}`);
    const input = page.locator(".xterm-helper-textarea");
    await expect(input).toBeAttached({ timeout: 30_000 });
    const emit = async (status: string, promptReady: boolean) =>
      page.evaluate(
        ({ status, promptReady }) => {
          (window as any).serversFixtureEmit("ssh-shell-state", {
            id: "autocomplete-fixture",
            status,
            promptReady,
            shell: "bash",
            user: "fixture",
            host: "remote.example.invalid",
          });
        },
        { status, promptReady },
      );
    const requests = () =>
      page.evaluate(
        () =>
          (window as any).serversFixtureRequests as {
            command: string;
            input: Record<string, unknown>;
          }[],
      );
    const count = async () =>
      (await requests()).filter((r) => r.command === "ssh_terminal_suggestions_request").length;
    const catalog = async (kind: "history" | "commands", suggestions: string[]) =>
      page.evaluate(
        ({ kind, suggestions }) => {
          (window as any).serversFixtureEmit("ssh-shell-state", {
            id: "autocomplete-fixture",
            status: "catalog",
            catalog: kind,
            promptReady: true,
            shell: "bash",
            user: "fixture",
            host: "remote.example.invalid",
            suggestions,
          });
        },
        { kind, suggestions },
      );
    const writes = async () =>
      (await requests()).filter((r) => r.command === "pty_write").map((r) => r.input.data);
    const accepts = async () =>
      (await requests()).filter((r) => r.command === "ssh_terminal_catalog_accept");
    // Pane tools appear on pointer hover (not terminal focus, and not right after typing).
    await page.locator(".bycoda-terminal").first().hover();
    await page.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
    await page.locator("summary").filter({ hasText: "Suggestion settings" }).click();
    const automatic = page.getByRole("switch", { name: "Show suggestions while typing" });
    await expect(automatic).toHaveAttribute("aria-checked", "true");
    await automatic.click();
    await page.keyboard.press("Escape");
    // The shell issues its candidates once, at the prompt; typing never asks it again.
    await emit("ready", true);
    await catalog("history", []);
    await catalog("commands", ["docker"]);
    await input.focus();
    await page.keyboard.type("doc");
    const preview = page.getByLabel("Remote suggestion preview", { exact: true });
    await page.waitForTimeout(350);
    await expect(preview).toBeHidden();
    await page.locator(".bycoda-terminal").first().hover();
    await page.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
    await page.locator("summary").filter({ hasText: "Suggestion settings" }).click();
    await automatic.click();
    await page.keyboard.press("Escape");
    await input.focus();
    for (let index = 0; index < 3; index++) await page.keyboard.press("Backspace");
    await page.keyboard.type("doc");
    await expect(preview).toBeVisible();
    await expect(
      page.locator('.xterm-screen [aria-hidden="true"]').filter({ hasText: "ker" }),
    ).toBeVisible();
    await expect(preview.getByRole("option", { name: "docker", exact: true })).toBeVisible();
    await expect(input).toBeFocused();
    // Every keystroke reached the shell as itself; no suggestion chord was written.
    expect(await count()).toBe(0);
    expect(await writes()).toEqual(["d", "o", "c", "\x7f", "\x7f", "\x7f", "d", "o", "c"]);
    const beforeNavigationWrites = (await writes()).length;
    for (const key of ["ArrowUp", "ArrowDown", "Tab", "Enter", "Control+r"])
      await page.keyboard.press(key);
    await expect(input).toBeFocused();
    await expect
      .poll(async () => (await writes()).slice(beforeNavigationWrites))
      .toEqual(["\u001b[A", "\u001b[B", "\t", "\r", "\u0012"]);
    expect(await accepts()).toHaveLength(0);
    await expect(preview).toBeHidden();
    await page.keyboard.type("doc");
    await expect(preview).toBeVisible();
    const beforeAccept = (await writes()).length;
    await preview.getByRole("option", { name: "docker", exact: true }).click();
    await expect.poll(async () => (await accepts()).length).toBe(1);
    expect((await accepts())[0].input).toEqual({
      id: "autocomplete-fixture",
      prefix: "doc",
      value: "docker",
    });
    expect(await writes()).toHaveLength(beforeAccept);
    await expect(input).toBeFocused();
    expect(await count()).toBe(0);
    // Explicit selection opens from the prompt catalog: no request chord reaches the shell.
    await page.keyboard.press("Control+Space");
    await expect(page.getByLabel("Remote suggestion selection", { exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
    const explicit = await count();
    expect(explicit).toBe(0);
    // A busy or echo-off shell revokes the list until its next verified prompt.
    await emit("unavailable", false);
    for (let index = 0; index < 3; index++) await page.keyboard.press("Backspace");
    await page.waitForTimeout(350);
    await expect(preview).toBeHidden();
    await emit("ready", true);
    await page.keyboard.type("k");
    await expect(preview).toBeVisible();
    await input.dispatchEvent("compositionstart", { data: "日" });
    await expect(preview).toBeHidden();
    await input.dispatchEvent("compositionend", { data: "日" });
    await page.keyboard.press("Backspace");
    await expect(preview).toBeVisible();
    expect(await count()).toBe(explicit);
    const folder = "temp/verification/2026-10-21-ssh-reliability/autocomplete-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-passive.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.evaluate(() =>
      (window as any).serversFixtureEmit("pty-data", {
        id: "autocomplete-fixture",
        data: btoa("\u001b[?1049h"),
      }),
    );
    await expect(preview).toBeHidden();
    await page.keyboard.type("topkeys");
    await page.waitForTimeout(350);
    expect(await count()).toBe(explicit);
  });
}

for (const theme of ["light", "dark"]) {
  test(`Per-hop SSH editor preserves independent drafts ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&chainCertificate&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await page
      .getByRole("region", { name: "Server details" })
      .getByRole("button", { name: "Server actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
    await openAdvancedSshSettings(editor);
    const toggle = editor.getByRole("switch", { name: "Per-hop SSH policy", exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(
      editor.getByRole("textbox", { name: "Jump host 1: Hostname", exact: true }),
    ).toHaveValue("");
    await editor
      .getByRole("textbox", { name: "Jump host 1: Hostname", exact: true })
      .fill("first.example.invalid");
    await editor.getByRole("textbox", { name: "Jump host 1: User", exact: true }).fill("operator");
    await editor.getByRole("textbox", { name: "Jump host 1: Port", exact: true }).fill("2222");
    await editor
      .locator("summary")
      .filter({ hasText: "Hop identity and trust references" })
      .click();
    await editor
      .getByRole("region", { name: "Per-hop SSH policy", exact: true })
      .locator("summary")
      .filter({ hasText: "Use a key file path" })
      .first()
      .click();
    await editor
      .getByRole("textbox", { name: "Jump host 1: Identity file", exact: true })
      .fill("~/keys/first hop key");
    await editor
      .getByRole("textbox", { name: "Jump host 1: Certificate file", exact: true })
      .fill("~/keys/first hop certificate.pub");
    await editor
      .getByRole("textbox", { name: "Jump host 1: Known hosts file", exact: true })
      .fill("~/trust/first hop known hosts");
    await toggle.click();
    await expect(editor.getByRole("textbox", { name: "Jump host", exact: true })).toHaveValue(
      "legacy@first.example.invalid:22",
    );
    await toggle.click();
    await expect(
      editor.getByRole("textbox", { name: "Jump host 1: Hostname", exact: true }),
    ).toHaveValue("first.example.invalid");
    await editor
      .locator("summary")
      .filter({ hasText: "Hop identity and trust references" })
      .click();
    await editor
      .getByRole("region", { name: "Per-hop SSH policy", exact: true })
      .locator("details:not([open]) > summary")
      .filter({ hasText: "Use a key file path" })
      .first()
      .click();
    await expect(
      editor.getByRole("textbox", { name: "Jump host 1: Identity file", exact: true }),
    ).toHaveValue("~/keys/first hop key");
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/jump-policy-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-editor.png` });
    expect(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const saved = await page.evaluate(
      () =>
        (window as any).serversFixtureRequests.find((r: any) => r.command === "server_ssh_save")
          .input,
    );
    expect(saved.id).toBe("ssh-duplicate");
    expect(saved.endpoint.jumpPolicies).toEqual([
      {
        host: "first.example.invalid",
        user: "operator",
        port: 2222,
        identityFile: "~/keys/first hop key",
        certificateFile: "~/keys/first hop certificate.pub",
        knownHostsFile: "~/trust/first hop known hosts",
      },
    ]);
    expect(saved.endpoint.jumpHost).toBeUndefined();
    expect(saved.endpoint.jumpHosts).toBeUndefined();
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some(
          (r: any) =>
            r.command === "ssh_terminal_spawn" || r.command === "ssh_terminal_quick_spawn",
        ),
      ),
    ).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  test(`Agent forwarding explicit review and ephemeral launch ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&terminalWorkspace&agentReviewFixture&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    const nativeRequests = () =>
      page.evaluate(
        () =>
          (window as any).serversFixtureRequests as {
            command: string;
            input: Record<string, unknown>;
          }[],
      );
    expect((await nativeRequests()).some((r) => r.command === "ssh_agent_forwarding_review")).toBe(
      false,
    );
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Organization", exact: true })
      .click();
    await page.getByRole("button", { name: "Forward SSH agent", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Forward SSH agent", exact: true });
    await expect(modal).toContainText("fixture@duplicate.example.invalid:22");
    await expect(modal).toContainText("remote target can use identities from your SSH agent");
    const approve = modal.getByRole("button", { name: "Approve and connect", exact: true });
    await expect(approve).toBeEnabled();
    expect((await nativeRequests()).some((r) => r.command === "ssh_terminal_spawn")).toBe(false);
    // A changed target drops the old review and the dialog asks for a fresh one on its own.
    await page.evaluate(() => (window as any).serversFixtureAgentTarget());
    await expect(modal).toContainText("fixture@changed.example.invalid:22");
    await expect(approve).toBeEnabled();
    await expect
      .poll(
        async () =>
          (await nativeRequests()).filter((r) => r.command === "ssh_agent_forwarding_review")
            .length,
      )
      .toBe(2);
    await page.evaluate(() => (window as any).serversFixtureAgentMode("expired"));
    await page.evaluate(() => (window as any).serversFixtureAgentTarget("expired.example.invalid"));
    await expect(approve).toBeDisabled();
    await expectErrorDetail(page, "unavailable", modal.getByRole("alert"));
    await page.evaluate(() => (window as any).serversFixtureAgentMode("error"));
    await modal.getByRole("button", { name: "Retry", exact: true }).click();
    await expectErrorDetail(page, "Synthetic agent unavailable", modal.getByRole("alert"));
    await page.evaluate(() => (window as any).serversFixtureAgentMode("ready"));
    await modal.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(approve).toBeEnabled();
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/agent-review-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-review.png` });
    expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await approve.click();
    await expect(modal).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await nativeRequests()).filter((r) => r.command === "ssh_terminal_spawn").length,
      )
      .toBe(1);
    const spawn = (await nativeRequests()).find((r) => r.command === "ssh_terminal_spawn")!.input;
    expect(spawn.connectionId).toBe("ssh-duplicate");
    expect(spawn.agentForwardingReviewId).toMatch(/^synthetic-agent-review-/);
    expect(spawn.shellIntegration).toBe("auto");
    expect(
      (await nativeRequests()).some(
        (r) => r.command === "server_ssh_save" || r.command === "pty_write",
      ),
    ).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  test(`HTTP CONNECT profile roundtrip and route conflict ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&httpProxyFixture&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await expect(
      page.getByText("HTTP CONNECT: proxy.example.invalid:8080", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("region", { name: "Server details" })
      .getByRole("button", { name: "Server actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
    await expect(
      page
        .getByRole("region", { name: "Server details" })
        .getByText("HTTP CONNECT: proxy.example.invalid:8080", { exact: true }),
    ).toBeVisible();
    // The proxy fields sit in the Advanced section, which opens by default for a server with a proxy.
    const enabled = editor.getByRole("switch", { name: "HTTP CONNECT upstream", exact: true });
    await expect(enabled).toBeChecked();
    await expect(editor.getByRole("textbox", { name: "Proxy host", exact: true })).toHaveValue(
      "proxy.example.invalid",
    );
    await expect(editor.getByRole("textbox", { name: "Proxy port", exact: true })).toHaveValue(
      "8080",
    );
    await editor
      .getByRole("textbox", { name: "Proxy host", exact: true })
      .fill("edited-proxy.example.invalid");
    await editor.getByRole("textbox", { name: "Proxy port", exact: true }).fill("3128");
    await enabled.click();
    await expect(editor.getByRole("textbox", { name: "Proxy host", exact: true })).toHaveCount(0);
    await enabled.click();
    await expect(editor.getByRole("textbox", { name: "Proxy host", exact: true })).toHaveValue(
      "edited-proxy.example.invalid",
    );
    await openAdvancedSshSettings(editor);
    await editor
      .getByRole("textbox", { name: "Jump host", exact: true })
      .fill("hop.example.invalid");
    await expect(editor.getByRole("status")).toContainText(
      "Choose either an HTTP proxy or a jump chain",
    );
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor.getByRole("alert")).toContainText("valid SSH endpoint");
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some((r: any) => r.command === "server_ssh_save"),
      ),
    ).toBe(false);
    await editor.getByRole("textbox", { name: "Jump host", exact: true }).fill("");
    await editor.getByRole("textbox", { name: "Proxy host", exact: true }).scrollIntoViewIfNeeded();
    await expect(editor).toContainText(
      "Basic credentials require separate approval for each operation.",
    );
    expect(await editor.locator('input[type="password"]').count()).toBe(0);
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/http-proxy-browser";
    await mkdir(folder, { recursive: true });

    expect(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const saved = () =>
      page.evaluate(() =>
        (window as any).serversFixtureRequests
          .filter((r: any) => r.command === "server_ssh_save")
          .map((r: any) => r.input),
      );
    expect((await saved())[0]).toMatchObject({
      id: "ssh-duplicate",
      endpoint: { httpProxy: { host: "edited-proxy.example.invalid", port: 3128 } },
    });
    await page
      .getByRole("region", { name: "Server details" })
      .getByRole("button", { name: "Server actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
    await expect(enabled).toBeChecked();
    await expect(editor.getByRole("textbox", { name: "Proxy port", exact: true })).toHaveValue(
      "3128",
    );
    await page.screenshot({ path: `${folder}/${theme}-390-profile.png` });
    await enabled.click();
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor).toHaveCount(0);
    expect((await saved())[1].endpoint.httpProxy).toBeUndefined();
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some(
          (r: any) =>
            r.command === "ssh_terminal_spawn" || r.command === "ssh_terminal_quick_spawn",
        ),
      ),
    ).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  test(`SSH group inheritance review and CAS ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&groupFixture&terminalWorkspace&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    const nativeRequests = () =>
      page.evaluate(
        () =>
          (window as any).serversFixtureRequests as {
            command: string;
            input: Record<string, unknown>;
          }[],
      );
    const launches = async () =>
      (await nativeRequests()).filter(
        (r) => r.command === "ssh_terminal_spawn" || r.command === "ssh_terminal_quick_spawn",
      );
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Organization", exact: true })
      .click();
    await page.getByRole("button", { name: "SSH group settings", exact: true }).click();
    const modal = page.getByRole("dialog", { name: /^SSH group settings/ });
    const selection = modal.getByRole("button", { name: /^SSH group:/ });
    await expect(selection).toContainText("No inherited group");
    await expect(modal.getByRole("checkbox", { name: "SSH user", exact: true })).not.toBeChecked();
    expect(await launches()).toHaveLength(0);
    expect((await nativeRequests()).some((r) => r.command === "server_ssh_inheritance_set")).toBe(
      false,
    );
    await selection.click();
    await page.getByRole("option", { name: "Personal defaults", exact: true }).click();
    await modal.getByRole("checkbox", { name: "SSH user", exact: true }).check();
    await modal.getByRole("checkbox", { name: "Remote environment", exact: true }).check();
    const apply = modal.getByRole("button", { name: "Apply inheritance", exact: true });
    // The effective configuration previews itself for every selection; Apply waits for that review.
    const effective = modal.getByRole("region", {
      name: "Effective SSH configuration",
      exact: true,
    });
    await expect(effective).toContainText("group-user@duplicate.example.invalid:22");
    await expect(effective).toContainText("Group · Personal defaults · r1");
    await expect(effective).toContainText("Connection");
    await effective.locator("summary").click();
    await expect(effective).toContainText("APP_STAGE=prod");
    await expect(apply).toBeEnabled();
    // Group revision changes after preview: native CAS refuses it; draft stays selected.
    await page.evaluate(() => (window as any).serversFixtureGroupRevision());
    await apply.click();
    await expectErrorDetail(page, "Synthetic configuration changed", modal.getByRole("alert"));
    await expect(modal.getByRole("checkbox", { name: "SSH user", exact: true })).toBeChecked();
    await modal.getByRole("checkbox", { name: "SSH port", exact: true }).check();
    await modal.getByRole("checkbox", { name: "SSH port", exact: true }).uncheck();
    await expect(effective).toContainText("r2");
    await expect(apply).toBeEnabled();
    await effective.locator("summary").click();
    await apply.click();
    await expect(modal.getByRole("status")).toContainText("SSH inheritance updated");
    const record = await page.evaluate(() => (window as any).serversFixtureRecords()[0]);
    expect(record.sshEndpoint).toMatchObject({ user: "fixture", port: 22 });
    expect(record.metadata.group).toBe("Legacy display label");
    expect(record.metadata.sshInheritance).toEqual({
      groupId: "fixture-group",
      fields: ["user"],
      environment: true,
    });
    expect(await launches()).toHaveLength(0);
    // Group edits have their own CAS, do not silently rebind or launch a terminal.
    await modal.getByRole("button", { name: "Edit group", exact: true }).click();
    // While a group is edited the dialog is titled "Group defaults".
    const groupEditor = page.getByRole("dialog", { name: /^Group defaults/ });
    await groupEditor
      .getByRole("textbox", { name: "Group name", exact: true })
      .fill("Edited defaults");
    await groupEditor.getByRole("button", { name: "Save group", exact: true }).click();
    await expectErrorDetail(
      page,
      "Synthetic group revision changed",
      groupEditor.getByRole("alert"),
    );
    await expect(groupEditor.getByRole("textbox", { name: "Group name", exact: true })).toHaveValue(
      "Edited defaults",
    );
    await groupEditor.getByRole("button", { name: "Close editor", exact: true }).click();
    await effective.locator("summary").click();
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/group-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-inheritance.png` });
    expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Connect via SSH", exact: true }).click();
    const connect = page.getByRole("dialog", { name: "Review SSH configuration", exact: true });
    await expect(connect).toContainText("group-user@duplicate.example.invalid:22");
    expect(await launches()).toHaveLength(0);
    await connect.locator("summary").click();
    await expect(connect).toContainText("APP_STAGE");
    await expect(connect).toContainText("prod");
    await page.screenshot({ path: `${folder}/${theme}-390-connect-review.png` });
    await connect.getByRole("button", { name: "Connect", exact: true }).click();
    await expect.poll(async () => (await launches()).length).toBe(1);
    expect((await launches())[0].input.expectedConfigurationDigest).toMatch(/^[a-f0-9]{64}$/);
    expect((await nativeRequests()).some((r) => r.command === "pty_write")).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  test(`SSH runbook explicit review, ambiguous start and cancel ${theme} 390px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&runbookFixture&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    const requests = () =>
      page.evaluate(
        () =>
          (window as any).serversFixtureRequests as {
            command: string;
            input: Record<string, unknown>;
          }[],
      );
    const starts = async () =>
      (await requests()).filter((item) => item.command === "ssh_runbook_start");
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Automation", exact: true })
      .click();
    await page.getByRole("button", { name: "SSH runbooks", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "SSH runbooks", exact: true });
    expect(await starts()).toHaveLength(0);
    expect((await requests()).some((item) => item.command === "ssh_runbook_preview")).toBe(false);
    await modal.getByRole("button", { name: /^Runbook:/ }).click();
    await page.getByRole("option", { name: /^Inspect remote state/ }).click();
    await modal
      .getByRole("textbox", { name: "Runbook name", exact: true })
      .fill("Reviewed inspection");
    await modal.getByRole("button", { name: "Save runbook", exact: true }).click();
    await expect(modal.getByRole("button", { name: /^Runbook:/ })).toContainText(
      "Reviewed inspection",
    );
    expect(await starts()).toHaveLength(0);
    await modal.getByRole("button", { name: "Review execution", exact: true }).click();
    const review = modal.getByRole("region", { name: "SSH execution review", exact: true });
    await expect(review).toContainText("fixture@duplicate.example.invalid:22");
    await expect(review).toContainText("$HOME");
    await modal.getByRole("textbox", { name: "Concurrency", exact: true }).fill("2");
    await expect(review).toHaveCount(0);
    await expect(
      modal.getByRole("button", { name: "Review execution", exact: true }),
    ).toBeDisabled();
    await modal.getByRole("textbox", { name: "Concurrency", exact: true }).fill("1");
    await modal.getByRole("button", { name: "Review execution", exact: true }).click();
    await review.locator("summary").filter({ hasText: "Connection details" }).click();
    await expect(review).toContainText("Identity file");
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/runbook-browser";
    await mkdir(folder, { recursive: true });
    await review
      .getByRole("button", { name: "Approve and run", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${folder}/${theme}-390-review.png` });
    expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.evaluate(() => (window as any).serversFixtureRunbookMode("ambiguous"));
    await review.getByRole("button", { name: "Approve and run", exact: true }).click();
    await expectErrorDetail(page, "Synthetic start response interrupted", modal.getByRole("alert"));
    await expect.poll(async () => (await starts()).length).toBe(1);
    const runId = (await starts())[0].input.runId;
    const status = modal.getByRole("region", { name: "SSH execution status", exact: true });
    await expect(status).toContainText(String(runId));
    await expect(modal.getByRole("textbox", { name: "SSH script", exact: true })).toBeDisabled();
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Automation", exact: true })
      .click();
    await page.getByRole("button", { name: "SSH runbooks", exact: true }).click();
    await expect(status).toContainText(String(runId));
    expect(await starts()).toHaveLength(1);
    await status.getByRole("button", { name: "Stop target", exact: true }).click();
    await expect(status).toContainText("Cancelled");
    await expect(status).toContainText("The remote script may still be running");
    await expect(
      status.getByText("cancel_requested_remote_outcome_unknown", { exact: true }),
    ).not.toBeVisible();
    const reasonDetails = status.getByRole("button", { name: /^Technical details:/ });
    await reasonDetails.focus();
    await page.keyboard.press("Enter");
    const reasonDialog = page.getByRole("dialog", { name: /^Technical details:/ });
    await expect(reasonDialog.locator("pre")).toHaveText("cancel_requested_remote_outcome_unknown");
    await expect(
      reasonDialog.getByRole("button", { name: "Copy details", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: `${folder}/${theme}-390-reason-details.png` });
    await page.keyboard.press("Escape");
    await expect(reasonDialog).toHaveCount(0);
    await expect(reasonDetails).toBeFocused();
    await expect(
      status.getByText("cancel_requested_remote_outcome_unknown", { exact: true }),
    ).not.toBeVisible();
    await status.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${folder}/${theme}-390-status.png` });
    expect((await starts())[0].input).toMatchObject({
      automationId: "fixture-book",
      expectedRevision: 2,
      reviewId: expect.stringMatching(/^synthetic-runbook-review-/),
    });
    expect(
      (await requests()).some(
        (item) => item.command === "pty_write" || item.command === "ssh_terminal_spawn",
      ),
    ).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  test(`HTTP proxy Basic approval stays ephemeral ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&httpProxyFixture&proxyAuthFixture&terminalWorkspace&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    const requests = () =>
      page.evaluate(
        () =>
          (window as any).serversFixtureRequests as {
            command: string;
            input: Record<string, unknown>;
          }[],
      );
    const calls = async (command: string) =>
      (await requests()).filter((item) => item.command === command);
    const auth = page.getByRole("dialog", { name: "HTTP proxy authentication", exact: true });
    const chooseBasic = async () => {
      const basic = auth.getByRole("radio", { name: "Basic", exact: true });
      await auth
        .locator("label")
        .filter({ has: page.getByRole("radio", { name: "Basic", exact: true }) })
        .click();
      await expect(basic).toBeChecked();
      await expect(auth.getByRole("textbox", { name: "Proxy username", exact: true })).toHaveValue(
        "",
      );
      await expect(auth.locator('input[type="password"]')).toHaveValue("");
    };
    const fillBasic = async () => {
      await auth
        .getByRole("textbox", { name: "Proxy username", exact: true })
        .fill("synthetic-user");
      await auth.locator('input[type="password"]').fill("synthetic-password");
      await auth.getByRole("checkbox").check();
    };
    expect(await calls("ssh_http_proxy_credentials_approve")).toHaveLength(0);
    expect(await calls("ssh_forward_start")).toHaveLength(0);
    await page.getByRole("button", { name: "Files", exact: true }).click();
    const files = page.getByRole("dialog", { name: "SFTP files", exact: true });
    // The file list loads on open, so the proxy approval appears without another click.
    await expect(auth).toBeVisible();
    await expect(auth).toContainText("HTTP CONNECT: proxy.example.invalid:8080");
    await expect(auth).toContainText("fixture@duplicate.example.invalid:22");
    await auth.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await calls("ssh_sftp_list")).toHaveLength(0);
    await files.getByRole("button", { name: "Refresh", exact: true }).click();
    await chooseBasic();
    const approve = auth.getByRole("button", { name: "Approve this operation", exact: true });
    await expect(approve).toBeDisabled();
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/proxy-auth-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-approval.png` });
    expect(await auth.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.evaluate(() => (window as any).serversFixtureProxyMode("stale"));
    await fillBasic();
    await approve.click();
    await expectErrorDetail(page, "Synthetic proxy target changed", auth.getByRole("alert"));
    await expect(auth.locator('input[type="password"]')).toHaveValue("");
    await expect(approve).toBeDisabled();
    expect(await calls("ssh_sftp_list")).toHaveLength(0);
    await page.evaluate(() => (window as any).serversFixtureProxyMode("ready"));
    await fillBasic();
    await approve.click();
    await expect(auth).toHaveCount(0);
    await expect.poll(async () => (await calls("ssh_sftp_list")).length).toBe(1);
    const listed = (await calls("ssh_sftp_list"))[0].input;
    expect(listed.httpProxyTicketId).toMatch(/^synthetic-proxy-ticket-/);
    const listApproval = (await calls("ssh_http_proxy_credentials_approve")).at(-1)!.input;
    expect(listApproval.operation).toMatchObject({
      kind: "sftpList",
      path: ".",
      operationId: listed.operationId,
    });
    expect(listApproval.expectedEndpoint).toMatchObject({
      host: "duplicate.example.invalid",
      httpProxy: { host: "proxy.example.invalid", port: 8080 },
    });
    await files.getByRole("button", { name: "Close", exact: true }).click();
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Port forwarding", exact: true })
      .click();
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await auth
      .getByRole("button", { name: "Continue without authentication", exact: true })
      .click();
    await expect.poll(async () => (await calls("ssh_forward_start")).length).toBe(1);
    expect((await calls("ssh_forward_start"))[0].input.httpProxyTicketId).toBeUndefined();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await chooseBasic();
    await fillBasic();
    await approve.click();
    await expect.poll(async () => (await calls("ssh_forward_start")).length).toBe(2);
    const forwarded = (await calls("ssh_forward_start"))[1].input;
    expect(forwarded.httpProxyTicketId).toMatch(/^synthetic-proxy-ticket-/);
    expect(
      (await calls("ssh_http_proxy_credentials_approve")).at(-1)!.input.operation,
    ).toMatchObject({
      kind: "forward",
      id: forwarded.id,
      forwardKind: "local",
      localPort: 15432,
      targetHost: "db.internal",
      targetPort: 5432,
    });
    await page.getByRole("button", { name: "Connect via SSH", exact: true }).click();
    await expect(auth).toBeVisible();
    await auth.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await calls("ssh_terminal_spawn")).toHaveLength(0);
    await page.getByRole("button", { name: "Connect via SSH", exact: true }).click();
    await chooseBasic();
    await fillBasic();
    await approve.click();
    await expect.poll(async () => (await calls("ssh_terminal_spawn")).length).toBe(1);
    const spawned = (await calls("ssh_terminal_spawn"))[0].input;
    expect(spawned.httpProxyTicketId).toMatch(/^synthetic-proxy-ticket-/);
    expect(
      (await calls("ssh_http_proxy_credentials_approve")).at(-1)!.input.operation,
    ).toMatchObject({ kind: "terminal", id: spawned.id });
    const records = await page.evaluate(() => (window as any).serversFixtureRecords());
    expect(JSON.stringify(records)).not.toContain("synthetic-password");
    expect(JSON.stringify(records)).not.toContain("httpProxyTicketId");
    expect(
      (await calls("ssh_http_proxy_credentials_approve")).every(
        (item) => item.input.password === "[redacted]",
      ),
    ).toBe(true);
    expect(await calls("pty_write")).toHaveLength(0);
  });
}

for (const theme of ["light", "dark"]) {
  test(`SSH scheduled pending review and target Basic approval ${theme} 390px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&runbookFixture&runbookPendingFixture&httpProxyFixture&proxyAuthFixture&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Automation", exact: true })
      .click();
    await page.getByRole("button", { name: "SSH runbooks", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "SSH runbooks", exact: true });
    const calls = (command: string) =>
      page.evaluate(
        (name) =>
          (window as any).serversFixtureRequests.filter((item: any) => item.command === name),
        command,
      );
    await expect(modal.getByRole("region", { name: "Pending execution reviews" })).toContainText(
      "Pending review",
    );
    expect(await calls("ssh_runbook_start")).toHaveLength(0);
    expect(await calls("ssh_runbook_preview")).toHaveLength(0);
    await modal.getByRole("button", { name: "Review", exact: true }).click();
    await modal.getByRole("button", { name: "Review execution", exact: true }).click();
    expect((await calls("ssh_runbook_preview"))[0].input.intentId).toBe("synthetic-intent");
    await modal.getByRole("button", { name: "Approve and run", exact: true }).click();
    const auth = page.getByRole("dialog", { name: "HTTP proxy authentication", exact: true });
    await expect(auth).toContainText("fixture-book");
    expect(await calls("ssh_runbook_start")).toHaveLength(0);
    const basic = auth.getByRole("radio", { name: "Basic", exact: true });
    await auth
      .locator("label")
      .filter({ has: page.getByRole("radio", { name: "Basic", exact: true }) })
      .click();
    await expect(basic).toBeChecked();
    await auth.getByRole("textbox", { name: "Proxy username" }).fill("synthetic-user");
    await auth.locator('input[type="password"]').fill("synthetic-password");
    await auth.getByRole("checkbox").check();
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/runbook-trigger-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-target-basic.png` });
    expect(await auth.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await auth.getByRole("button", { name: "Approve this operation", exact: true }).click();
    await expect.poll(async () => (await calls("ssh_runbook_start")).length).toBe(1);
    const started = (await calls("ssh_runbook_start"))[0].input;
    const grant = (await calls("ssh_http_proxy_credentials_approve"))[0].input;
    expect(started.intentId).toBe("synthetic-intent");
    expect(started.proxyApprovals).toEqual([
      { serverId: "ssh-duplicate", ticketId: expect.stringMatching(/^synthetic-proxy-ticket-/) },
    ]);
    expect(grant.operation).toMatchObject({
      kind: "runbook",
      runId: started.runId,
      automationId: "fixture-book",
      revision: 1,
      reviewDigest: "b".repeat(64),
      serverId: "ssh-duplicate",
    });
    expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

for (const theme of ["light", "dark"]) {
  test(`Current workspace SSH queue review dismiss recovery ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&runbookFixture&queueFixture&terminalWorkspace&theme=${theme}`,
    );
    const calls = (command: string) =>
      page.evaluate(
        (name) =>
          (window as any).serversFixtureRequests.filter((item: any) => item.command === name),
        command,
      );
    await page.getByRole("button", { name: "SSH reviews 2", exact: true }).click();
    const queue = page.getByRole("dialog", { name: "SSH reviews", exact: true });
    expect(await calls("ssh_runbook_start")).toHaveLength(0);
    expect(await calls("ssh_runbook_preview")).toHaveLength(0);
    await queue.getByRole("button", { name: "Dismiss", exact: true }).first().click();
    await expect(queue.getByRole("button", { name: "Dismiss", exact: true })).toHaveCount(1);
    await queue.getByRole("button", { name: "Review execution", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "SSH runbooks", exact: true });
    await expect(modal.getByRole("button", { name: /^Runbook:/ })).toContainText(
      "Inspect remote state",
    );
    expect(await calls("ssh_runbook_start")).toHaveLength(0);
    await modal.getByRole("button", { name: "Review execution", exact: true }).click();
    expect((await calls("ssh_runbook_preview"))[0].input.intentId).toBe("queue-review");
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/current-browser";
    await mkdir(folder, { recursive: true });
    await modal
      .getByRole("button", { name: "Approve and run", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${folder}/${theme}-390-queue-review.png` });
    await page.evaluate(() => (window as any).serversFixtureRunbookMode("ambiguous"));
    await modal.getByRole("button", { name: "Approve and run", exact: true }).click();
    await expectErrorDetail(page, "Synthetic start response interrupted", modal.getByRole("alert"));
    const runId = (await calls("ssh_runbook_start"))[0].input.runId;
    await modal.getByRole("button", { name: "Close", exact: true }).click();
    await expect(queue).toBeVisible();
    await queue.getByRole("button", { name: "Last execution", exact: true }).click();
    await expect(modal.getByRole("region", { name: "SSH execution status" })).toContainText(
      String(runId),
    );
    expect(await calls("ssh_runbook_start")).toHaveLength(1);
    expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: `${folder}/${theme}-390-queue-recovered.png` });
  });
  test(`Current HTTPS editor transport roundtrip ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&httpProxyFixture&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await page
      .getByRole("region", { name: "Server details" })
      .getByRole("button", { name: "Server actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
    const https = editor.getByRole("radio", { name: "HTTPS", exact: true });
    await editor
      .locator("label")
      .filter({ has: page.getByRole("radio", { name: "HTTPS", exact: true }) })
      .click();
    await expect(https).toBeChecked();
    await editor.getByRole("textbox", { name: "Proxy port", exact: true }).fill("443");
    await expect(editor).toContainText(
      "HTTPS verifies the proxy certificate and hostname before connecting.",
    );
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/current-browser";
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${theme}-390-https-editor.png` });
    expect(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const save = await page.evaluate(
      () =>
        (window as any).serversFixtureRequests.find(
          (item: any) => item.command === "server_ssh_save",
        ).input,
    );
    expect(save.endpoint.httpProxy).toEqual({
      host: "proxy.example.invalid",
      port: 443,
      scheme: "https",
    });
    await page
      .getByRole("region", { name: "Server details" })
      .getByRole("button", { name: "Server actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit SSH server", exact: true }).click();
    await expect(editor.getByRole("radio", { name: "HTTPS", exact: true })).toBeChecked();
    await expect(editor.getByRole("textbox", { name: "Proxy port", exact: true })).toHaveValue(
      "443",
    );
    expect(
      await page.evaluate(() =>
        (window as any).serversFixtureRequests.some(
          (item: any) => item.command === "ssh_terminal_spawn",
        ),
      ),
    ).toBe(false);
  });
}

for (const theme of ["light", "dark"]) {
  test(`Current pending start explicit abandonment ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&runbookFixture&abandonFailureOnce&theme=${theme}`,
    );
    const calls = (command: string) =>
      page.evaluate(
        (name) =>
          (window as any).serversFixtureRequests.filter((item: any) => item.command === name),
        command,
      );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await page
      .getByRole("tablist", { name: "Server tools" })
      .getByRole("tab", { name: "Automation", exact: true })
      .click();
    await page.getByRole("button", { name: "SSH runbooks", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "SSH runbooks", exact: true });
    await modal.getByRole("button", { name: /^Runbook:/ }).click();
    await page.getByRole("option", { name: /Inspect remote state/ }).click();
    await modal.getByRole("button", { name: "Review execution", exact: true }).click();
    await page.evaluate(() => (window as any).serversFixtureRunbookMode("preclaim"));
    await modal.getByRole("button", { name: "Approve and run", exact: true }).click();
    const originalRun = (await calls("ssh_runbook_start"))[0].input.runId;
    const status = modal.getByRole("region", { name: "SSH execution status" });
    await expect(status).toContainText(String(originalRun));
    const abandon = modal.getByRole("button", { name: "Abandon pending start", exact: true });
    await expect(abandon).toBeEnabled();
    await abandon.click();
    await expectErrorDetail(
      page,
      "Synthetic abandon response interrupted",
      modal.getByRole("alert"),
    );
    await expect(status).toContainText(String(originalRun));
    expect(await calls("ssh_runbook_start")).toHaveLength(1);
    await abandon.click();
    await expect(status).toHaveCount(0);
    await expect(abandon).toHaveCount(0);
    expect((await calls("ssh_runbook_abandon_missing")).map((item: any) => item.input)).toEqual(
      [1, 2].map(() => ({ runId: originalRun, automationId: "fixture-book", revision: 1 })),
    );
    expect(await calls("ssh_runbook_start")).toHaveLength(1);
    await modal.getByRole("button", { name: "Review execution", exact: true }).click();
    await expect(modal.getByRole("button", { name: "Approve and run", exact: true })).toBeEnabled();
    expect(await calls("ssh_runbook_start")).toHaveLength(1);
    const folder = "temp/verification/2026-10-18-termius-goal-review-fixes/current-browser";
    await mkdir(folder, { recursive: true });
    await modal
      .getByRole("button", { name: "Approve and run", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${folder}/${theme}-390-abandoned-fresh-review.png` });
  });
  test(`Current raw terminal startup review is metadata only ${theme} 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&runbookFixture&terminalWorkspace&theme=${theme}`,
    );
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    await page.getByRole("button", { name: "Connect via SSH", exact: true }).click();
    await page.getByRole("button", { name: "Terminal pane actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Review startup scripts", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "SSH reviews", exact: true })).toContainText(
      "No pending SSH reviews.",
    );
    const commands = await page.evaluate(() =>
      (window as any).serversFixtureRequests.map((item: any) => item.command),
    );
    expect(commands).toContain("ssh_runbooks_list");
    expect(commands).not.toContain("ssh_runbook_start");
    expect(commands).not.toContain("pty_write");
    expect(commands).not.toContain("ssh_runbook_preview");
  });
}

for (const theme of ["light", "dark"]) {
  for (const width of [800, 1280]) {
    test(`SSH tab row scrolls tabs and keeps session actions fixed ${theme} ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 600 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/terminal/servers.html?terminalWorkspace=1&agentFixture=1&theme=${theme}`,
      );
      const inventory = page.getByRole("list", { name: "Servers" });
      for (const index of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        const name = `Server ${String(index).padStart(2, "0")}`;
        await inventory.getByRole("button", { name: new RegExp(`^${name}`) }).dblclick();
        await expect(page.getByRole("tab", { name, exact: true })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        if (index < 10) await page.getByRole("button", { name: "Servers", exact: true }).click();
      }
      const strip = page.getByRole("tablist", { name: "SSH terminals" });
      const actions = page.locator("[data-server-terminal-actions]:visible");
      await expect(actions).toHaveCount(1);
      const more = actions.getByRole("button", { name: "Terminal pane actions", exact: true });
      await expect(actions.getByRole("button", { name: "Ask AI", exact: true })).toBeInViewport();
      await expect(more).toBeInViewport();
      // The strip overflows sideways in one row instead of wrapping or pushing the actions out.
      const overflow = await strip.evaluate((node) => ({
        scrolls: node.scrollWidth > node.clientWidth,
        height: node.getBoundingClientRect().height,
      }));
      expect(overflow.scrolls).toBe(true);
      expect(overflow.height).toBeLessThan(40);
      const selected = strip.getByRole("tab", { name: "Server 10", exact: true });
      const stripBox = (await strip.boundingBox())!;
      const selectedBox = (await selected.boundingBox())!;
      const actionsBox = (await actions.boundingBox())!;
      // The newly selected tab is scrolled fully into the strip (sub-pixel tolerance).
      expect(selectedBox.x + selectedBox.width).toBeLessThanOrEqual(
        stripBox.x + stripBox.width + 1,
      );
      expect(selectedBox.x).toBeGreaterThanOrEqual(stripBox.x - 1);
      expect(stripBox.x + stripBox.width).toBeLessThanOrEqual(actionsBox.x + 1);
      // A vertical wheel moves the strip sideways.
      const before = await strip.evaluate((node) => node.scrollLeft);
      await strip.hover();
      await page.mouse.wheel(0, -400);
      await expect.poll(() => strip.evaluate((node) => node.scrollLeft)).toBeLessThan(before);
      const folder = "temp/verification/2026-11-28-ssh-tab-row-actions";
      await mkdir(folder, { recursive: true });
      await page.screenshot({ path: `${folder}/overflow-${theme}-${width}.png` });
    });
  }
}

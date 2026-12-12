import { pickAddMenuItem } from "./servers-add-menu";
import { themeByWidth } from "../support/uiLayoutAssertions";
import { expect, test } from "@playwright/test";

test("one-click SSH review keeps the initiating row and action in place", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/browser/terminal/servers.html?terminalWorkspace&sshFixture&groupFixture&inheritedFixture",
  );
  const list = page.getByRole("list", { name: "Servers", exact: true });
  const row = page.locator('[data-server-row="ssh-duplicate"]');
  const action = list.getByRole("button", { name: /^Connect to .*Existing SSH target/ });
  await expect(action).toBeVisible();
  await action.scrollIntoViewIfNeeded();
  const idleRow = await row.boundingBox();
  const idleAction = await action.boundingBox();
  await action.click();
  const review = page.getByRole("dialog", { name: "Review SSH configuration", exact: true });
  await expect(review).toBeVisible();
  const pendingAction = page.locator('button[aria-busy="true"][aria-label^="Connect to "]');
  await expect(pendingAction).toHaveCount(1);
  await expect.poll(() => row.boundingBox()).toEqual(idleRow);
  await expect.poll(() => pendingAction.boundingBox()).toEqual(idleAction);
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(action).toBeEnabled();
});

for (const { theme, width } of themeByWidth([800, 800, 1280, 1280])) {
  test(`server redesign sheets ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&sshKeys&filesFixture&terminalWorkspace&identityColorFixture&groupFixture&inheritedFixture&serversRedesign&detailLongKey&theme=${theme}`,
    );
    const folder = "temp/verification/2026-11-14-servers-six";
    const capture = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${folder}/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    };
    const inventory = page.getByRole("list", { name: "Servers", exact: true });
    await expect(
      inventory.getByRole("button", { name: /^(SSH )?Existing SSH target/ }),
    ).toBeVisible();
    await capture("catalog-list");
    await page.getByRole("radio", { name: "Card view", exact: true }).click();
    await capture("catalog-cards");
    await page.getByRole("button", { name: /^Legacy display label/ }).click();
    await expect(inventory.locator("[data-server-row]")).toHaveCount(1);
    await capture("catalog-group");
    await inventory.getByRole("button", { name: /^(SSH )?Existing SSH target/ }).click();
    const details = page.getByRole("region", { name: "Server details", exact: true });
    await expect(details).toBeVisible();
    await details.getByRole("button", { name: "Edit SSH server", exact: true }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit SSH server", exact: true });
    await expect(editDialog.getByRole("textbox", { name: "Hostname", exact: true })).toBeVisible();
    await capture("ssh-editor");
    await editDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    const credentials = details.getByRole("region", { name: "Credentials" });
    const key = credentials.locator("dd").filter({ hasText: "long-identity-filename" });
    await expect(key).toBeVisible();
    const chooseKey = credentials.getByRole("button", { name: "Choose SSH key", exact: true });
    for (const content of [key, chooseKey]) {
      expect(await content.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await expect(content).toBeInViewport();
    }
    await capture("connection");
    for (const [tab, name] of [
      ["Port forwarding", "forwards"],
      ["Automation", "automation"],
      ["Settings", "settings"],
      ["Activity", "activity"],
    ]) {
      await details.getByRole("tab", { name: tab, exact: true }).click();
      if (name === "forwards")
        await details.locator("summary").filter({ hasText: "Add forwarding rule" }).click();
      await capture(name);
    }
    await details.getByRole("tab", { name: "Connection", exact: true }).click();
    await details.getByRole("button", { name: "Choose SSH key", exact: true }).click();
    await details.locator("summary").filter({ hasText: "Use a key file path" }).click();
    await details
      .getByRole("textbox", { name: "Identity file", exact: true })
      .fill("C:/keys/unfinished");
    await details.getByRole("tab", { name: "Settings", exact: true }).click();
    await details.getByRole("tab", { name: "Connection", exact: true }).click();
    await expect(details.getByRole("textbox", { name: "Identity file", exact: true })).toHaveValue(
      "C:/keys/unfinished",
    );
    await capture("identity-draft");
    await details.getByRole("button", { name: "Cancel", exact: true }).click();
    await details.getByRole("button", { name: "SSH group settings", exact: true }).click();
    const group = page.getByRole("dialog", { name: /^SSH group settings/ });
    await group.getByRole("button", { name: "Edit group", exact: true }).click();
    const defaults = page.getByRole("dialog", { name: /^Group defaults/ });
    await defaults.scrollIntoViewIfNeeded();
    await capture("group-defaults");
    await defaults.locator("summary").filter({ hasText: "Remote environment" }).click();
    await defaults
      .getByRole("textbox", { name: "Variable name 1", exact: true })
      .scrollIntoViewIfNeeded();
    await capture("group-environment");
    await page.keyboard.press("Escape");
    await expect(group).toHaveCount(0);
    await expect(details).toBeVisible();
    await details.getByRole("tab", { name: "Connection", exact: true }).click();
    await details.getByRole("button", { name: "Files", exact: true }).click();
    const files = page.getByRole("dialog", { name: "SFTP files", exact: true });
    await expect(files).toBeVisible();
    await capture("sftp-empty");
    await expect(files.getByText("README.md", { exact: true })).toBeVisible();
    await capture("sftp-files");
    await page.keyboard.press("Escape");
    await details.getByRole("button", { name: "Close server details", exact: true }).click();
    await pickAddMenuItem(page, "SSH settings");
    const settings = page.getByRole("dialog", { name: "SSH settings", exact: true });
    await expect(settings.getByText("id_ed25519_work", { exact: true })).toBeVisible();
    await capture("ssh-keys");
    await settings.getByRole("tab", { name: /^Known hosts/ }).click();
    await expect(settings.getByText("deploy.example.invalid", { exact: true })).toBeVisible();
    await capture("known-hosts");
    await settings
      .getByRole("textbox", { name: "Search known hosts", exact: true })
      .fill("missing-host");
    await expect(settings.getByRole("status").filter({ hasText: "No results" })).toBeVisible();
    await capture("known-hosts-filtered");
    await settings.getByRole("button", { name: "Reset filters", exact: true }).click();
    await expect(settings.getByText("deploy.example.invalid", { exact: true })).toBeVisible();
    await settings.getByRole("tab", { name: "Import SSH config", exact: true }).click();
    await capture("ssh-config-import");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add SSH server", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Add SSH server", exact: true });
    await expect(editor.getByRole("spinbutton", { name: "SSH port", exact: true })).toHaveValue(
      "22",
    );
    await capture("add-server");
    await editor.locator("summary").filter({ hasText: "Advanced SSH settings" }).click();
    await capture("add-server-advanced");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await pickAddMenuItem(page, "Quick connect");
    const quick = page.getByRole("dialog", { name: "Quick connect", exact: true });
    await expect(quick.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    await expect(quick.getByRole("textbox", { name: "Name", exact: true })).not.toHaveAttribute(
      "required",
      "",
    );
    await capture("quick-connect");
    await quick.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("menuitem", { name: "Import from Termius", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Import from Termius", exact: true }),
    ).toBeVisible();
    await capture("termius-import");
    expect(errors).toEqual([]);
    const calls = await page.evaluate(() => (window as any).serversFixtureCalls as string[]);
    expect(
      calls.filter((command) =>
        ["server_ssh_save", "ssh_terminal_spawn", "ssh_forward_start", "sftp_upload"].includes(
          command,
        ),
      ),
    ).toEqual([]);
  });
}

for (const { theme, width } of themeByWidth([390, 768, 800, 1024, 1280, 1440])) {
  test(`Servers workspace sections and drafts ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&sshKeys&filesFixture&terminalWorkspace&theme=${theme}`,
    );
    const folder = "temp/verification/2026-10-19-servers-complete";
    await page.screenshot({ path: `${folder}/inventory-${theme}-${width}.png` });
    await pickAddMenuItem(page, "SSH settings");
    const ssh = page.getByRole("dialog", { name: "SSH settings", exact: true });
    await ssh.getByRole("tab", { name: "Import SSH config", exact: true }).click();
    await ssh
      .getByRole("textbox", { name: "SSH config", exact: true })
      .fill("Host work\n HostName work.invalid");
    await ssh.getByRole("tab", { name: "Keys", exact: true }).click();
    await expect(ssh.getByText("id_ed25519_work", { exact: true })).toBeVisible();
    await ssh.getByRole("tab", { name: "Import SSH config", exact: true }).click();
    await expect(ssh.getByRole("textbox", { name: "SSH config", exact: true })).toHaveValue(
      "Host work\n HostName work.invalid",
    );
    await page.keyboard.press("Escape");
    await page
      .getByRole("list", { name: "Servers" })
      .getByRole("button", { name: /^(SSH )?Existing SSH target/ })
      .click();
    const details = page.getByRole("region", { name: "Server details", exact: true });
    const nav = details.getByRole("tablist", { name: "Server tools", exact: true });
    await nav.getByRole("tab", { name: "Port forwarding", exact: true }).click();
    await expect(details.getByText("No forwarding rules yet.", { exact: true })).toBeVisible();
    await details.locator("summary").filter({ hasText: "Add forwarding rule" }).click();
    await details.getByRole("spinbutton", { name: "Local port", exact: true }).fill("8088");
    await nav.getByRole("tab", { name: "Automation", exact: true }).click();
    const commands = details.getByRole("region", { name: "Saved SSH commands", exact: true });
    const commandName = commands.getByRole("textbox", { name: "Name (optional)", exact: true });
    await commandName.fill("Unfinished command");
    await commands.getByRole("textbox", { name: "Command preview", exact: true }).fill("pwd");
    // A new group is one picker away and saves at once (the new group pill then shifts the
    // inventory); the unsaved command and forwarding drafts must still survive it.
    await details.getByRole("button", { name: "Move to group", exact: true }).click();
    const groupPicker = page.getByRole("dialog", { name: "Move to group", exact: true });
    const groupName = groupPicker.getByRole("textbox", { name: "New group name", exact: true });
    await groupName.fill("Unfinished group");
    await groupName.press("Enter");
    await expect(groupPicker).toHaveCount(0);
    await expect(
      page
        .getByRole("toolbar", { name: "Server filters", exact: true })
        .getByRole("button", { name: /^Unfinished group/ }),
    ).toBeVisible();
    await nav.getByRole("tab", { name: "Automation", exact: true }).click();
    await expect(commandName).toHaveValue("Unfinished command");
    await page.screenshot({ path: `${folder}/commands-${theme}-${width}.png` });
    await nav.getByRole("tab", { name: "Port forwarding", exact: true }).click();
    await expect(details.getByRole("spinbutton", { name: "Local port", exact: true })).toHaveValue(
      "8088",
    );
    await expect(
      details.getByRole("button", { name: "Move to group: Unfinished group", exact: true }),
    ).toBeVisible();
    await nav.getByRole("tab", { name: "Connection", exact: true }).click();
    await page.screenshot({ path: `${folder}/connection-${theme}-${width}.png` });
    await details.getByRole("button", { name: "Files", exact: true }).click();
    const files = page.getByRole("dialog", { name: "SFTP files", exact: true });
    await files.getByRole("textbox", { name: "Search remote files", exact: true }).fill("README");
    await expect(files.getByText("README.md", { exact: true })).toBeVisible();
    await expect(files.getByRole("button", { name: "deployments", exact: true })).toHaveCount(0);
    await page.screenshot({ path: `${folder}/files-${theme}-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const calls = await page.evaluate(() => (window as any).serversFixtureCalls);
    expect(
      calls.some((command: string) =>
        ["server_ssh_save", "ssh_terminal_spawn", "ssh_forward_start", "pty_write"].includes(
          command,
        ),
      ),
    ).toBe(false);
  });
}

for (const { theme, width } of themeByWidth([1280, 1280, 800, 800])) {
  test(`one-click favorite, group and tags ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `/tests/browser/terminal/servers.html?sshFixture&terminalWorkspace&organizeFixture&theme=${theme}`,
    );
    const folder = "temp/verification/wave4/servers";
    const capture = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: `${folder}/${name}-${theme}-${width}.png`,
        animations: "disabled",
      });
    };
    const inventory = page.getByRole("list", { name: "Servers", exact: true });
    const item = (name: string) =>
      inventory.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    const filters = page.getByRole("toolbar", { name: "Server filters", exact: true });
    // Favorites, groups and tags are one-click pills; nothing hides behind a filter panel.
    await expect(filters.getByRole("button", { name: /^Favorites/ })).toBeVisible();
    await expect(filters.getByRole("button", { name: /^Production/ })).toBeVisible();
    await expect(filters.getByRole("button", { name: "prod", exact: true })).toBeVisible();
    await capture("list");

    // One click stars a server in place: no menu, no editor, and the row does not move.
    const row = item("Server 01");
    const star = row.getByRole("button", { name: "Add Server 01 to favorites", exact: true });
    const before = await row.boundingBox();
    await row.hover();
    await star.click();
    await expect(
      row.getByRole("button", { name: "Remove Server 01 from favorites", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Server details", exact: true })).toHaveCount(0);
    expect(await row.boundingBox()).toEqual(before);

    // One click opens the group picker on the row; one more moves the server.
    await row.getByRole("button", { name: "Move to group: Development", exact: true }).click();
    const groupPicker = page.getByRole("dialog", { name: "Move to group", exact: true });
    await expect(groupPicker.getByRole("button", { name: "Infrastructure" })).toBeVisible();
    await capture("group-picker");
    await groupPicker.getByRole("button", { name: "Infrastructure" }).click();
    await expect(groupPicker).toHaveCount(0);
    await expect(
      row.getByRole("button", { name: "Move to group: Infrastructure", exact: true }),
    ).toBeVisible();

    // Tags: existing ones toggle with one click and a new one is typed and Enter.
    await row.getByRole("button", { name: "Tags: staging", exact: true }).click();
    const tagPicker = page.getByRole("dialog", { name: "Tags", exact: true });
    await tagPicker.locator('[data-server-tag-option="prod"]').click();
    const tagInput = tagPicker.getByRole("textbox", { name: "Add a tag", exact: true });
    await tagInput.fill("edge");
    await tagInput.press("Enter");
    await expect(tagPicker.locator('[data-server-tag-option="edge"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      row.getByRole("button", { name: "Tags: staging, prod, edge", exact: true }),
    ).toBeVisible();
    await capture("tag-picker");
    await page.keyboard.press("Escape");
    await expect(tagPicker).toHaveCount(0);

    await filters.getByRole("button", { name: "edge", exact: true }).click();
    await expect(inventory.locator("[data-server-row]")).toHaveCount(1);
    await capture("filtered");
    await filters.getByRole("button", { name: /^All/ }).click();

    await page.getByRole("radio", { name: "Card view", exact: true }).click();
    await capture("cards");
    await item("Server 01")
      .getByRole("button", { name: "Tags: staging, prod, edge", exact: true })
      .click();
    await expect(tagPicker).toBeVisible();
    await capture("cards-tag-picker");
    await page.keyboard.press("Escape");
    await item("Server 01").getByRole("button", { name: "Move to group: Infrastructure" }).click();
    await expect(groupPicker).toBeVisible();
    await capture("cards-group-picker");
    await page.keyboard.press("Escape");

    await item("Server 01").locator("[data-server-row]").click();
    const details = page.getByRole("region", { name: "Server details", exact: true });
    await expect(
      details.getByRole("button", { name: "Remove from favorites", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await details
      .getByRole("button", { name: "Move to group: Infrastructure", exact: true })
      .click();
    await expect(groupPicker).toBeVisible();
    await capture("details-group-picker");
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  });
}

test("SSH management is reachable before any server exists", async ({ page }) => {
  await page.goto("/tests/browser/terminal/servers.html?emptyServers&sshKeys");
  await expect(page.getByRole("list", { name: "Servers" }).getByRole("button")).toHaveCount(0);
  await pickAddMenuItem(page, "SSH settings");
  const dialog = page.getByRole("dialog", { name: "SSH settings", exact: true });
  await expect(dialog.getByText("id_ed25519_work", { exact: true })).toBeVisible();
  await dialog.getByRole("tab", { name: "Import SSH config", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "SSH config", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Assign key:/ })).toHaveCount(0);
});

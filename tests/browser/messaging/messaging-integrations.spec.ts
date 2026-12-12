import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { themeByWidth } from "../support/uiLayoutAssertions";

const captures = "temp/verification/2026-11-07-integrations-messaging";
const composeCaptures = "temp/verification/mail-compose-expanded";
const fixture = "/tests/browser/messaging/messaging-integrations.html";
const widths = [1280, 800] as const;

async function capture(page: Page, name: string, fullPage = true) {
  // Park the pointer so hover fills do not read as surface colors.
  await page.mouse.move(0, 0);
  // No surface may scroll the window sideways.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} overflows horizontally`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${captures}/${name}.png`, fullPage, animations: "disabled" });
}

async function openSettings(page: Page, tab: string, theme: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture}?view=settings&tab=${tab}&theme=${theme}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(messageServices(page)).toBeVisible();
}

/** Settings > Integrations groups its services; mail and chat sit in the "Messages" list. */
function messageServices(page: Page) {
  return page.getByRole("region", { name: "Messages" }).getByRole("list", { name: "Messages" });
}

/** The settings a service row opens in place, without the row's own summary line. */
function servicePanel(page: Page, service: "email" | "slack") {
  return messageServices(page).locator(
    `[data-service="${service}"] [data-setting-id="${service}"]`,
  );
}

test.beforeAll(async () => {
  await mkdir(captures, { recursive: true });
});

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Fixture messages are dated relative to now (22 h to 4 min ago). Pin the clock to mid
  // afternoon so they always split into "Yesterday" and "Today", whatever time CI runs;
  // timers keep running.
  await page.clock.setFixedTime(new Date(2026, 10, 16, 15, 0, 0));
});

test("a tall email opens at the sender and beginning of the body", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 460 });
  await page.goto(`${fixture}?view=messages&source=email&htmlReader=true`);
  await page.getByRole("button", { name: /Your order has shipped/ }).click();
  const card = page.getByRole("article", { name: "Example Store" });
  await expect(card.locator("header")).toBeInViewport({ ratio: 1 });
  await expect(card.getByRole("heading", { name: "Your delivery is on its way" })).toBeInViewport();
});

test("adds another Gmail mailbox without replacing saved accounts", async ({ page }) => {
  await page.goto(`${fixture}?view=settings&tab=email&state=account-setup`);
  const panel = servicePanel(page, "email");
  await panel.getByRole("button", { name: "Add account" }).click();
  const address = panel.getByLabel("Email address");
  await address.fill("another@gmail.com");
  await panel.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(panel.getByText(/Google signed in as me@example.org/)).toBeVisible();
  await expect(address).toHaveValue("another@gmail.com");
  await expect(panel.getByRole("button", { name: "Save and test connection" })).toBeDisabled();
  await panel.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(panel.getByText("Signed in as another@gmail.com")).toBeVisible();
  await panel.getByRole("button", { name: "Save and test connection" }).click();
  await expect(panel.getByText("another@gmail.com · Gmail")).toBeVisible();
  await expect(panel.getByText("me@example.org · Gmail")).toBeVisible();
  await expect(panel.getByText("work@example.com · Outlook")).toBeVisible();
});

for (const { theme, width } of [...themeByWidth(widths), ...themeByWidth(widths, "dark")]) {
  test(`Slack workspace and search (${theme}-${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?view=messages&source=slack&theme=${theme}&state=multi-slack`);
    const list = page.getByRole("list", { name: "Conversations" });
    const design = list.getByRole("button", { name: /#design-reviews/ });
    const launch = list.getByRole("button", { name: /#launch/ });
    await expect(launch).toBeVisible();
    await design.click();
    await expect(page.getByText("🟢 Build passed")).toBeVisible();
    await capture(page, `slack-workspaces-${theme}-${width}`, false);
    if (width === 800) await page.getByRole("button", { name: "Back", exact: true }).click();
    await capture(page, `slack-list-${theme}-${width}`, false);
    const search = page.getByPlaceholder("Search channels and DMs");
    await search.fill("launch");
    await expect(design).toHaveCount(0);
    await search.clear();
    await expect(design).toBeVisible();
    await page.getByRole("button", { name: "Workspace: All workspaces" }).click();
    await page.getByRole("option", { name: /Studio/ }).click();
    await expect(launch).toBeVisible();
    await expect(design).toHaveCount(0);
  });
  const suffix = `${theme}-${width}`;

  test(`Outlook device sign-in and cancellation (${suffix})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `${fixture}?view=settings&tab=email&theme=${theme}&state=account-setup&customId=${width === 800}`,
    );
    const panel = servicePanel(page, "email");
    await panel.getByRole("button", { name: "Add account" }).click();
    await panel.getByRole("button", { name: /Provider: Gmail/ }).click();
    await page.getByRole("option", { name: /Outlook/ }).click();
    const address = panel.getByLabel("Email address");
    await address.fill("new.person@outlook.com");
    await expect(panel.locator('input[type="password"]')).toHaveCount(0);
    const signIn = panel.getByRole("button", { name: "Sign in with Microsoft" });
    await signIn.click();
    if (width === 800) {
      const clientId = panel.getByRole("textbox", { name: "Microsoft app client ID" });
      await expect(panel.getByRole("textbox", { name: "SMTP server" })).toHaveValue(
        "smtp-mail.outlook.com",
      );
      await clientId.fill("12345678-1234-1234-1234-123456789abc");
      await signIn.click();
    }
    await expect(panel.getByText("K7QF2MXP")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Save and test connection" })).toBeDisabled();
    await capture(page, `outlook-device-${suffix}`);
    await panel.getByRole("button", { name: "Cancel", exact: true }).first().click();
    await expect(signIn).toBeVisible();
    await expect(address).toHaveValue("new.person@outlook.com");
  });
}

for (const { theme, width } of themeByWidth(widths)) {
  const suffix = `${theme}-${width}`;
  test(`integrations email accounts and form (${suffix})`, async ({ page }) => {
    await openSettings(page, "email", theme, width);
    const panel = servicePanel(page, "email");
    await expect(panel.getByText("work@example.com · Outlook")).toBeVisible();
    await expect(panel.getByText("me@example.org · Gmail")).toBeVisible();
    await capture(page, `a-email-list-${suffix}`);

    await panel.getByRole("button", { name: "Add account" }).click();
    await expect(panel.getByRole("button", { name: /Provider: Gmail/ })).toBeVisible();
    await panel.getByLabel("Email address").fill("new.person@example.com");
    await expect(panel.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
    // A known provider keeps the app password fallback and its servers under Advanced.
    const appPassword = panel.getByRole("switch", { name: "Use an app password instead" });
    await expect(appPassword).toBeHidden();
    await capture(page, `b-email-form-${suffix}`);
    await panel.locator("summary").filter({ hasText: "Advanced" }).click();
    await expect(appPassword).toBeVisible();
    await expect(panel.getByLabel("IMAP server")).toHaveValue("imap.gmail.com");
    await capture(page, `b-email-form-servers-${suffix}`);
  });

  test(`integrations slack (${suffix})`, async ({ page }) => {
    await openSettings(page, "slack", theme, width);
    const panel = servicePanel(page, "slack");
    await expect(panel.getByText("Acme", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Add workspace" }).click();
    await expect(panel.getByRole("button", { name: "Sign in with Slack" })).toBeVisible();
    await panel.getByRole("switch", { name: "Use a bot token instead" }).click();
    await panel.getByText("How to get a bot token").click();
    await expect(panel.getByText("channels:read", { exact: false })).toBeVisible();
    await capture(page, `c-slack-${suffix}`);
  });

  test(`services list shows every service at once (${suffix})`, async ({ page }) => {
    // With no requested service the first enabled row opens by default.
    await openSettings(page, "none", theme, width);
    const services = messageServices(page);
    await expect(services.locator('[data-service="email"]')).toBeVisible();
    await expect(services.locator('[data-service="slack"]')).toBeVisible();
    await expect(page.locator('[data-service="discord"]')).toHaveCount(0);
    await expect(page.locator('[data-service="teams"]')).toHaveCount(0);
    // The work services have their own group above the message services.
    await expect(
      page.getByRole("list", { name: "Inbox" }).locator('[data-service="github"]'),
    ).toBeVisible();
    // Every service shows its connection state without opening anything: its action names it.
    await expect(
      services.locator('[data-service="email"]').getByRole("button", { name: "Manage" }),
    ).toBeVisible();
    await capture(page, `h-services-${suffix}`);
  });

  test(`mail and Slack have their own tabs (${suffix})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?view=messages&theme=${theme}`, { waitUntil: "domcontentloaded" });
    const tabs = page.getByRole("tablist", { name: "Inbox source" }).getByRole("tab");
    await expect(tabs).toHaveText(["GitHub", "Mail", "Slack", "Discord", "Microsoft Teams"]);
    const list = page.getByRole("list", { name: "Conversations" });
    const roadmap = list.getByRole("button", { name: /Q4 roadmap review/ });
    const design = list.getByRole("button", { name: /#design-reviews/ });
    const archiveError = page.getByText(/Could not refresh Archive/);
    await expect(roadmap).toBeVisible();
    await expect(archiveError).toBeVisible();
    await expect(design).toHaveCount(0);
    await capture(page, `i-source-mail-${suffix}`, false);

    const slack = tabs.filter({ hasText: "Slack" });
    await slack.click();
    await expect(design).toBeVisible();
    await expect(roadmap).toHaveCount(0);
    await expect(archiveError).toHaveCount(0);
    await expect(slack).toBeFocused();
    await capture(page, `i-source-slack-${suffix}`, false);

    await tabs.filter({ hasText: "Mail" }).click();
    await expect(roadmap).toBeVisible();
    await expect(design).toHaveCount(0);
  });

  test(`mailbox scope keeps lists and search separate (${suffix})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?view=messages&theme=${theme}`);
    const picker = page.getByRole("button", { name: /^Account:/ });
    const list = page.getByRole("list", { name: "Conversations" });
    const work = list.getByRole("button", { name: /Q4 roadmap review/ });
    const personal = list.getByRole("button", { name: /Your order has shipped/ });
    const search = page.getByRole("textbox", { name: "Filter conversations" });
    const tabs = page.getByRole("tablist", { name: "Inbox source" });
    const clippedLabels = await tabs
      .getByRole("tab")
      .evaluateAll((items) => items.some((item) => item.scrollWidth > item.clientWidth));
    expect(clippedLabels).toBe(false);
    const choose = async (name: string) => {
      await picker.click();
      await page.getByRole("option", { name, exact: true }).click();
    };

    await expect(picker).toHaveAccessibleName("Account: All mail accounts");
    await expect(work).toBeVisible();
    await expect(personal).toBeVisible();
    await choose("Work · work@example.com");
    await expect(work).toBeVisible();
    await expect(personal).toHaveCount(0);
    await expect(page.getByText(/Could not refresh Archive/)).toHaveCount(0);
    await search.fill("roadmap");
    await capture(page, `mailbox-work-${suffix}`, false);

    await choose("me@example.org");
    await expect(search).toHaveValue("");
    await expect(personal).toBeVisible();
    await expect(work).toHaveCount(0);
    await choose("Work · work@example.com");
    await expect(search).toHaveValue("roadmap");
    await expect(work).toBeVisible();

    await choose("All mail accounts");
    await expect(search).toHaveValue("");
    await expect(work).toBeVisible();
    await expect(personal).toBeVisible();
  });

  for (const [source, row, text] of [
    ["email", /Your order has shipped/, "Siparişiniz hazır 🎉"],
    ["slack", /#design-reviews/, "🟢 Build passed"],
  ] as const) {
    test(`${source} content is readable (${suffix})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${fixture}?view=messages&source=${source}&theme=${theme}`, {
        waitUntil: "domcontentloaded",
      });
      const list = page.getByRole("list", { name: "Conversations" });
      await list.getByRole("button", { name: row }).click();
      await expect(page.getByText(text)).toBeVisible();
      await capture(page, `j-content-${source}-${suffix}`, false);
    });
  }

  test(`newsletter layout and inline images stay readable (${suffix})`, async ({ page }) => {
    const requestedTracking: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("mail-tracking.example")) requestedTracking.push(request.url());
    });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?view=messages&source=email&theme=${theme}&htmlReader=true`);
    await page.getByRole("button", { name: "Account: All mail accounts" }).click();
    await page.getByRole("option", { name: "me@example.org", exact: true }).click();
    await page
      .getByRole("list", { name: "Conversations" })
      .getByRole("button", { name: /Your order has shipped/ })
      .click();

    await expect(page.getByRole("heading", { name: "Your delivery is on its way" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Track package" })).toBeVisible();
    const logo = page.getByRole("img", { name: "Store logo" });
    await expect(logo).toBeVisible();
    await expect
      .poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(32);
    expect(requestedTracking).toEqual([]);
    await capture(page, `reader-newsletter-${suffix}`, false);

    const plain = page.locator("details").filter({ hasText: "Plain text" });
    await expect(plain.getByRole("button", { name: /https:\/\/shop\.example\.com/ })).toBeHidden();
    await plain.locator("summary").click();
    await expect(plain.getByRole("button", { name: /https:\/\/shop\.example\.com/ })).toBeVisible();
  });

  for (const [source, name] of [
    ["email", "mail"],
    ["slack", "Slack"],
  ] as const) {
    for (const [state, text] of [
      ["empty", "No conversations yet."],
      ["disconnected", `No ${name} account connected`],
    ] as const) {
      test(`${source} ${state} state (${suffix})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${fixture}?view=messages&source=${source}&state=${state}&theme=${theme}`, {
          waitUntil: "domcontentloaded",
        });
        await expect(page.getByText(text)).toBeVisible();
        await capture(page, `k-${state}-${source}-${suffix}`, false);
      });
    }
  }

  test(`messages list and thread (${suffix})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?view=messages&theme=${theme}`, { waitUntil: "domcontentloaded" });
    const list = page.getByRole("list", { name: "Conversations" });
    await expect(list.getByRole("button", { name: /Q4 roadmap review/ })).toBeVisible();
    await expect(page.getByText(/Could not refresh Archive/)).toBeVisible();
    if (width === 800) await capture(page, `g-messages-list-${suffix}`, false);
    await list.getByRole("button", { name: /Q4 roadmap review/ }).click();
    const thread = page.getByRole("region", { name: "Q4 roadmap review — action items" });
    const messages = thread.getByRole("list", { name: "Messages" });
    const cards = messages.getByRole("article");
    await expect(cards).toHaveCount(5);
    await expect(cards.first()).toHaveAccessibleName("Priya Raman");
    await expect(cards.first()).toContainText("priya.raman@example.com");
    await expect(cards.nth(1)).toHaveAccessibleName("You");
    await expect(cards.last().locator("details")).toHaveCount(0);
    await expect(
      cards.last().locator("p").filter({ hasText: "Attached the final deck" }),
    ).toHaveCount(1);
    await expect(cards.last()).toContainText("Q4-roadmap-review-final-v3-with-appendix.pdf");
    await expect(page.getByRole("textbox", { name: "Reply" })).toContainText("timeline works");
    const cardWidths = await cards.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().width),
    );
    expect(new Set(cardWidths).size).toBe(1);
    await capture(
      page,
      width === 800 ? `g-messages-detail-${suffix}` : `f-messages-${suffix}`,
      false,
    );
  });
}

for (const { theme, width } of themeByWidth(widths)) {
  test(`mail composer supports rich drafts and retry (${theme}-${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture}?view=messages&theme=${theme}&state=mail-composer`);
    await page.getByRole("button", { name: "New message" }).click();
    const dialog = page.getByRole("dialog", { name: "New message" });
    await dialog.getByRole("button", { name: "From" }).click();
    await page.getByRole("option", { name: /me@example\.org/ }).click();
    await dialog.getByRole("textbox", { name: "To", exact: true }).fill("person@example.com");
    await dialog.getByRole("textbox", { name: "Subject" }).fill("December update");
    await dialog.getByRole("button", { name: "Cc · Bcc" }).click();
    await dialog.getByRole("textbox", { name: "Bcc" }).fill("private@example.net");
    const editor = dialog.getByRole("textbox", { name: "Message" });
    expect((await dialog.boundingBox())?.width).toBeGreaterThan(740);
    expect((await editor.boundingBox())?.height).toBeGreaterThan(180);
    await editor.fill("Formatting sample");
    await editor.press("Control+a");
    await dialog.getByRole("button", { name: "Heading", exact: true }).click();
    await expect(editor.locator("h2")).toHaveText("Formatting sample");
    await dialog.getByRole("button", { name: "Quote", exact: true }).click();
    await expect(editor.locator("blockquote")).toHaveText("Formatting sample");
    await editor.press("Control+a");
    await dialog.getByRole("button", { name: "Strikethrough", exact: true }).click();
    await expect(editor.locator("s, strike")).toHaveText("Formatting sample");
    for (let action = 0; action < 3; action += 1) {
      await dialog.getByRole("button", { name: "Undo", exact: true }).click();
    }
    await expect(editor.locator("h2, blockquote, s, strike")).toHaveCount(0);
    await editor.fill("Read the update");
    await editor.press("Control+a");
    await dialog.getByRole("button", { name: "Bold" }).click();
    await expect(editor.locator("b, strong")).toHaveText("Read the update");
    await editor.press("Control+a");
    await dialog.getByRole("button", { name: "Underline" }).click();
    await expect(editor.locator("u")).toHaveText("Read the update");
    await dialog.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(editor.locator("u")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Redo", exact: true }).click();
    await expect(editor.locator("u")).toHaveText("Read the update");
    await editor.press("Control+a");
    await dialog.getByRole("button", { name: "Link", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Link address" }).fill("https://example.org/update");
    await dialog.getByRole("button", { name: "Insert", exact: true }).click();
    await expect(editor.getByRole("link", { name: "Read the update" })).toHaveAttribute(
      "href",
      "https://example.org/update",
    );
    await editor.press("End");
    await editor.press("Enter");
    await dialog.locator('input[type="file"][accept]').setInputFiles({
      name: "bycoda.png",
      mimeType: "image/png",
      buffer: await readFile(
        theme === "dark"
          ? "public/brand/bycoda/logo-horizontal-tea-red-dark.png"
          : "public/brand/bycoda/logo-horizontal-tea-red.png",
      ),
    });
    await dialog.locator('input[type="file"]:not([accept])').setInputFiles({
      name: "report.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Prepared attachment"),
    });
    await expect(editor.getByRole("img", { name: "bycoda.png" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "New message" }).click();
    await expect(dialog.getByRole("textbox", { name: "Bcc" })).toHaveValue("private@example.net");
    await expect(editor.locator("b, strong").first()).toContainText("Read the update");
    await expect(editor.getByRole("img", { name: "bycoda.png" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Remove report.txt" })).toBeVisible();
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: `${composeCaptures}/new-${theme}-${width}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog.getByText("The email was not sent.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Remove report.txt" })).toBeVisible();
    await editor.press("Control+Enter");
    await expect(dialog).toHaveCount(0);

    const list = page.getByRole("list", { name: "Conversations" });
    await list.getByRole("button", { name: /Q4 roadmap review/ }).click();
    const reply = page.getByRole("textbox", { name: "Reply" });
    await expect(page.getByText("From Work · work@example.com", { exact: true })).toBeVisible();
    await expect(reply).toContainText("timeline works");
    await expect(
      page
        .getByRole("list", { name: "Messages" })
        .getByText("Attached the final deck. Can you confirm the timeline before Friday?", {
          exact: true,
        }),
    ).toBeInViewport({ ratio: 1 });
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: `${composeCaptures}/reply-${theme}-${width}.png`,
      animations: "disabled",
    });
    await reply.fill("The reply can use the original recipient.");
    await reply.press("Control+Enter");
    await expect(
      page
        .getByRole("list", { name: "Messages" })
        .getByText("The reply can use the original recipient.", { exact: true }),
    ).toBeVisible();

    const attempts = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("fixture-mail-attempts") ?? "[]"),
    );
    expect(attempts).toHaveLength(3);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts[0]).toMatchObject({
      command: "messaging_send_mail",
      accountId: "email-me",
      body: "Read the update",
      mail: {
        to: ["person@example.com"],
        bcc: ["private@example.net"],
        subject: "December update",
        html: expect.stringContaining("cid:"),
        attachments: [
          { filename: "bycoda.png", contentType: "image/png", contentId: expect.any(String) },
          {
            filename: "report.txt",
            contentType: "text/plain",
            base64: Buffer.from("Prepared attachment").toString("base64"),
          },
        ],
      },
    });
    expect(attempts[0].mail.html).toContain("<u>");
    expect(attempts[0].mail.html).toContain('href="https://example.org/update"');
    expect(attempts[2]).toMatchObject({
      command: "messaging_reply",
      accountId: "email-work",
      threadId: "roadmap",
    });
    expect(attempts[2].mail.to).toBeUndefined();
  });
}

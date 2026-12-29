import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { CONTINUE_PROMPT } from "../../../src/features/sessions/model/userPromptText";
import {
  PANE_MATRIX,
  expectLayoutContracts,
  openPane,
  themeByWidth,
} from "../support/uiLayoutAssertions";

// Fixture evidence for the composer reading mode (V2-001). Captures are written
// only when V2_CAPTURE is set; the assertions always run.
const captureDir = process.env.V2_CAPTURE_DIR ?? "temp/verification/v2-001";
const DRAFT_HEIGHT_LIMIT = 224;
if (process.env.V2_CAPTURE) mkdirSync(captureDir, { recursive: true });
async function capture(page: Page, name: string) {
  if (process.env.V2_CAPTURE) {
    const folder = process.env.V2_CAPTURE_DIR
      ? `${captureDir}/${test.info().project.name}`
      : captureDir;
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/${name}.png` });
  }
}

type Fixture = { events: { sends: number; stops: number; lastMessage: string } };
const fixtureEvents = (page: Page) =>
  page.evaluate(() => (window as unknown as { compactFixture: Fixture }).compactFixture.events);
const stream = async (page: Page, chunks: number) => {
  // The page sets this in an effect, which can run after its load event.
  await page.waitForFunction(() => "compactFixture" in window);
  await page.evaluate(
    (count) =>
      (
        window as unknown as { compactFixture: { stream: (chunks: number) => void } }
      ).compactFixture.stream(count),
    chunks,
  );
};
const finish = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { compactFixture: { finish: () => void } }).compactFixture.finish(),
  );

const url = (query: Record<string, string> = {}, light = false) => {
  const params = new URLSearchParams(query);
  if (light) params.set("light", "");
  return `/tests/browser/chat/composer-compact.html?${params}`;
};
const scroller = (page: Page) => page.locator(".agent-transcript");
const reading = (page: Page) => page.locator("[data-composer][data-composer-reading]");
const field = (page: Page) => page.locator("[data-composer] textarea");

test("message suggestion appears on opening a partially loaded stopped session", async ({
  page,
}) => {
  await page.goto(url({ turns: "2", partial: "1", "owner-stopped": "1" }, false));
  await expect(
    page.locator("[data-composer] [role=status]").filter({ hasText: "Şimdi performans" }),
  ).toBeVisible();
  await expect(field(page)).toHaveValue("");
});

for (const width of [360, 920])
  test(`message suggestion accepts Tab without sending at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(url({ turns: "2" }, width === 360));
    const input = field(page);
    await expect(input).toBeVisible();
    await input.focus();
    await stream(page, 1);
    await expect(scroller(page)).toContainText("Streaming words");
    await finish(page);
    const ghost = page
      .locator("[data-composer] [role=status]")
      .filter({ hasText: "Şimdi performans" });
    await expect(ghost).toBeVisible();
    await expect(input).toHaveValue("");
    await expect(ghost.locator("kbd")).toBeInViewport();
    await expect(ghost.locator("kbd")).toHaveText("⇥ Tab");
    const hint = ghost.locator(":scope > span").first();
    await expect(hint).toHaveCSS("opacity", "0.55");
    await expect(ghost.locator("kbd")).toHaveCSS("opacity", "1");
    await input.fill("Şimdi ");
    await expect(input).toHaveCSS("opacity", "1");
    await expect(hint).toHaveCSS("opacity", "0.55");
    await input.press("Tab");
    await expect(input).toHaveValue(
      "Şimdi performans problemleri devam ediyor mu kontrol eder misin?",
    );
    await expect(ghost).toHaveCount(0);
    await expect(input).toBeFocused();
  });

test("printed questions stay in the composer and preserve the existing draft", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto(url({ "printed-questions": "", draft: "short", turns: "2" }));
  await expect(field(page)).toHaveValue("Summarise the failing tests");
  await stream(page, 1);
  const composer = page.locator("[data-composer]");
  const dock = composer.locator("[data-composer-question-dock]");
  const next = composer.getByRole("button", { name: "Next", exact: true });
  await expect(scroller(page)).toContainText("Choose three preferences");
  await expect(scroller(page)).not.toContainText("How should the list");
  await expect(dock).toHaveCount(0);
  await finish(page);
  await expect(dock).toContainText("How should the list");
  await expect(dock).not.toContainText("How should editing");
  await expect(scroller(page)).not.toContainText("Where should the test");
  await expect(next).toBeInViewport();
  await capture(page, "printed-questions");
  await dock.getByText("One row per item").click();
  await next.click();
  await dock.getByText("Side panel", { exact: true }).click();
  await next.click();
  await dock.getByText("Last tab", { exact: true }).click();
  await composer.getByRole("button", { name: "Send answer", exact: true }).click();
  await expect(dock).toHaveCount(0);
  await expect(field(page)).toHaveValue("Summarise the failing tests");
  const answeredCard = scroller(page).locator("[data-question-answer]");
  await expect(answeredCard).toHaveCount(1);
  await expect(answeredCard).toContainText("Answered");
  await expect(answeredCard).toContainText("How should the list");
  await expect(answeredCard).toContainText("One row per item — Keep the filter");
  await expect(answeredCard).toContainText("How should editing");
  await expect(answeredCard).toContainText("Side panel");
  await expect(answeredCard).toContainText("Where should the test go?");
  await expect(answeredCard).toContainText("Last tab");
  await expect(scroller(page)).not.toContainText("[1]");
  await expect(scroller(page)).not.toContainText("[2]");
  await capture(page, "printed-questions-answered");
  expect(await fixtureEvents(page)).toMatchObject({
    sends: 1,
    lastMessage: "1) [1] One row per item — Keep the filter\n2) [2] Side panel\n3) [2] Last tab",
  });
});

for (const width of [1280, 800, 320]) {
  test(`expanded composer formats the same draft and Escape never stops a running turn at ${width}px`, async ({
    page,
  }) => {
    for (const light of [false, true]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url({ draft: "short" }, light));
      const draft = field(page);
      const workspace = page.locator("[data-composer-workspace]");
      const expand = workspace.getByRole("button", { name: "Expand", exact: true });
      const id = `${width}-${light ? "light" : "dark"}`;
      await expect(draft).toHaveValue("Summarise the failing tests");
      await capture(page, `compact-${id}`);
      await expand.click();
      const editor = page.locator("[data-composer-inline-input]");
      await expect(editor).toBeFocused();
      await editor.press("Control+a");
      await expect.poll(() => editor.evaluate((el) => el.clientHeight)).toBeGreaterThan(300);
      await page.getByRole("button", { name: "Bold", exact: true }).click();
      await expect(draft).toHaveValue("**Summarise the failing tests**");
      const toolbar = page.getByRole("group", { name: "Markdown formatting" });
      await toolbar.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(draft).toHaveValue("Summarise the failing tests");
      await toolbar.getByRole("button", { name: "Redo", exact: true }).click();
      await expect(draft).toHaveValue("**Summarise the failing tests**");
      await editor.press("Control+End");
      await editor.press("Enter");
      await page.keyboard.insertText("Include the command and relevant logs.");
      await stream(page, 1);
      await expect(workspace.getByRole("button", { name: "Collapse", exact: true })).toBeVisible();
      await capture(page, `expanded-${id}`);
      await expect(page.locator("[data-composer-box]")).toBeInViewport({ ratio: 0.99 });
      await editor.press("Escape");
      await expect(expand).toBeVisible();
      await expect(draft).toHaveValue(
        "**Summarise the failing tests**\nInclude the command and relevant logs.",
      );
      expect(await fixtureEvents(page)).toMatchObject({ sends: 0, stops: 0 });
      await expand.click();
      await finish(page);
      await editor.press("Control+Enter");
      await expect.poll(async () => (await fixtureEvents(page)).sends).toBe(1);
    }
  });
}

test("expanded composer edits rendered Markdown across paragraphs without exposing syntax", async ({
  page,
}) => {
  await page.goto(url({ turns: "1" }));
  const draft = field(page);
  const text = "First paragraph\n\nSecond paragraph\n\n- Item one\n- Item two";
  await draft.fill(text);
  const workspace = page.locator("[data-composer-workspace]");
  await workspace.getByRole("button", { name: "Expand", exact: true }).click();
  const editor = page.locator("[data-composer-inline-input]");
  await expect(editor).toBeFocused();
  await editor.press("Control+a");
  const bold = page.getByRole("button", { name: "Bold", exact: true });
  await bold.click();
  await expect(draft).toHaveValue(
    "**First paragraph**\n\n**Second paragraph**\n\n- **Item one**\n- **Item two**",
  );
  await expect(editor.locator('[data-draft-markdown="strong"]')).toHaveCount(4);
  await expect(editor).not.toContainText("**");
  await bold.click();
  await expect(draft).toHaveValue(text);
  await editor.press("Control+a");
  await page.keyboard.insertText(
    "# Summary\n\n**Result** and `T007` with [details](https://example.com/doc)\n\n- Check the logs",
  );
  await expect(editor).not.toContainText("https://");
  await expect(editor).not.toContainText("**");
  await expect(editor.locator('[data-draft-markdown="link"]')).toHaveText("details");
  await editor.getByText("details", { exact: true }).click();
  await page
    .getByRole("group", { name: "Markdown formatting" })
    .getByRole("button", { name: "Link", exact: true })
    .click();
  await expect(editor).toContainText("https://example.com/doc");
  await page.keyboard.insertText("https://example.com/updated");
  await expect(draft).toHaveValue(/\[details\]\(https:\/\/example.com\/updated\)/);
  await editor.press("Control+End");
  await expect(editor).not.toContainText("https://");
  await capture(page, "expanded-rendered");
  await editor.getByText("Result", { exact: true }).click();
  await page.keyboard.insertText("X");
  await expect(draft).toHaveValue(/\*\*R\w*X\w*t\*\*/);
  await expect(editor).not.toContainText("**");
  await editor.press("Escape");
  await workspace.getByRole("button", { name: "Expand", exact: true }).click();
  await editor.press("Control+z");
  await expect(draft).toHaveValue(
    /\*\*Result\*\* and `T007` with \[details\]\(https:\/\/example.com\/updated\)/,
  );
});

test("expanded composer renders older cross-paragraph bold drafts without rewriting the source", async ({
  page,
}) => {
  await page.goto(url({ turns: "1" }));
  const original =
    "Intro\n\n**First `T007`\n\nSecond\n\n• Third\n\nLast [details](https://example.com/doc)**";
  await field(page).fill(original);
  await page
    .locator("[data-composer-workspace]")
    .getByRole("button", { name: "Expand", exact: true })
    .click();
  const editor = page.locator("[data-composer-inline-input]");
  await expect(editor).toBeFocused();
  await expect(editor).not.toContainText("**");
  await expect(editor.getByText("Second", { exact: true })).toHaveAttribute(
    "data-draft-markdown",
    "strong",
  );
  await expect(field(page)).toHaveValue(original);
  await editor.press("Escape");
  await expect(field(page)).toHaveValue(original);
});

test("expanded composer focuses from blank space and appends after existing text", async ({
  page,
}) => {
  await page.goto(url({ turns: "1" }));
  await page
    .locator("[data-composer-workspace]")
    .getByRole("button", { name: "Expand", exact: true })
    .click();
  const editor = page.locator("[data-composer-inline-input]");
  await expect(editor).toBeFocused();
  const area = page.locator("[data-composer-editor]");
  for (const [x, y, letter, expected] of [
    [0.5, 0.5, "a", "a"],
    [0.5, 0.94, "b", "ab"],
    [0.99, 0.94, "c", "abc"],
  ] as const) {
    await editor.press("Control+Home");
    await editor.blur();
    await expect(editor).not.toBeFocused();
    const box = (await area.boundingBox())!;
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    await expect(editor).toBeFocused();
    await page.keyboard.type(letter);
    await expect(field(page)).toHaveValue(expected);
  }
});

test("expanded composer renders Markdown typed into an empty message", async ({ page }) => {
  await page.goto(url({ turns: "1" }));
  await page
    .locator("[data-composer-workspace]")
    .getByRole("button", { name: "Expand", exact: true })
    .click();
  const editor = page.locator("[data-composer-inline-input]");
  await expect(editor).toBeFocused();
  await page.keyboard.type("**Hello**");
  await expect(editor.locator('[data-draft-markdown="strong"]')).toHaveText("Hello");
  await expect(editor).not.toContainText("**");
  await expect(field(page)).toHaveValue("**Hello**");
  await editor.press("Backspace");
  await expect(field(page)).toHaveValue("**Hell**");
  await expect(editor).not.toContainText("**");
  await editor.press("Control+Home");
  await editor.press("Delete");
  await expect(field(page)).toHaveValue("**ell**");
  await editor.press("Delete");
  await editor.press("Delete");
  await editor.press("Delete");
  await expect(field(page)).toHaveValue("");
});

test("expanded composer keeps inline attachments through formatting and collapse", async ({
  page,
}) => {
  await page.goto(url({ clipboardRoundTrip: "" }));
  const input = page.locator("[data-composer-inline-input]");
  await expect(input).toBeVisible();
  const original = await field(page).inputValue();
  await page
    .locator("[data-composer-workspace]")
    .getByRole("button", { name: "Expand", exact: true })
    .click();
  await input.press("Control+Home");
  await page.getByRole("button", { name: "Heading", exact: true }).click();
  await expect(field(page)).toHaveValue(`# ${original}`);
  await input.press("Escape");
  await expect(page.locator("[data-composer-expanded]")).toHaveCount(0);
  await expect(input).toBeVisible();
  await expect(field(page)).toHaveValue(`# ${original}`);
});

test("the composer primary action resumes an owner-stopped turn", async ({ page }) => {
  const composer = page.locator("[data-composer]");
  const resume = composer.getByRole("button", { name: "Resume", exact: true });
  const send = composer.getByRole("button", { name: "Send", exact: true });
  const openStoppedTurn = (light = false) =>
    page.goto(url({ "owner-stopped": "", turns: "1" }, light));
  for (const width of [1280, 800]) {
    for (const light of [false, true]) {
      await page.setViewportSize({ width, height: 800 });
      await openStoppedTurn(light);
      await capture(page, `stopped-resume-${width}-${light ? "light" : "dark"}`);
      await expect(
        page.locator("[data-transcript-reply]").getByText("Stopped by you", { exact: true }),
      ).toBeVisible();
      await expect(page.locator("[data-interrupted-turn]")).toHaveCount(0);
      await expect(resume).toBeEnabled();
      await expect(send).toHaveCount(0);
      await field(page).fill("Send a new message");
      await expect(send).toBeEnabled();
      await expect(resume).toHaveCount(0);
      await field(page).clear();
      await expect(resume).toBeEnabled();
    }
  }

  await resume.click();
  await expect(composer.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  expect(await fixtureEvents(page)).toMatchObject({ sends: 1, lastMessage: CONTINUE_PROMPT });

  await openStoppedTurn();
  await field(page).press("Enter");
  await expect(composer.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  expect(await fixtureEvents(page)).toMatchObject({ sends: 1, lastMessage: CONTINUE_PROMPT });

  await openStoppedTurn();
  await field(page).fill("Send a new message");
  await send.click();
  expect(await fixtureEvents(page)).toMatchObject({ sends: 1, lastMessage: "Send a new message" });

  await page.goto(url({ "owner-stopped": "", attach: "context.txt", turns: "1" }));
  await expect(send).toBeEnabled();
  await expect(resume).toHaveCount(0);

  await page.goto(url({ "owner-stopped": "", "no-provider": "", turns: "1" }));
  await expect(resume).toHaveCount(0);
  await expect(send).toBeDisabled();
  await expect(page.locator("[data-interrupted-turn]")).toHaveCount(0);

  await page.goto(url({ "owner-stopped": "", "send-blocked": "", turns: "1" }));
  await expect(resume).toBeDisabled();
  await field(page).press("Enter");
  expect(await fixtureEvents(page)).toMatchObject({ sends: 0 });
});

async function expectWorkspaceAlignment(page: Page) {
  const row = page.locator("[data-composer-workspace-controls]");
  const labels = [];
  for (const label of ["This computer", "Current checkout", "main", "Also work in"]) {
    const text = row.getByText(label, { exact: true });
    await expect(text).toBeVisible();
    labels.push(await text.elementHandle());
  }
  // The empty chat can settle into its centered position between browser calls.
  // Compare all four controls in the same layout frame.
  const metrics = await page.evaluate(
    (nodes) =>
      nodes.map((node) => {
        const control = node.closest("button") ?? node.parentElement!;
        const glyph = control.querySelector("svg")!;
        const icon = glyph.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          label: node.textContent,
          appearance: {
            font: style.fontSize,
            family: style.fontFamily,
            weight: style.fontWeight,
            icon: [icon.width, icon.height, getComputedStyle(glyph).strokeWidth],
            height: control.getBoundingClientRect().height,
          },
          center: box.y + box.height / 2,
          iconCenter: icon.y + icon.height / 2,
          gap: box.left - icon.right,
          inset: icon.left - control.getBoundingClientRect().left,
        };
      }),
    labels,
  );
  for (const item of metrics) {
    expect(item.appearance, item.label ?? "").toEqual(metrics[0].appearance);
    expect.soft(Math.abs(item.center - metrics[0].center)).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(item.iconCenter - item.center)).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(item.gap - metrics[0].gap)).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(item.inset - metrics[0].inset)).toBeLessThanOrEqual(1);
  }
}

test("the composer shows the current computer aligned with the workspace controls", async ({
  page,
}) => {
  for (const width of [1280, 800]) {
    for (const light of [false, true]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url({ workspaceChips: "", turns: "2", sendingSteer: "" }, light));
      const location = page
        .locator("[data-composer-workspace]")
        .getByText("This computer", { exact: true });
      await expect(location).toBeVisible();
      await expect(page.locator("[data-composer-chip='checkout']")).toHaveCount(0);
      await expect(location.locator(".lucide-monitor-smartphone")).toHaveCount(0);
      await expect(page.getByText("Remote connection", { exact: true })).toHaveCount(0);
      await capture(page, `session-location-${width}-${light ? "light" : "dark"}`);
      await expectWorkspaceAlignment(page);
    }
  }
});

test("workspace controls stay aligned at compact and touch densities", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  for (const density of ["compact", "touch"]) {
    await page.goto(url({ workspaceChips: "", turns: "2", density }));
    await expectWorkspaceAlignment(page);
  }
});

test("Fable credit refusals warn and suggest a model from the chat catalog", async ({ page }) => {
  for (const width of [1280, 800]) {
    for (const light of [false, true]) {
      await page.setViewportSize({ width, height: 800 });
      const state = width === 1280 ? "live" : "saved";
      await page.goto(url({ credits: state, draft: "short" }, light));
      const notice = page.locator("[data-transcript-reply] [data-usage-limit]");
      await expect(notice).toHaveAttribute("data-notice-kind", "warning");
      await expect(notice.getByText("Usage credits required", { exact: true })).toBeVisible();
      if (state === "saved") {
        await expect(notice.getByText(/Switch to another model to continue\./)).toBeVisible();
        await expect(
          notice.getByRole("button", { name: "Claude Opus 5.5", exact: true }),
        ).toBeVisible();
      } else {
        await expect(
          notice.getByText("Try Claude Opus 5.5 or choose another model.", { exact: true }),
        ).toBeVisible();
      }
      await expect(notice.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
      await expect(notice.getByText("Reset time unknown", { exact: true })).toHaveCount(0);
      await capture(page, `credit-warning-${width}-${light ? "light" : "dark"}`);
      await notice.getByRole("button", { name: "Switch model", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Model and settings" });
      await expect(picker).toBeVisible();
      if (state === "saved") {
        await picker.getByRole("option", { name: /Opus 5\.5/ }).click();
        await expect(notice.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
        await expect(field(page)).toHaveValue("Summarise the failing tests");
      }
    }
  }
});

test("the session composer places text immediately after a pasted link", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Clipboard permissions are required");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(url());
  const address =
    "http://localhost:3000/dashboard/user/user-authorization-operations?view=permissions";
  const draft = `${address} üzerinden`;
  await field(page).focus();
  await page.evaluate((text) => navigator.clipboard.writeText(text), draft);
  await page.keyboard.press("ControlOrMeta+v");
  const editor = page.locator("[data-composer-inline-input]");
  const link = editor.getByRole("link", { name: address });
  await expect(link).toBeVisible();
  const gap = await link.evaluate((chip) => {
    const walker = document.createTreeWalker(chip.parentElement!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const start = node.textContent!.indexOf("üzerinden");
      if (start === -1) continue;
      const word = document.createRange();
      word.setStart(node, start);
      word.setEnd(node, node.textContent!.length);
      return word.getBoundingClientRect().left - chip.getBoundingClientRect().right;
    }
    throw new Error("Missing text after the link");
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(8);
  await expect(field(page)).toHaveValue(draft);
});

for (const light of [false, true]) {
  test(`access stays in the model panel and narrow controls share one row (${light ? "light" : "dark"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url({ draft: "short" }, light));
    await expect(field(page)).toHaveValue("Summarise the failing tests");
    await stream(page, 1);
    const composer = page.locator("[data-composer]");
    const directAccess = composer.locator("[data-access-picker-trigger]");
    const model = composer.locator("[data-model-picker-presentation]");
    const panel = page.getByRole("dialog", { name: "Model and settings" });
    const panelAccess = panel.locator("[data-access-picker-trigger]");
    const accessOptions = page.getByRole("dialog", { name: "Access options" });
    const add = composer.getByRole("button", { name: "Upload file" });
    const steer = composer.getByRole("button", { name: "Steer", exact: true });
    const theme = light ? "light" : "dark";

    await expect(directAccess).toBeVisible();
    await model.click();
    await expect(panelAccess).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Mode", exact: true })).toHaveCount(0);
    await capture(page, `access-${theme}-1280`);
    await page.keyboard.press("Escape");
    await directAccess.click();
    await expect(accessOptions).toBeVisible();
    await accessOptions.getByRole("option", { name: /Full access/ }).click();
    await expect(directAccess).toHaveAccessibleName("Full access");

    await page.setViewportSize({ width: 800, height: 800 });
    await composer.evaluate((element) => (element.style.maxInlineSize = "22rem"));
    // A mode other than the default stays in sight beside the model, as its icon alone.
    await expect(directAccess).toBeVisible();
    await expect(directAccess.getByText("Full access")).toBeHidden();
    for (const control of [directAccess, add, steer]) {
      const modelBox = (await model.boundingBox())!;
      const controlBox = (await control.boundingBox())!;
      expect(
        Math.abs(modelBox.y + modelBox.height / 2 - controlBox.y - controlBox.height / 2),
      ).toBeLessThan(2);
    }
    await capture(page, `toolbar-${theme}-800`);
    await model.click();
    await expect(panelAccess).toBeVisible();
    await expect(panelAccess).toHaveAccessibleName("Full access");
    await panelAccess.click();
    await expect(accessOptions).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(accessOptions).toBeHidden();
    await expect(panelAccess).toBeFocused();
    await panelAccess.click();
    await accessOptions.getByRole("option", { name: /Supervised/ }).click();
    await expect(panelAccess).toHaveAccessibleName("Supervised");
    await expect(directAccess).toBeHidden();
    await expect(
      panel.locator("[data-model-setting-help]").locator("[data-access-picker-trigger]"),
    ).toHaveCount(0);
    await panel.getByRole("tab", { name: "Agents" }).click();
    await expect(panelAccess).toHaveCount(0);
    await panel.getByRole("tab", { name: "Settings" }).click();
    const mode = panel.getByRole("button", { name: "Mode", exact: true });
    await expect(panelAccess).toBeVisible();
    await expect(mode).toBeVisible();
    const accessBounds = (await panelAccess.boundingBox())!;
    const modeBounds = (await mode.boundingBox())!;
    expect(modeBounds.y - (accessBounds.y + accessBounds.height)).toBeGreaterThanOrEqual(9);
    await capture(page, `access-${theme}-800`);
    await mode.click();
    const modeMenu = page.getByRole("menu", { name: "Mode", exact: true });
    await expect(modeMenu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modeMenu).toBeHidden();
    await expect(mode).toBeFocused();
    await mode.click();
    // Operator and Orchestrator are off and hidden, so Plan mode is the one to pick.
    await expect(modeMenu.getByText("Operator", { exact: true })).toHaveCount(0);
    await modeMenu.getByText("Plan mode", { exact: true }).click();
    await page.keyboard.press("Escape");
    const activeMode = composer.getByRole("button", { name: "Turn off Plan mode" });
    await expect(activeMode).toBeVisible();
    await expect(activeMode).toHaveText("");
    await capture(page, `mode-${theme}-800`);
    await activeMode.click();
    await expect(activeMode).toHaveCount(0);
    await expect(field(page)).toHaveValue("Summarise the failing tests");
  });
}

for (const light of [false, true]) {
  test(`Stop stays beside the follow-up actions in a narrow composer (${light ? "light" : "dark"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url({ draft: "short" }, light));
    await expect(field(page)).toHaveValue("Summarise the failing tests");
    await stream(page, 1);
    const composer = page.locator("[data-composer]");
    const stop = composer.getByRole("button", { name: "Stop", exact: true });
    const queue = composer.getByRole("button", { name: "Queue message", exact: true });
    const steer = composer.getByRole("button", { name: "Steer", exact: true });
    await expect(queue).toBeVisible();
    await expect(steer).toBeVisible();
    await expect(stop).toBeVisible();
    await capture(page, `follow-up-${light ? "light" : "dark"}-1280`);

    await page.setViewportSize({ width: 800, height: 800 });
    await composer.evaluate((element) => (element.style.maxInlineSize = "22rem"));
    await expect(queue).toBeVisible();
    await expect(steer).toBeVisible();
    await expect(stop).toBeVisible();
    await capture(page, `follow-up-${light ? "light" : "dark"}-800`);

    await field(page).fill("");
    await expect(stop).toBeVisible();

    await field(page).fill("Keep this draft");
    await field(page).press("Escape");
    await expect.poll(async () => (await fixtureEvents(page)).stops).toBe(1);
    await expect(field(page)).toHaveValue("Keep this draft");
    // Wait for the first turn to leave the DOM before starting the next one.
    await expect(stop).toHaveCount(0);
    await stream(page, 1);
    await expect(stop).toBeInViewport({ ratio: 1 });
    await stop.click();
    await expect.poll(async () => (await fixtureEvents(page)).stops).toBe(2);
    await expect(field(page)).toHaveValue("Keep this draft");
  });
}

/** The action row is inside the composer dock and the window without scrolling anything. */
async function expectActionRowInView(page: Page) {
  const layout = () =>
    page.evaluate(() => {
      const dock = document.querySelector<HTMLElement>("[data-session-composer]")!;
      const row = dock.querySelector<HTMLElement>(".composer-controls")!;
      const send = row.querySelector<HTMLElement>(".composer-send-controls")!;
      const dockBox = dock.getBoundingClientRect();
      const rows = [row, send].map((element) => element.getBoundingClientRect());
      return {
        inDock: rows.every(
          (box) => box.top >= dockBox.top - 0.5 && box.bottom <= dockBox.bottom + 0.5,
        ),
        inWindow: rows.every((box) => box.bottom <= innerHeight + 0.5 && box.right <= innerWidth),
        dockScroll: dock.scrollHeight - dock.clientHeight,
        // Room the transcript keeps above the composer for the last message.
        transcript: dockBox.top,
      };
    });
  await expect.poll(async () => (await layout()).inDock).toBe(true);
  const { inWindow, dockScroll, transcript } = await layout();
  expect(inWindow).toBe(true);
  expect(dockScroll).toBeLessThanOrEqual(1);
  expect(transcript).toBeGreaterThanOrEqual(72);
}

for (const light of [false, true]) {
  const theme = light ? "light" : "dark";
  test(`a tall question keeps the answer row in view at 360x640 (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(
      url({ "docked-question": "tall", goal: "", workspaceChips: "", split: "" }, light),
    );
    const composer = page.locator("[data-composer]");
    await expect(composer.locator("[data-composer-question-dock]")).toBeVisible();
    await expect(composer.getByRole("button", { name: "Stop", exact: true })).toBeInViewport();
    await expectActionRowInView(page);
    await capture(page, `question-360x640-${theme}`);
  });

  test(`a long draft with a file keeps Send and Stop in view at 420x360 (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 420, height: 360 });
    await page.goto(
      url(
        { draft: "long", attach: "", goal: "", dictation: "", workspaceChips: "", split: "" },
        light,
      ),
    );
    const composer = page.locator("[data-composer]");
    await expect(composer.getByRole("button", { name: "Stop", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(composer.getByRole("button", { name: "Steer", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expectActionRowInView(page);
    // The file does not push the draft out: at least one line of it stays in sight.
    const draftLine = () =>
      page.evaluate(() => {
        const body = document.querySelector("[data-composer-body]")!.getBoundingClientRect();
        const editor = document.querySelector("[data-composer-editor]")!.getBoundingClientRect();
        return Math.min(body.bottom, editor.bottom) - Math.max(body.top, editor.top);
      });
    await expect.poll(draftLine).toBeGreaterThanOrEqual(36);
    await expect(
      page.locator("[data-composer-chips] [data-attachment-chip]").first(),
    ).toBeInViewport({
      ratio: 1,
    });
    await capture(page, `long-draft-420x360-${theme}`);
  });
}

for (const { width, density, light } of [
  { width: 320, density: "compact", light: false },
  { width: 320, density: "touch", light: true },
  { width: 360, density: "touch", light: false },
  { width: 390, density: "touch", light: true },
]) {
  test(`Turkish busy actions never overlap at ${width}px (${density})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 660 });
    await page.goto(
      url(
        { lang: "tr", density, draft: "short", goal: "", dictation: "", attach: "", split: "" },
        light,
      ),
    );
    const composer = page.locator("[data-composer]");
    const buttons = ["Mesajı sıraya al", "Yönlendir", "Durdur"].map((name) =>
      composer.getByRole("button", { name, exact: true }),
    );
    for (const button of buttons) await expect(button).toBeInViewport({ ratio: 1 });
    await expect(composer.locator("button.context-meter-summary")).toBeInViewport({ ratio: 1 });
    await expect(composer.locator("[data-model-picker-presentation]")).toBeInViewport({ ratio: 1 });
    const boxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".composer-controls button"))
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map(({ left, right, top, bottom }) => ({ left, right, top, bottom })),
    );
    const frame = (await composer.locator("[data-composer-box]").boundingBox())!;
    for (const [index, box] of boxes.entries()) {
      expect(box.left).toBeGreaterThanOrEqual(frame.x - 0.5);
      expect(box.right).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
      for (const other of boxes.slice(0, index)) {
        const x = Math.min(box.right, other.right) - Math.max(box.left, other.left);
        const y = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
        expect(Math.min(x, y), "action buttons must not overlap").toBeLessThanOrEqual(0.5);
      }
    }
    await expectActionRowInView(page);
    await capture(page, `follow-up-tr-${width}-${density}`);
    await buttons[2].click();
    await expect.poll(async () => (await fixtureEvents(page)).stops).toBe(1);
    await expect(field(page)).toHaveValue("Summarise the failing tests");
  });
}

test("a refused send says why before the action, for click and Enter alike", async ({ page }) => {
  await page.goto(url({ "send-refused": "", draft: "short", turns: "2" }));
  const composer = page.locator("[data-composer]");
  const send = composer.getByRole("button", { name: "Send", exact: true });
  const reason = composer.getByRole("status").filter({ hasText: "latest messages" });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await expect(reason).toBeVisible();
  await send.click({ force: true });
  await field(page).press("Enter");
  await expect(reason).toBeVisible();
  await expect(field(page)).toHaveValue("Summarise the failing tests");
  expect((await fixtureEvents(page)).sends).toBe(0);
});

for (const light of [false, true]) {
  test(`a conversation that is still loading shows no warning and no loading text (${light ? "light" : "dark"})`, async ({
    page,
  }) => {
    await page.goto(
      url(
        {
          "send-refused": "",
          "send-waiting": "",
          workspaceChips: "",
          "branch-loading": "",
          draft: "short",
          turns: "2",
        },
        light,
      ),
    );
    const composer = page.locator("[data-composer]");
    const reason = composer.getByRole("status").filter({ hasText: "latest messages" });
    await expect(composer.getByRole("button", { name: "Send", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const branch = page.getByRole("button", { name: "Loading branch" });
    await expect(branch).toBeVisible();
    await expect(branch).toHaveText("");
    await expect(reason).toHaveCount(0);
    await capture(page, `loading-quiet-${light ? "light" : "dark"}`);
    await field(page).press("Enter");
    await expect(reason).toHaveAttribute("data-tone", "muted");
    await expect(branch.locator("[data-branch-label] > span")).toBeVisible();
    await capture(page, `loading-after-enter-${light ? "light" : "dark"}`);
    await expect(field(page)).toHaveValue("Summarise the failing tests");
  });
}

test("an unreachable host still takes a send that can wait for it", async ({ page }) => {
  await page.goto(url({ "send-blocked": "", draft: "short", turns: "2" }));
  const composer = page.locator("[data-composer]");
  const send = composer.getByRole("button", { name: "Send", exact: true });
  const reason = composer.getByRole("status").filter({ hasText: "Reconnect before sending" });
  await expect(reason).toBeVisible();
  await expect(field(page)).toHaveValue("Summarise the failing tests");
  await expect(send).not.toHaveAttribute("aria-disabled", "true");
  await send.click();
  await expect.poll(async () => (await fixtureEvents(page)).sends).toBe(1);
});

test("reading hides the queue and leaves messages interactive beside the floating jump button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 710, height: 501 });
  await open(page, { draft: "short", queue: "" });
  const rows = page.locator("[data-message-queue-rows]");
  await expect(rows).toContainText("First follow-up");
  await readHistory(page);
  await expect(rows).toBeHidden();
  await expect(page.locator("[data-message-queue]")).toBeHidden();
  const jump = page.locator("[data-jump-to-bottom]");
  await expect(jump).toBeInViewport();
  const viewport = (await scroller(page).boundingBox())!;
  const button = (await jump.boundingBox())!;
  // The transcript now extends behind the floating dock. The full-width row must
  // leave the transcript selectable on both sides of its centered button.
  expect(viewport.y + viewport.height).toBeGreaterThanOrEqual(button.y + button.height);
  expect(
    await scroller(page).evaluate(
      (node, { viewport, button }) => {
        const y = button.y + button.height / 2;
        const points = [
          (viewport.x + button.x) / 2,
          (button.x + button.width + viewport.x + viewport.width) / 2,
        ];
        return points.map((x) => node.contains(document.elementFromPoint(x, y)));
      },
      { viewport, button },
    ),
  ).toEqual([true, true]);
  expect(button.y + button.height).toBeLessThanOrEqual(
    (await page.locator("[data-session-composer]").boundingBox())!.y,
  );
  await capture(page, "queue-reading");
  await field(page).focus();
  await expect(rows).toBeVisible();
  await expect(page.locator("[data-queue-summary]")).toContainText("2 queued");
  await expect(rows).toContainText(/First follow-up.*Second follow-up/s);
  await expect(field(page)).toHaveValue("Summarise the failing tests");
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(async () => (await state(page)).distance).toBeLessThan(2);
});

test("the agent count fits its content above the right edge of the draft", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  const widths: number[] = [];
  for (const remaining of [7, 110]) {
    await open(page, { agentStack: String(remaining + 1) });
    const count = page.locator("[data-composer-agent-remainder]");
    await expect(count).toHaveText(`+${remaining}`);
    await capture(page, `agent-count-${remaining}`);
    const trigger = (await page.locator("[data-composer-subagents-trigger]").boundingBox())!;
    const editor = (await page.locator("[data-composer-editor]").boundingBox())!;
    expect(trigger.y + trigger.height).toBeLessThanOrEqual(editor.y);
    expect(Math.abs(trigger.x + trigger.width - editor.x - editor.width)).toBeLessThanOrEqual(2);
    const { width } = trigger;
    widths.push(width);
  }
  expect(widths[0]).toBeLessThan(widths[1]);
});

test("compact agent menu opens directly from history in a narrow pane", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, { draft: "short", agentStack: "" });
  await readHistory(page);
  const agents = page.locator("[data-composer-subagents-trigger]");
  await expect(agents.getByText("+52", { exact: true })).toBeInViewport();
  const jump = (await page.locator("[data-jump-to-bottom]").boundingBox())!;
  const pill = (await agents.boundingBox())!;
  expect(jump.x + jump.width).toBeLessThan(pill.x);
  expect(Math.abs(jump.y - pill.y)).toBeLessThan(1);
  const editor = page.locator("[data-composer-editor]");
  expect((await editor.boundingBox())!.height).toBeLessThanOrEqual(
    (await field(page).boundingBox())!.height + 1,
  );
  await capture(page, "agents-reading-narrow");
  await agents.click();
  await expect(agents).toHaveAttribute("aria-expanded", "true");
  await expect(field(page)).toHaveValue("Summarise the failing tests");
});

for (const { theme, width } of themeByWidth([800, 1280])) {
  const light = theme === "light";
  const surface = `${light ? "light" : "dark"}-${width}`;
  test(`scrolling drafts stay clear of the composer controls (${surface})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ draft: "long", agentStack: "" }, light));
    await expect(page.locator("[data-composer-subagents-trigger]")).toBeVisible();
    const controls = page.locator(".composer-controls");
    const expectGap = async (editor: Locator, kind: string) => {
      await expect
        .poll(() => editor.evaluate((element) => element.scrollHeight > element.clientHeight))
        .toBe(true);
      await editor.evaluate((element) => (element.scrollTop = 32));
      await editor.hover();
      await capture(page, `toolbar-spacing-${kind}-${surface}`);
      // The draft scrolls at the edge of the box, past Clear.
      const bounds = await editor.evaluate((element) => {
        const row = element.closest("[data-composer-editor]")!;
        const box = element.getBoundingClientRect();
        return {
          rightGap: row.getBoundingClientRect().right - box.right,
          overflow: element.scrollWidth - element.clientWidth,
        };
      });
      expect(Math.abs(bounds.rightGap)).toBeLessThanOrEqual(1);
      expect(bounds.overflow).toBeLessThanOrEqual(1);
      await expect
        .poll(() => editor.evaluate((element) => element.clientHeight))
        .toBeGreaterThanOrEqual(200);
      await expect
        .poll(async () => {
          const editorBox = await editor.boundingBox();
          const controlsBox = await controls.boundingBox();
          return editorBox && controlsBox ? controlsBox.y - (editorBox.y + editorBox.height) : 0;
        })
        .toBeGreaterThanOrEqual(8);
    };
    await expectGap(field(page), "native");
    const clear = page.getByRole("button", { name: "Clear", exact: true });
    const textEnd = await field(page).evaluate(
      (input) =>
        input.getBoundingClientRect().right - parseFloat(getComputedStyle(input).paddingRight),
    );
    expect(textEnd).toBeLessThan((await clear.boundingBox())!.x);
    const agents = page.locator("[data-composer-subagents-trigger]");
    const avatars = agents.locator("[data-avatar-stack-item]:visible");
    await expect(avatars).toHaveCount(1);
    await expect(agents.getByText("+52", { exact: true })).toBeVisible();
    const pill = (await agents.boundingBox())!;
    expect(pill.y + pill.height).toBeLessThanOrEqual((await field(page).boundingBox())!.y);
    await clear.click();
    await expect(field(page)).toHaveValue("");
    await page.goto(url({ inlineExamples: "repeated-pdf" }, light));
    const editor = page.locator("[data-composer-inline-input]");
    await expect(editor.locator('[data-inline-reference="skill"]')).toBeVisible();
    await editor.press("ControlOrMeta+End");
    await page.keyboard.insertText("\nAnother line in the draft.".repeat(15));
    await expectGap(page.locator("[data-composer] .cm-scroller"), "inline");
  });

  test(`agent pill stays beside jump and above the draft (${surface})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, { draft: "long", agentStack: "" }, light);
    const agents = page.locator("[data-composer-subagents-trigger]");
    const avatars = agents.locator("[data-avatar-stack-item]:visible");
    await readHistory(page);
    await expect(avatars).toHaveCount(1);
    await expect(agents.getByText("+52", { exact: true })).toBeVisible();
    await capture(page, `agents-reading-${surface}`);
    await field(page).focus();
    await expect(avatars).toHaveCount(1);
    await field(page).fill("Short");
    await expect(avatars).toHaveCount(1);
    await expect(agents.getByText("+52", { exact: true })).toBeVisible();
    await capture(page, `agents-short-${surface}`);
    await agents.click();
    await expect(agents).toHaveAttribute("aria-expanded", "true");
  });

  test(`Markdown stays formatted after the inline editor activates (${surface})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ inlineExamples: "repeated-pdf" }, light));
    const editor = page.locator("[data-composer-inline-input]");
    await expect(editor.locator('[data-inline-reference="attachment"]')).toHaveCount(2);
    const source =
      "## İş teklifleri\n\n**Eksik kalanlar:** Spam araması boş döndü. [file1]\n\n- `Takip` notu";
    await field(page).evaluate((input: HTMLTextAreaElement) => {
      input.focus();
      input.select();
    });
    await page.keyboard.insertText(source);
    await expect(field(page)).toHaveValue(source);
    await expect(editor.locator('[data-inline-reference="attachment"]')).toHaveCount(1);
    await expect(editor.locator('[data-draft-markdown="strong"]')).toContainText("Eksik kalanlar:");
    await expect(editor.locator('[data-draft-markdown="heading"]')).toContainText("İş teklifleri");
    await expect(editor.locator('[data-draft-markdown="code"]')).toContainText("Takip");
    const marker = editor
      .locator('[data-draft-markdown="strong"] [data-draft-markdown="mark"]')
      .first();
    await expect(marker).toHaveCSS("color", "rgba(0, 0, 0, 0)");
    await field(page).evaluate((input: HTMLTextAreaElement) => {
      const start = input.value.indexOf("**");
      input.setSelectionRange(start + 1, start + 1);
    });
    await expect(marker).toHaveAttribute("data-editing-mark", "");
    await expect(marker).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
    await editor.blur();
    await expect(marker).toHaveCSS("color", "rgba(0, 0, 0, 0)");
    await editor.focus();
    const scroller = page.locator(".cm-scroller");
    const shortHeight = await scroller.evaluate((element) => element.clientHeight);
    expect(shortHeight).toBeLessThan(DRAFT_HEIGHT_LIMIT);
    await field(page).evaluate((input: HTMLTextAreaElement) => {
      input.setSelectionRange(input.value.length, input.value.length);
    });
    await page.keyboard.insertText(`\n${"\nBir satır daha.".repeat(15)}`);
    await expect
      .poll(() => scroller.evaluate((element) => element.clientHeight))
      .toBe(DRAFT_HEIGHT_LIMIT);
    expect(await scroller.evaluate((element) => element.scrollHeight)).toBeGreaterThan(
      DRAFT_HEIGHT_LIMIT,
    );
    await scroller.evaluate((element) => (element.scrollTop = 0));
    await capture(page, `markdown-${surface}`);
  });
}

// Neither the theme nor the width changes what this asserts, so it runs once.
for (const { theme, width } of themeByWidth([1280])) {
  const light = theme === "light";
  const surface = `${light ? "light" : "dark"}-${width}`;
  test(`draft Markdown and clear text work in both composer editors (${surface})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const inline of [false, true]) {
      await page.goto(
        url(inline ? { inlineExamples: "repeated-pdf", turns: "2" } : { turns: "2" }, light),
      );
      const editor = inline ? page.locator("[data-composer-inline-input]") : field(page);
      const clear = page.getByRole("button", { name: "Clear", exact: true });
      const source =
        "Aşağıdaki performans sorunlarına bakar mısın?\n\n## Bulgular (önem sırasıyla)\n\n1. **Stil hesabı eleman başına çok pahalı.** ~9,4k elemanlı DOM’da tam stil hesabı 109 ms sürüyor. CSS’te 10.337 kural, 145 `@container`, 163 `:has()` var." +
        (inline ? " [file1]" : "");
      await editor.focus();
      await editor.press("ControlOrMeta+a");
      await page.keyboard.insertText(source);
      await expect(field(page)).toHaveValue(source);
      const composer = page.locator("[data-composer]");
      await expect(composer.locator('[data-draft-markdown="heading"]')).toContainText("Bulgular");
      await editor.blur();
      await capture(page, `draft-${inline ? "references" : "text"}-${surface}`);
      await expect(clear).toBeVisible();
      if (inline) await clear.click();
      else await clear.press("Enter");
      await expect(field(page)).toHaveValue("");
      await expect(editor).toBeFocused();
      await expect(clear).toBeHidden();
      // Clear empties the whole draft, attachments included; undo brings both back together.
      if (inline)
        await expect(composer.getByRole("button", { name: /^Remove .*\.pdf$/ })).toHaveCount(0);
      await editor.press("ControlOrMeta+z");
      await expect(field(page)).toHaveValue(source);
      if (inline)
        await expect(editor.locator('[data-inline-reference="attachment"]')).toHaveCount(1);
    }
  });
}

test("selecting all with an inline skill keeps suggestions closed", async ({ page }) => {
  for (const light of [false, true]) {
    await page.goto(url({ inlineExamples: "repeated-pdf" }, light));
    const editor = page.locator("[data-composer-inline-input]");
    const picker = page.locator("[data-skill-picker]");
    await expect(editor.locator('[data-inline-reference="skill"]')).toHaveText("ui-ux-pro-max");
    const original = await field(page).inputValue();
    await expect(picker).toBeHidden();

    await editor.press("ControlOrMeta+a");
    await expect
      .poll(() =>
        field(page).evaluate((input: HTMLTextAreaElement) => [
          input.selectionStart,
          input.selectionEnd,
        ]),
      )
      .toEqual([0, original.length]);
    await expect(picker).toBeHidden();
    await expect(field(page)).toHaveValue(original);
    await capture(page, `select-all-skill-${light ? "light" : "dark"}`);
  }
});

test("cut and paste restores a PNG attachment inside the sentence", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Clipboard permissions are required");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(url({ clipboardRoundTrip: "" }));
  const image = page.locator('[data-composer-inline-input] [data-inline-reference="attachment"]');
  await expect(image).toHaveAccessibleName("Open image.png");
  const original = await field(page).inputValue();
  await field(page).evaluate((input: HTMLTextAreaElement) => {
    input.focus();
    input.select();
  });
  await page.keyboard.press("ControlOrMeta+x");
  await expect(field(page)).toHaveValue("");
  await expect(image).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+v");
  await expect(field(page)).toHaveValue(original);
  await expect(image).toHaveAccessibleName("Open image.png");
  await expect(page.locator("html")).toHaveAttribute("data-clipboard-image-bytes", "68");
});

// The copy handler writes the clipboard once, asynchronously (the formats wait for the file
// bytes). Chromium rejects a read that overlaps that write with an InvalidStateError ("Clipboard
// data has changed"); a read started right after the key press can land inside it. That is the
// writer arriving, not a failure: report no HTML yet so the poll reads again, and let any other
// error through.
const clipboardHtml = (page: Page) =>
  page.evaluate(async () => {
    try {
      const [item] = await navigator.clipboard.read();
      return item?.types.includes("text/html")
        ? await (await item.getType("text/html")).text()
        : "";
    } catch (error) {
      if (error instanceof DOMException && error.name === "InvalidStateError") return "";
      throw error;
    }
  });

test("inline composer cuts real file bytes and restores the reference on undo", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Clipboard permissions are required");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(url({ inlineExamples: "" }));
  const editor = page.locator("[data-composer-inline-input]");
  const csv = editor.locator("[data-inline-reference]").filter({ hasText: "bycoda-usage.csv" });
  await expect(csv).toBeVisible();
  const original = await field(page).inputValue();
  await field(page).evaluate((input: HTMLTextAreaElement) => {
    const token = /\[[^\]]*bycoda-usage\.csv[^\]]*\]/.exec(input.value)!;
    input.focus();
    input.setSelectionRange(token.index, token.index + token[0].length);
  });
  await page.keyboard.press("ControlOrMeta+c");
  let html = "";
  await expect
    .poll(async () => (html = await clipboardHtml(page)))
    .toContain('data-bycoda-file="bycoda-usage.csv"');
  expect(html).toContain("data:text/csv;base64,ZmVhdHVyZSxldmVudHMKY29tcG9zZXIsMTI4");
  await expect(csv).toBeVisible();
  await page.keyboard.press("ControlOrMeta+x");
  await expect(csv).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page)).toHaveValue(original);
  await expect(csv).toBeVisible();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+y");
  await expect(csv).toHaveCount(0);
});

test("the session composer renders all eight compact references in the editable line", async ({
  page,
  browserName,
}) => {
  const evidence = "temp/verification/composer-compact-references";
  mkdirSync(evidence, { recursive: true });
  for (const [width, light] of [
    [800, false],
    [800, true],
    [1280, false],
    [1280, true],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ inlineExamples: "" }, light));
    const box = page.locator("[data-composer]");
    const editor = box.locator("[data-composer-inline-input]");
    const references = editor.locator("[data-inline-reference]");
    await expect(references).toHaveCount(8);
    await expect(editor.locator('[data-inline-reference="skill"]')).toHaveAttribute(
      "spellcheck",
      "false",
    );
    await expect(editor.locator('[data-inline-reference="group"]')).toHaveAttribute(
      "spellcheck",
      "false",
    );
    await expect(editor).toHaveAttribute("spellcheck", "true");
    await expect(editor).toHaveCSS("font-family", /sans-serif/);
    await expect(box.locator("[data-attachment-chip]")).toHaveCount(4);
    await expect(
      box.locator('[data-attachment-chip="image"]').getByText("158 KB", { exact: true }),
    ).toBeVisible();
    await expect(references.locator(":scope > span")).toHaveText([
      "image.png",
      "Sample-Report.pdf",
      "bycoda-usage.csv",
      "bycoda-export.json",
      "PreviewTunnel.ts",
      "github.com, project",
      "ui-ux-pro-max",
      "Design and polish interfaces",
    ]);
    expect(
      await references.evaluateAll((chips) =>
        chips.every((chip) => {
          const style = getComputedStyle(chip);
          const first = chip.firstElementChild!.getBoundingClientRect();
          const last = chip.lastElementChild!.getBoundingClientRect();
          const rect = chip.getBoundingClientRect();
          return style.paddingInline === "4px" && rect.width - (last.right - first.left) <= 10.5;
        }),
      ),
    ).toBe(true);
    await box.screenshot({
      path: `${evidence}/${light ? "light" : "dark"}-${width}.png`,
      animations: "disabled",
    });

    if (width !== 800 || light) continue;
    await editor.getByRole("button", { name: "Open PreviewTunnel.ts" }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-composer-opened-file",
      "/fixture/src/PreviewTunnel.ts",
    );
    await editor.getByRole("link", { name: "https://github.com/example/project" }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-composer-opened-url",
      "https://github.com/example/project",
    );
    await editor.getByRole("link", { name: "https://github.com/example/project" }).press("F2");
    await expect(editor).toContainText("https://github.com/example/project");
    await page.keyboard.press("Control+End");
    await expect(references).toHaveCount(8);

    await editor.getByRole("button", { name: "Open image.png" }).click();
    await expect(page.getByRole("dialog").locator("img")).toBeVisible();
    await page.keyboard.press("Escape");

    await editor.getByRole("button", { name: "Open bycoda-usage.csv" }).click();
    await expect(page.getByRole("dialog").getByText("composer", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await editor.getByRole("button", { name: "Design and polish interfaces" }).click();
    await expect(page.getByRole("dialog", { name: "Design and polish interfaces" })).toBeVisible();
    await page.keyboard.press("Escape");
    await editor.focus();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("Not: ");
    await expect(field(page)).toHaveValue(/^Not: Önce /);
    await page.keyboard.press("Control+z");
    await expect(field(page)).toHaveValue(/^Önce /);
    await expect(references).toHaveCount(8);

    if (browserName === "chromium") {
      const client = await page.context().newCDPSession(page);
      await page.keyboard.press("Control+End");
      await client.send("Input.imeSetComposition", {
        text: "入力",
        selectionStart: 2,
        selectionEnd: 2,
      });
      await client.send("Input.insertText", { text: "入力" });
      await expect(field(page)).toHaveValue(/入力$/);
      await expect(references).toHaveCount(8);
      await client.detach();
    }
    await editor
      .getByRole("button", { name: "Open bycoda-export.json" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove bycoda-export.json" }).click();
    await expect(references).toHaveCount(7);
    await expect(field(page)).not.toHaveValue(/bycoda-export\.json/);
  }
});
test("repeated PDF references use their intrinsic width with small padding", async ({ page }) => {
  const evidence = "temp/verification/composer-repeat-pdf";
  mkdirSync(evidence, { recursive: true });
  for (const width of [800, 1280]) {
    for (const light of [false, true]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url({ inlineExamples: "repeated-pdf" }, light));
      const box = page.locator("[data-composer]");
      const editor = box.locator("[data-composer-inline-input]");
      const pdfs = editor.getByRole("button", { name: "Open Detailed-project-report-tr (1).pdf" });
      await expect(pdfs).toHaveCount(2);
      await expect(editor.locator('[data-inline-reference="skill"]')).toHaveText("ui-ux-pro-max");
      await expect(box.locator("[data-attachment-chip]")).toHaveCount(1);
      for (const pdf of await pdfs.all()) {
        await expect(pdf).toHaveText("Detailed-project-report-tr (1).pdf71 KB");
        await expect(pdf).toHaveCSS("padding-inline", "4px");
        const extraWidth = await pdf.evaluate((chip) => {
          const icon = chip.firstElementChild!.getBoundingClientRect();
          const size = chip.lastElementChild!.getBoundingClientRect();
          return chip.getBoundingClientRect().width - (size.right - icon.left);
        });
        expect(extraWidth).toBeCloseTo(10, 0);
      }
      await box.screenshot({ path: `${evidence}/${light ? "light" : "dark"}-${width}.png` });
    }
  }
});
test("shows the complete attached filename in the card and inline while writing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await page.goto(url({ attach: "" }));
  const input = field(page);
  await input.fill("I wrote this first. Review ");
  const box = page.locator("[data-composer]");
  const name = box
    .locator('[data-attachment-chip="file"]')
    .getByText("draft-context.txt", { exact: true });
  await expect(name).toBeVisible();
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await name.click({ button: "right" });
  const insert = page.getByRole("menuitem", { name: /^Insert .* into the message$/ });
  await insert.click();
  const editor = box.locator("[data-composer-inline-input]");
  const label = editor.locator('[data-inline-reference="attachment"] > span');
  await expect(label).toBeVisible();
  await expect(label).toHaveText("draft-context.txt");
  await expect(box.locator("[data-attachment-chip]")).toHaveCount(1);
  expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(editor).toBeFocused();
  await editor.pressSequentially(" and reply.");
  await expect(input).toHaveValue(/and reply\.$/);
  await name.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(insert).toHaveCount(0);
  await page.keyboard.press("Escape");
});
test("wraps a long attached filename on narrow layouts without losing characters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const filename = `${"very-long-export-".repeat(10)}report.txt`;
  await page.goto(url({ attach: filename, draft: "legacyFile" }));
  const box = page.locator("[data-composer]");
  const label = box.locator('[data-inline-reference="attachment"] > span');
  await expect(label).toBeVisible();
  await expect(label).toHaveText(filename);
  expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await box.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(
    box.getByRole("button", { name: `Open ${filename}`, exact: true }).first(),
  ).toBeVisible();
});
test("skill panels match the composer and keep their actions visible", async ({ page }) => {
  for (const light of [false, true]) {
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url({ inlineExamples: "skill-panels" }, light));
      const box = page.locator("[data-composer-box]");
      const editor = box.locator("[data-composer-inline-input]");
      // Floating panels share the one theme glass (--ui-floating-glass), resolved here by a probe.
      const composerMaterial = await box.evaluate((element) => {
        const probe = document.createElement("div");
        probe.style.cssText =
          "background: var(--ui-floating-glass); backdrop-filter: var(--ui-floating-glass-filter)";
        element.append(probe);
        const style = getComputedStyle(probe);
        const material = { fill: style.backgroundColor, filter: style.backdropFilter };
        probe.remove();
        return material;
      });
      const checkMaterial = async (panel: Locator) => {
        const surface = panel.locator(':scope > [aria-hidden="true"]');
        await expect(surface).toHaveCSS("background-color", composerMaterial.fill);
        await expect(surface).toHaveCSS("backdrop-filter", composerMaterial.filter);
      };
      await editor.getByRole("button", { name: "ui-ux-pro-max", exact: true }).click();
      const details = page.getByRole("dialog", { name: "ui-ux-pro-max" });
      const openFile = details.getByRole("button", { name: "Open SKILL.md" });
      await expect(openFile).toBeVisible();
      await capture(page, `skill-details-${light ? "light" : "dark"}-${width}`);
      await expect(openFile).toHaveAttribute("data-button-variant", "secondary");
      await checkMaterial(details.locator(".."));
      await openFile.click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-composer-opened-file",
        "/fixture/.claude/skills/ui-ux-pro-max/SKILL.md",
      );
      await editor.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" /");
      const list = page.getByRole("listbox", { name: "Commands and skills" });
      const create = page.getByRole("button", { name: "New skill", exact: true });
      await expect(list).toBeVisible();
      // The picker only picks: skill creation lives on the Skills page.
      await expect(create).toHaveCount(0);
      await list.getByRole("option").last().scrollIntoViewIfNeeded();
      await expect(list.getByRole("option").last()).toBeInViewport({ ratio: 1 });
      await page.keyboard.type("ui-u");
      await capture(page, `skill-picker-${light ? "light" : "dark"}-${width}`);
      const options = list.getByRole("option");
      await expect(options).toHaveCount(2);
      // The skill whose name matches leads the group that only contains it.
      await expect(options.first()).toContainText("/ui-ux-pro-max");
      await expect(options.first()).toHaveAttribute("aria-selected", "true");
      await expect(options.nth(1)).toContainText("/group-interface-design");
      const panel = list.locator("xpath=ancestor::*[@data-popover-side][last()]");
      await checkMaterial(panel);
      await expect
        .poll(async () => {
          const panelBounds = await panel.boundingBox();
          const boxBounds = await box.boundingBox();
          if (!panelBounds || !boxBounds) return Infinity;
          return Math.max(
            Math.abs(panelBounds.width - boxBounds.width),
            Math.abs(panelBounds.x - boxBounds.x),
          );
        })
        .toBeLessThanOrEqual(1);
      await expect(options.first()).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Enter");
      await expect(editor.getByRole("button", { name: "ui-ux-pro-max", exact: true })).toHaveCount(
        2,
      );
    }
  }
});

test("opens references from the real session composer in both themes and widths", async ({
  page,
}) => {
  const evidence = "temp/verification/composer-compact-references";
  mkdirSync(evidence, { recursive: true });
  for (const light of [true, false]) {
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url({ attach: "", draft: "legacyFile" }, light));
      const input = field(page);
      const draft =
        "I wrote this first. Review [File\u00a01\u00a0·\u00a0draft-context.txt\u00a0·\u00a07\u00a0B] and https://example.com/design";
      await expect(input).toHaveValue(draft);
      const references = page.locator("[data-composer-inline-input]");
      const file = references.getByRole("button", { name: "Open draft-context.txt" });
      await expect(file).toHaveCSS("cursor", "pointer");
      await expect(
        references.getByRole("link", { name: "https://example.com/design" }),
      ).toBeVisible();
      await file.click();
      await expect(page.getByRole("dialog").getByText("context", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      // A mouse click hands the keyboard back to the text, so typing works at once.
      await expect(references).toBeFocused();
      await expect(input).toHaveValue(draft);
      await page.mouse.move(0, 0);
      await page.locator("[data-composer]").screenshot({
        path: `${evidence}/session-${light ? "light" : "dark"}-${width}.png`,
        animations: "disabled",
      });
    }
  }
});
// The user bubble is a foreground tint (opacity * 0.1786 of the content colour); the reply is the
// surface colour at its own opacity.
const expectedMessageFill = (node: Locator, opacity: number, opaque = false, user = false) =>
  node.evaluate(
    (element, { opacity, opaque, user }) => {
      const sample = document.createElement("span");
      sample.style.background = opaque
        ? "var(--ui-chat-message-color)"
        : user
          ? `color-mix(in srgb, var(--color-content) ${opacity * 0.1786}%, transparent)`
          : `color-mix(in oklab, var(--ui-chat-message-color) ${opacity}%, transparent)`;
      element.append(sample);
      const fill = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return fill;
    },
    { opacity, opaque, user },
  );

for (const { theme, width } of themeByWidth([800, 1280])) {
  const light = theme === "light";
  test(`dictation segments stay joined beside Stop (${light ? "light" : "dark"} ${width})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ dictation: "", goal: "" }, light));
    const group = page.getByRole("group", { name: "Dictation", exact: true });
    const microphone = group.getByRole("button", { name: "Dictate", exact: true });
    const options = group.getByRole("button", { name: "Dictation language" });
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    await expect(microphone).toBeVisible();
    await expect(group).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const microphoneIcon = microphone.locator("svg");
    const optionsIcon = options.locator("svg");
    await expect(optionsIcon).toHaveCSS(
      "color",
      await microphoneIcon.evaluate((icon) => getComputedStyle(icon).color),
    );
    await expect(optionsIcon).toHaveCSS(
      "stroke-width",
      await microphoneIcon.evaluate((icon) => getComputedStyle(icon).strokeWidth),
    );
    await capture(page, `dictation-${light ? "light" : "dark"}-${width}`);
    const micBox = (await microphone.boundingBox())!;
    const optionsBox = (await options.boundingBox())!;
    const stopBox = (await stop.boundingBox())!;
    expect(optionsBox.x).toBeCloseTo(micBox.x + micBox.width);
    expect(optionsBox.height).toBeCloseTo(micBox.height);
    expect(optionsBox.width).toBeLessThan(micBox.width);
    expect(stopBox.x).toBeGreaterThan(optionsBox.x + optionsBox.width);
    // The transparent group draws no outline: ghost segments sit directly on the composer.
    await expect(group).toHaveAttribute("data-surface", "transparent");
    expect(await group.evaluate((element) => getComputedStyle(element, "::after").display)).toBe(
      "none",
    );

    await microphone.focus();
    await page.keyboard.press("Tab");
    await expect(options).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("dialog", { name: "Dictation language" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("button", { name: "Dictation settings" })).toBeVisible();
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.y + menuBox.height).toBeLessThan(optionsBox.y);
    expect(menuBox.height).toBeLessThanOrEqual(285);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(options).toBeFocused();
  });
}

for (const [light, width] of [
  [true, 800],
  [false, 1280],
] as const) {
  test(`workspace status stays below the composer ${light ? "light" : "dark"} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ "workspace-status": "", workspaceChips: "", goal: "" }, light));
    const box = page.locator("[data-composer-box]");
    const dock = page.locator('[data-activity-dock="working"]');
    const workspace = page.getByRole("region", { name: "Session workspace" });
    await expect(page.locator("html")).toHaveAttribute("data-fixture-workspace-read", "");
    await expect(dock).toBeVisible();
    await expect(box).toBeVisible();
    await expect(workspace).toHaveCount(0);

    await page.evaluate(() => window.dispatchEvent(new Event("fixture-workspace-read-failed")));
    const retry = workspace.getByRole("button", { name: "Retry workspace" });
    await expect(retry).toBeVisible();
    const boxBounds = (await box.boundingBox())!;
    const workspaceBounds = (await workspace.boundingBox())!;
    expect(workspaceBounds.y).toBeGreaterThanOrEqual(boxBounds.y + boxBounds.height);
    await retry.click();
    await expect(workspace).toHaveCount(0);
    await expect(dock).toBeVisible();
  });

  test(`chat message surfaces and Working ${light ? "light" : "dark"} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ goal: "" }, light));
    await page.evaluate(() => {
      const root = document.documentElement;
      root.classList.add("has-chat-background", "chat-background-effect-ready", "has-user-accent");
      // Neither side has a fill by default: give your own messages theirs and each reply its own.
      root.toggleAttribute("data-chat-user-surface-off", false);
      root.style.setProperty("--appearance-user-message-opacity", "42%");
      root.setAttribute("data-transcript-surface", "reply");
      root.style.setProperty(
        "--chat-background-image",
        "radial-gradient(currentColor 1px, transparent 1px), linear-gradient(120deg, #234368, #284c46)",
      );
      root.style.setProperty("--chat-background-session-opacity", "0.65");
    });
    const box = page.locator("[data-composer-box]");
    const dock = page.locator('[data-activity-dock="working"]');
    const message = page.locator('[data-prompt-anchor="user-39"] .user-message-bubble');
    const reply = page.locator('[data-selectable-agent-response="reply-39"]');
    await expect(dock).toBeVisible();
    await expect(box).toBeVisible();
    await expect(message).toBeInViewport();
    await expect(reply).toBeInViewport();

    for (const mode of ["glass", "no-blur", "streaming", "forced-colors"] as const) {
      await page.emulateMedia({ forcedColors: mode === "forced-colors" ? "active" : "none" });
      await page.evaluate((state) => {
        document.documentElement.toggleAttribute("data-performance-no-blur", state === "no-blur");
        const pane = document.querySelector(".chat-pane-background")!;
        if (state === "streaming") pane.setAttribute("data-session-streaming", "true");
        else pane.removeAttribute("data-session-streaming");
      }, mode);
      const working = await dock.evaluate((element) => {
        const style = getComputedStyle(element);
        return { fill: style.backgroundColor, filter: style.backdropFilter };
      });
      await expect(box).toHaveCSS("background-color", working.fill);
      await expect(box).toHaveCSS("backdrop-filter", working.filter);
      for (const [node, opacity] of [
        [message, 42],
        [page.locator("[data-transcript-reply]").last(), 90],
      ] as const) {
        // The reading surface blurs only by the Transcript surface blur setting (0 by default), not by the dock glass.
        await expect(node).toHaveCSS("backdrop-filter", "none");
        await expect(node).toHaveCSS(
          "background-color",
          await expectedMessageFill(node, opacity, mode === "forced-colors", node === message),
        );
      }
    }
  });
}

for (const light of [true, false])
  test(`a flat transcript glass drops only the per-message blur ${light ? "light" : "dark"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // The default scene behind the pane keeps the transcript flat on every engine.
    await page.addInitScript(() => localStorage.setItem("bycoda.liveBackground.v1", "none"));
    await page.goto(url({ goal: "" }, light));
    // Turn the Transcript surface blur on so each message opens its own backdrop layer.
    await page.evaluate(() => {
      const root = document.documentElement;
      root.classList.add("has-chat-background");
      // Your own messages have no surface by default, so there would be nothing to blur.
      root.toggleAttribute("data-chat-user-surface-off", false);
      root.style.setProperty("--appearance-user-message-opacity", "42%");
      root.setAttribute("data-transcript-surface", "reply");
      root.toggleAttribute("data-transcript-blur", true);
      root.style.setProperty("--appearance-transcript-surface-blur", "12px");
    });
    const pane = page.locator(".chat-pane-background");
    const box = page.locator("[data-composer-box]");
    const message = page.locator('[data-prompt-anchor="user-39"] .user-message-bubble');
    const reply = page.locator("[data-transcript-reply]").last();
    const glass = await box.evaluate((element) => getComputedStyle(element).backdropFilter);
    expect(glass).not.toBe("none");
    // The bubble fades to the fill it was just given; compare settled colors.
    await message.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    const fills = async () =>
      Promise.all(
        [message, reply, box].map((node) =>
          node.evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.backgroundColor, style.borderColor, style.boxShadow, style.borderRadius];
          }),
        ),
      );
    const before = await fills();
    // Without the marker every message carries the blur; with it, only the repeated blur is gone.
    if ((await pane.getAttribute("data-transcript-glass")) !== "flat") {
      await expect(message).toHaveCSS("backdrop-filter", "blur(12px)");
      await expect(reply).toHaveCSS("backdrop-filter", "blur(12px)");
      await pane.evaluate((element) => element.setAttribute("data-transcript-glass", "flat"));
    }
    await expect(message).toHaveCSS("backdrop-filter", "none");
    await expect(reply).toHaveCSS("backdrop-filter", "none");
    await expect(box).toHaveCSS("backdrop-filter", glass);
    expect(await fills()).toEqual(before);
    await pane.evaluate((element) => element.removeAttribute("data-transcript-glass"));
  });

test("saved chat message appearance reaches the real transcript", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "bycoda.appearancePreferences.v1",
      JSON.stringify({
        userMessageOpacity: 100,
        transcriptSurface: "off",
        messageColor: "neutral",
      }),
    );
  });
  await page.goto(url());
  const root = page.locator("html");
  const message = page.locator('[data-prompt-anchor="user-39"] .user-message-bubble');
  const reply = page.locator(
    '[data-transcript-reply]:has([data-selectable-agent-response="reply-39"])',
  );
  await expect(root).toHaveAttribute("data-chat-message-color", "neutral");
  await expect(root).toHaveAttribute("data-transcript-surface", "off");
  await expect(reply).toHaveCSS("backdrop-filter", "none");
  await expect(message).toHaveCSS(
    "background-color",
    await expectedMessageFill(message, 100, false, true),
  );
  await expect(reply).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

for (const [light, width] of [
  [true, 800],
  [false, 1280],
] as const) {
  test(`composer translucency with a docked question ${light ? "light" : "dark"} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url({ "docked-question": "" }, light));
    await page.evaluate(() => {
      const root = document.documentElement;
      root.classList.add("has-chat-background", "chat-background-effect-ready");
      root.style.setProperty(
        "--chat-background-image",
        "linear-gradient(120deg, oklch(55% 0.18 255), oklch(70% 0.17 170))",
      );
      root.style.setProperty("--chat-background-session-opacity", "0.65");
    });
    const box = page.locator("[data-composer-box]");
    const question = box.locator("[data-composer-question-dock]");
    await expect(question).toBeVisible();
    await expect(page.locator(".agent-transcript [data-question-form]")).toHaveCount(0);
    const selection = question.getByRole("radio", { name: /First target/ });
    await question.getByText("First target", { exact: true }).click();
    for (const mode of ["glass", "no-blur", "streaming", "forced-colors"] as const) {
      await page.emulateMedia({ forcedColors: mode === "forced-colors" ? "active" : "none" });
      await page.evaluate((state) => {
        document.documentElement.toggleAttribute("data-performance-no-blur", state === "no-blur");
        const session = document.querySelector(".chat-pane-background");
        session?.removeAttribute("data-session-streaming");
        if (state === "streaming") session?.setAttribute("data-session-streaming", "true");
      }, mode);
      // The outer composer owns the backdrop filter.
      expect(await question.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe(
        "none",
      );
      const actual = await box.evaluate((element) => {
        const s = getComputedStyle(element);
        const sample = document.createElement("canvas").getContext("2d")!;
        sample.fillStyle = s.backgroundColor;
        sample.fillRect(0, 0, 1, 1);
        return { alpha: sample.getImageData(0, 0, 1, 1).data[3]!, filter: s.backdropFilter };
      });
      expect(actual.alpha).toBeGreaterThan(0);
      if (mode === "glass") {
        expect(actual.alpha).toBeLessThan(255);
        expect(actual.filter).toContain("blur(");
      } else {
        expect(actual.alpha).toBe(255);
        expect(actual.filter).toBe("none");
      }
      await expect(selection).toBeChecked();
    }
  });
}

for (const turns of [0, 2]) {
  test(`saved draft opens in composer with ${turns} history turns`, async ({ page }) => {
    await page.goto(url({ savedDraft: "", turns: String(turns) }));
    await expect(field(page)).toHaveValue("Saved draft for editing");
    await expect(field(page)).toBeEditable();
    if (turns)
      await expect(page.getByText("Question 1: what should happen with item 1?")).toBeVisible();
    expect((await fixtureEvents(page)).sends).toBe(0);
  });
}
const state = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(".agent-transcript")!;
    const dock = document.querySelector<HTMLElement>("[data-session-composer]")!;
    const input = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea")!;
    const dockBounds = dock.getBoundingClientRect();
    const transcriptBounds = el.getBoundingClientRect();
    return {
      top: el.scrollTop,
      distance: el.scrollHeight - el.scrollTop - el.clientHeight,
      viewport: Math.min(transcriptBounds.bottom, dockBounds.top) - transcriptBounds.top,
      dock: dockBounds.height,
      field: input.getBoundingClientRect().height,
      fieldScrolls: input.scrollHeight > input.clientHeight + 1,
      reading: !!document.querySelector("[data-composer][data-composer-reading]"),
    };
  });
// Upper bound for waits on work that the browser paces. The transcript paints a few turns and
// grows to its 20-turn window in a low-priority transition (about 1 s on a free machine), and
// WebKit animates a long wheel delta frame by frame: on a starved CI runner (a Linux WebKit under
// load sat idle for 4-7 s before reaching the end) either takes longer than the 5 s default. It only
// bounds the wait; every expected value stays as it was.
const SETTLE_WAIT = 20_000;
async function wheel(page: Page, deltaY: number) {
  const box = (await scroller(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.wheel(0, deltaY);
  await page.waitForTimeout(120);
}
async function readHistory(page: Page, deltaY = -1800) {
  const start = await state(page);
  await wheel(page, deltaY);
  await expect(reading(page)).toHaveCount(1, { timeout: SETTLE_WAIT });
  // The composer resizes the transcript while it enters reading mode. Wait
  // until the actual distance from the end has moved and settled.
  let lastDistance: number | undefined;
  let steady = 0;
  await expect
    .poll(
      async () => {
        const current = await state(page);
        steady = current.distance === lastDistance ? steady + 1 : 0;
        lastDistance = current.distance;
        return steady >= 2 && current.distance - start.distance > 100;
      },
      { timeout: SETTLE_WAIT },
    )
    .toBe(true);
  // Let the dock motion settle before measuring.
  await page.waitForTimeout(350);
}
async function open(page: Page, query: Record<string, string> = {}, light = false) {
  await page.goto(url(query, light));
  await expect(field(page)).toBeVisible({ timeout: SETTLE_WAIT });
  // The fixture has 40 turns. Wait for the full initial 20-turn window. The
  // first, shorter paint can also hold the same scroll height for two samples.
  await expect(scroller(page).locator('[data-transcript-turn="user-20"]')).toBeAttached({
    timeout: SETTLE_WAIT,
  });
  await expect
    .poll(async () => (await state(page)).distance, { timeout: SETTLE_WAIT })
    .toBeLessThan(2);
}

for (const light of [false, true]) {
  const theme = light ? "light" : "dark";
  test.describe(theme, () => {
    test("normal at the end, compact while reading history, normal on focus and at the end", async ({
      page,
    }) => {
      // The settle waits above can each take seconds on a starved runner (see SETTLE_WAIT).
      test.slow();
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page, {}, light);
      const normal = await state(page);
      expect(normal.reading).toBe(false);
      await capture(page, `${theme}-1280-1-bottom-normal`);

      await readHistory(page);
      const compact = await state(page);
      expect(compact.field).toBeLessThan(normal.field);
      expect(compact.dock).toBeLessThan(normal.dock - 30);
      await capture(page, `${theme}-1280-2-reading-compact-empty`);

      // Focus restores the normal layout without moving the reading position.
      const before = (await state(page)).top;
      await field(page).click();
      await expect(reading(page)).toHaveCount(0, { timeout: SETTLE_WAIT });
      await page.waitForTimeout(350);
      const focused = await state(page);
      expect(Math.abs(focused.top - before)).toBeLessThanOrEqual(1);
      expect(focused.dock).toBeGreaterThan(compact.dock + 30);
      // Compare at the same scroll position, with the jump row present in both layouts.
      expect(compact.viewport).toBeGreaterThan(focused.viewport + 30);
      await capture(page, `${theme}-1280-3-focused-normal`);

      // Leaving focus while still reading history compacts again.
      await page.locator(".agent-transcript").click({ position: { x: 40, y: 40 } });
      await expect(reading(page)).toHaveCount(1, { timeout: SETTLE_WAIT });
      await page.waitForTimeout(350);
      expect(Math.abs((await state(page)).top - before)).toBeLessThanOrEqual(1);

      // Returning to the end restores the normal layout and following. The wheel's animated
      // scroll reaches the end first; the layout and the pinned end follow it.
      await wheel(page, 20000);
      await expect(reading(page)).toHaveCount(0, { timeout: SETTLE_WAIT });
      await expect
        .poll(async () => (await state(page)).distance, { timeout: SETTLE_WAIT })
        .toBeLessThan(2);
      await page.waitForTimeout(350);
      const end = await state(page);
      expect(end.distance).toBeLessThan(2);
      expect(Math.abs(end.dock - normal.dock)).toBeLessThanOrEqual(1);
    });

    // The next two measure geometry and state only, so one theme covers them.
    if (!light) return;

    test("one mounted textarea keeps its draft, caret and size to its content", async ({
      page,
    }) => {
      // Four full page loads, each about 2.3 s on a free machine (see SETTLE_WAIT, plus the
      // reading-mode dock motion). The 30 s default left no margin on a CI runner that is 2-3x
      // slower, which timed out inside open(). The expectations are unchanged.
      test.slow();
      await page.setViewportSize({ width: 1280, height: 800 });
      const heights: Record<string, number> = {};
      let long: Awaited<ReturnType<typeof state>> | undefined;
      for (const draft of ["none", "short", "multi", "long"]) {
        await open(page, { draft }, light);
        await page.evaluate(() => {
          const input = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea")!;
          (window as unknown as { mounted: HTMLTextAreaElement }).mounted = input;
          input.setSelectionRange(2, Math.min(7, input.value.length));
        });
        const full = await state(page);
        await readHistory(page);
        const compact = await state(page);
        heights[draft] = compact.field;
        if (draft === "long") long = compact;
        expect(compact.field).toBeLessThanOrEqual(full.field);
        await capture(page, `${theme}-1280-4-reading-draft-${draft}`);
        await field(page).focus();
        await expect(reading(page)).toHaveCount(0);
        const kept = await page.evaluate(() => {
          const input = document.querySelector<HTMLTextAreaElement>("[data-composer] textarea")!;
          const mounted = (window as unknown as { mounted: HTMLTextAreaElement }).mounted;
          return {
            same: input === mounted,
            start: input.selectionStart,
            end: input.selectionEnd,
            length: input.value.length,
            textareas: document.querySelectorAll("textarea").length,
          };
        });
        expect(kept.same).toBe(true);
        expect(kept.textareas).toBe(1);
        expect(kept.start).toBe(Math.min(2, kept.length));
        expect(kept.end).toBe(Math.min(7, kept.length));
      }
      // Empty and short drafts share one readable row; more text gets more room.
      expect(heights.none).toBe(heights.short);
      expect(heights.multi).toBeGreaterThan(heights.short + 20);
      expect(heights.long).toBeGreaterThanOrEqual(heights.multi);
      // A very long draft is capped and scrolls inside the field. Its compact state was read in
      // the loop above after the same fresh load and history read.
      expect(long!.field).toBeLessThanOrEqual(132 + 2);
      expect(long!.fieldScrolls).toBe(true);
    });

    test("reading history leaves no empty space under the composer", async ({ page }) => {
      await page.setViewportSize({ width: 840, height: 800 });
      await open(page, { workspaceChips: "" }, light);
      await readHistory(page);
      const gap = () =>
        page.evaluate(() => {
          const bottom = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect().bottom;
          return window.innerHeight - bottom("[data-composer-box]");
        });
      expect(await gap()).toBeLessThanOrEqual(12);
      // Hidden text inside the transcript must not give the pane's clipping ancestors a scroll
      // range: revealing a heading or a focus move would then lift the whole pane, composer included.
      await page.evaluate(() => {
        for (
          let element = document.querySelector(".agent-transcript")!.parentElement;
          element;
          element = element.parentElement
        )
          element.scrollTop = 200;
      });
      expect(await gap()).toBeLessThanOrEqual(12);
    });

    test("does not toggle back and forth after compacting", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page, { draft: "short" }, light);
      await page.evaluate(() => {
        const toggles: boolean[] = [];
        (window as unknown as { toggles: boolean[] }).toggles = toggles;
        new MutationObserver(() => {
          toggles.push(!!document.querySelector("[data-composer][data-composer-reading]"));
        }).observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ["data-composer-reading"],
        });
      });
      // A gentle upward scroll that ends just past the entry distance.
      await wheel(page, -230);
      await page.waitForTimeout(800);
      const toggles = await page.evaluate(
        () => (window as unknown as { toggles: boolean[] }).toggles,
      );
      expect(toggles.length).toBeLessThanOrEqual(1);
    });
  });
}

test("the first click on a compact control opens its menu and the layout stays normal while open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { draft: "short" });
  await readHistory(page);
  const compact = await state(page);

  // First click on a compact control opens it; nothing is sent or switched.
  await page.locator("[data-composer-model-controls] button").first().click();
  await expect(reading(page)).toHaveCount(0);
  // Shared tooltips also use popover frames; the pointer may rest on a hinted control.
  const menu = page
    .locator("[data-popover-side]:not([role='tooltip']):not(:has([role='tooltip']))")
    .first();
  await expect(menu).toBeVisible();
  await page.waitForTimeout(350);
  // The menu stays attached to its trigger after the layout swap.
  const trigger = await page.locator("[data-composer-model-controls] button").first().boundingBox();
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(trigger!.y + 2);
  expect(trigger!.y - (menuBox.y + menuBox.height)).toBeLessThan(40);
  await capture(page, "dark-1280-5-model-menu-from-reading");
  expect((await fixtureEvents(page)).sends).toBe(0);

  // Focus inside the menu is still the composer: no compacting while it is open.
  await page.waitForTimeout(250);
  await expect(reading(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(reading(page)).toHaveCount(0);
  expect((await state(page)).dock).toBeGreaterThan(compact.dock + 30);
  expect((await fixtureEvents(page)).sends).toBe(0);
});

test("keyboard Tab through the composer and its upload button never compacts it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { draft: "short" });
  await readHistory(page);
  await field(page).focus();
  await expect(reading(page)).toHaveCount(0);
  for (let index = 0; index < 4; index++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(120);
    await expect(reading(page)).toHaveCount(0);
  }
  const add = page.getByRole("button", { name: "Upload file", exact: true });
  await add.focus();
  await expect(add).toBeFocused();
  await page.waitForTimeout(250);
  await expect(reading(page)).toHaveCount(0);
  // Focus leaving the composer while still reading history compacts it again.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(reading(page)).toHaveCount(1);
});

test("a click on the compact box focuses the input without sending", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { draft: "short" });
  await readHistory(page);
  const box = (await page.locator("[data-composer-box]").boundingBox())!;
  // The box edge above the text, outside any control.
  await page.mouse.click(box.x + box.width / 2, box.y + 2);
  await expect(field(page)).toBeFocused();
  await expect(reading(page)).toHaveCount(0);
  expect((await fixtureEvents(page)).sends).toBe(0);
});

for (const light of [false, true])
  test(`streaming does not move a reader of history; at the end it keeps following (${light ? "light" : "dark"})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, {}, light);
    // Following the end while a reply streams.
    await stream(page, 30);
    await expect.poll(async () => (await state(page)).distance).toBeLessThan(2);
    await stream(page, 30);
    // The reply renders after its Markdown is parsed off the main thread, so a view at the end can
    // still grow and follow. Wait for all streamed text before taking the reader's start position.
    await expect(scroller(page)).toContainText(
      "Streaming words keep arriving here. ".repeat(60).trim(),
      { timeout: SETTLE_WAIT },
    );
    await expect.poll(async () => (await state(page)).distance).toBeLessThan(2);
    // Reading history while it continues.
    await readHistory(page);
    const reader = (await state(page)).top;
    for (let index = 0; index < 5; index++) {
      await stream(page, 20);
      await page.waitForTimeout(80);
    }
    expect(Math.abs((await state(page)).top - reader)).toBeLessThanOrEqual(1);
    await expect(reading(page)).toHaveCount(1);
    // The stop control stays reachable while the turn runs.
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await finish(page);
    // Back at the end: the normal layout returns and following resumes.
    await wheel(page, 20000);
    await expect(reading(page)).toHaveCount(0);
    // A dispatched wheel and normal composer alone do not prove its off-thread
    // scroll reached the end. Verify that precondition with the same strict bound.
    await expect.poll(async () => (await state(page)).distance).toBeLessThan(2);
    await stream(page, 40);
    await expect.poll(async () => (await state(page)).distance).toBeLessThan(2);
    await testInfo.attach("following-geometry", {
      body: JSON.stringify(await state(page)),
      contentType: "application/json",
    });
    await page.screenshot({ path: testInfo.outputPath("streaming-following-end.png") });
  });

test("reduced motion swaps the layout without an animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { draft: "short" });
  await page.evaluate(() => {
    const dock = document.querySelector<HTMLElement>("[data-session-composer]")!;
    (window as unknown as { animations: number }).animations = 0;
    const animate = dock.animate.bind(dock);
    dock.animate = (...args: Parameters<typeof animate>) => {
      (window as unknown as { animations: number }).animations++;
      return animate(...args);
    };
  });
  await wheel(page, -1800);
  await expect(reading(page)).toHaveCount(1);
  await field(page).focus();
  await expect(reading(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { animations: number }).animations)).toBe(
    0,
  );
});

const SHORT_WINDOW_SIZES = [
  { width: 800, height: 800, label: "800" },
  { width: 1280, height: 560, label: "1280x560" },
];
for (const [index, entry] of themeByWidth([800, 1280]).entries()) {
  const size = SHORT_WINDOW_SIZES[index]!;
  const light = entry.theme === "light";
  test(`narrow and short windows keep the composer usable (${size.label}, ${light ? "light" : "dark"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await open(page, { draft: "wrap", attach: "" }, light);
    const theme = light ? "light" : "dark";
    await capture(page, `${theme}-${size.label}-1-bottom-normal`);
    await readHistory(page);
    const compact = await state(page);
    expect(compact.dock).toBeLessThan(size.height / 2);
    expect(compact.field).toBeLessThanOrEqual(132 + 2);
    await capture(page, `${theme}-${size.label}-2-reading-compact-wrapped-draft`);
    await field(page).focus();
    await expect(reading(page)).toHaveCount(0);
    await capture(page, `${theme}-${size.label}-3-focused-normal`);
    // Send and the model control stay reachable while reading.
    await page.locator(".agent-transcript").click({ position: { x: 30, y: 30 } });
    await expect(reading(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(page.locator("[data-composer-model-controls] button").first()).toBeVisible();
  });
}

test("a real Chromium IME composition keeps the full layout and commits into the same draft", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Input.imeSetComposition is a Chromium DevTools protocol command",
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await readHistory(page);
  await field(page).click();
  await expect(reading(page)).toHaveCount(0);
  await page.waitForTimeout(350);
  const before = await state(page);
  await page.evaluate(() => {
    (window as unknown as { imeNode: Element }).imeNode = document.querySelector(
      "[data-composer] textarea",
    )!;
  });
  // Chromium's input-method path (compositionstart/update), not synthetic events.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
  await expect(field(page)).toHaveValue(/かな/);
  await page.waitForTimeout(200);
  expect((await state(page)).reading).toBe(false);
  await cdp.send("Input.insertText", { text: "仮名" });
  await expect(field(page)).toHaveValue(/仮名/);
  const after = await state(page);
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { imeNode: Element }).imeNode ===
        document.querySelector("[data-composer] textarea"),
    ),
  ).toBe(true);
  // Leaving the composer while still reading compacts it again with the committed text.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(reading(page)).toHaveCount(1);
  await expect(field(page)).toHaveValue(/仮名/);
});

test("a file dragged over the compact composer gets the full drop target until it leaves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await readHistory(page);
  const drag = (type: string) =>
    page.evaluate((name) => {
      const dock = document.querySelector<HTMLElement>("[data-session-composer]")!;
      const data = new DataTransfer();
      data.items.add(new File(["x"], "note.txt", { type: "text/plain" }));
      dock.dispatchEvent(
        new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: data }),
      );
    }, type);
  await drag("dragenter");
  await expect(reading(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(reading(page)).toHaveCount(0);
  await drag("dragleave");
  await expect(reading(page)).toHaveCount(1);
});

// Reading mode under every supported control density (compact | comfortable | touch).
// Density changes shared control heights; the dock must still shrink while reading,
// stay one row when empty, return to the normal layout on focus and keep its controls.
const overflow = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const dock = document.querySelector<HTMLElement>("[data-session-composer]")!;
    const bounds = dock.getBoundingClientRect();
    const clipped = [...dock.querySelectorAll<HTMLElement>("button, textarea")].filter((el) => {
      const box = el.getBoundingClientRect();
      return (
        box.width > 0 &&
        (box.right > bounds.right + 1 || box.left < bounds.left - 1 || box.right > innerWidth + 1)
      );
    });
    return {
      page: root.scrollWidth - root.clientWidth,
      dock: dock.scrollWidth - dock.clientWidth,
      clipped: clipped.map((el) => el.getAttribute("aria-label") ?? el.tagName),
    };
  });
for (const [density, light, draft] of [
  ["compact", false, "none"],
  ["comfortable", true, "short"],
  ["touch", false, "short"],
] as const) {
  const theme = light ? "light" : "dark";
  test(`density ${density}: bottom normal, reading compact, focus normal (${theme}, ${draft} draft)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, { density, draft }, light);
    expect(await page.evaluate(() => document.documentElement.dataset.controlDensity)).toBe(
      density,
    );
    const normal = await state(page);
    expect(normal.reading).toBe(false);
    expect(await overflow(page)).toEqual({ page: 0, dock: 0, clipped: [] });
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(page.locator("[data-composer-model-controls] button").first()).toBeVisible();

    await readHistory(page);
    const compact = await state(page);
    expect(compact.dock).toBeLessThan(normal.dock - (draft === "none" ? 30 : 20));
    expect(compact.field).toBeLessThan(normal.field);
    if (draft === "none") {
      // One row when empty: no taller than a single line plus the field padding.
      expect(await field(page).getAttribute("rows")).toBe("1");
      expect(compact.field).toBeLessThanOrEqual(48);
      expect(compact.fieldScrolls).toBe(false);
    }
    expect(await overflow(page)).toEqual({ page: 0, dock: 0, clipped: [] });
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(page.locator("[data-composer-model-controls] button").first()).toBeVisible();

    const before = (await state(page)).top;
    await field(page).click();
    await expect(reading(page)).toHaveCount(0);
    await page.waitForTimeout(350);
    const focused = await state(page);
    expect(Math.abs(focused.top - before)).toBeLessThanOrEqual(1);
    expect(Math.abs(focused.dock - normal.dock)).toBeLessThanOrEqual(2);
    expect(compact.viewport).toBeGreaterThan(focused.viewport + 20);
    expect(await overflow(page)).toEqual({ page: 0, dock: 0, clipped: [] });
  });
}

test.describe("touch input", () => {
  test.use({ hasTouch: true });
  test("a tap on the compact composer focuses the same draft without sending", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 800 });
    await open(page, { draft: "short" });
    await readHistory(page);
    const before = await field(page).inputValue();
    const box = (await page.locator("[data-composer-box]").boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 2);
    await expect(reading(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue(before);
    expect((await fixtureEvents(page)).sends).toBe(0);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  });
});

for (const { theme, width } of themeByWidth([800, 1280]))
  test(`shared pane drag affordance ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/chat/composer-compact.html?split&pane-grab${theme === "light" ? "&light" : ""}`,
    );
    const header = page.locator("[data-session-header]").first();
    await expect(header).toHaveCSS("cursor", "grab");
    const box = await header.boundingBox();
    if (!box) throw new Error("Missing pane header");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 2);
    await page.mouse.down();
    await expect(header).toHaveCSS("cursor", "grabbing");
    await expect.poll(() => page.evaluate(() => window.compactFixture.events.paneDrags)).toBe(1);
    await page.mouse.up();
    await page.screenshot({
      path: `temp/verification/session-last-interactions/pane-${theme}-${width}.png`,
    });
  });

// Runtime layout contracts for the composer in a real 320 px pane, in both themes at both window
// sizes. The session pane becomes the 320 px pane; the dock must fit it without clipping.
for (const { theme, width } of PANE_MATRIX)
  test(`composer dock keeps its layout contracts in a 320px pane ${theme} ${width}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(url({}, theme === "light"));
    await expect(field(page)).toBeVisible();
    await openPane(page, { theme, width, pane: "main[data-integrated-session]" });
    await expectLayoutContracts(page, {
      surface: "composer dock (320px pane)",
      root: "[data-session-composer]",
      allow: {
        overflow: [
          {
            selector: ".cm-scroller, textarea",
            reason: "The draft field scrolls its own long text vertically inside the editor.",
          },
        ],
        gap: [
          {
            selector: ".composer-controls",
            reason:
              "In a pane under 31rem the toolbar packs its icon buttons at 4px so Stop and Send stay on one row; the model chip keeps its 6px glyph gap.",
          },
        ],
      },
    });
  });

for (const [density, height] of [
  ["compact", 28],
  ["comfortable", 32],
  ["touch", 48],
] as const) {
  test(`workspace row stays compact with readable controls (${density})`, async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 640 });
    await page.goto(url({ workspaceChips: "1", turns: "0", density, draft: "short" }));
    const row = page.locator("[data-composer-workspace]");
    await expect(row.getByRole("button", { name: "Branch main" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Folders for this session" })).toBeVisible();
    const chips = row.locator("[data-composer-chip]");
    await expect(chips).toHaveCount(4);
    // WebKit rounds the compact text line up by one pixel.
    await expect.poll(() => row.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(height + 1);
    for (const chip of await chips.all()) {
      await expect(chip).toBeInViewport({ ratio: 1 });
      expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(
        density === "touch" ? 44 : 24,
      );
      await chip.click({ trial: true });
    }
  });
}

// Composer contract: at 800 px the machine, checkout and branch chips show readable labels, and the
// access shield names its mode only off the default. Chips are the buttons of the workspace controls.
for (const { theme, width } of PANE_MATRIX.filter((entry) => entry.width === 800))
  test(`composer workspace chips show readable labels at 800px ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ workspaceChips: "1", turns: "0" }, theme === "light"));
    const controls = page.locator("[data-composer-workspace-controls]");
    await expect(controls).toBeVisible();
    await expect(controls.getByRole("button", { name: /^Run on:/ })).toHaveText("This computer");
    await expect(
      controls.getByRole("button", { name: "Workspace Current checkout" }),
    ).toBeVisible();
    await expect(controls.getByRole("button", { name: "Branch main", exact: true })).toBeVisible();
    await capture(page, `workspace-draft-${width}-${theme}`);
    await expectWorkspaceAlignment(page);
    const chips = await controls.locator("button, [role='combobox']").evaluateAll((nodes) =>
      nodes
        .filter((node) => node.getBoundingClientRect().width > 0)
        .map((node) => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let text = "";
          for (let n = walker.nextNode(); n; n = walker.nextNode()) text += n.textContent ?? "";
          const label = text.replace(/\s+/g, " ").trim();
          const box = node.getBoundingClientRect();
          return {
            name: node.getAttribute("aria-label") ?? label,
            label,
            width: box.width,
            clipped: node.scrollWidth > node.clientWidth + 1,
          };
        }),
    );
    expect(chips.length, "workspace controls render their chips").toBeGreaterThanOrEqual(3);
    for (const chip of chips) {
      expect(
        chip.label.length,
        `chip "${chip.name}" shows a readable label, not an icon alone`,
      ).toBeGreaterThan(0);
      expect(chip.clipped, `chip "${chip.name}" label is not clipped`).toBe(false);
    }
  });

test("the access shield shows its name only off the default mode", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await page.goto(url());
  const trigger = page.locator("[data-access-picker-trigger]");
  await expect(trigger).toBeVisible();
  const iconOnly = () =>
    trigger.evaluate((node) => ({
      text: ((node as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim(),
      glyphs: node.querySelectorAll("svg").length,
      name: node.getAttribute("aria-label") ?? "",
    }));
  const check = async (mode: string) => {
    const state = await iconOnly();
    expect(state.text, `access shield (${mode}) stays compact as an icon`).toBe("");
    expect(state.glyphs, `access shield (${mode}) shows its icon`).toBeGreaterThan(0);
    expect(state.name.length, `access shield (${mode}) keeps an accessible name`).toBeGreaterThan(
      0,
    );
  };
  await check("initial");
  await trigger.click();
  const options = page.locator("[data-access-picker]").getByRole("option");
  const count = await options.count();
  expect(count, "the access menu lists every mode").toBeGreaterThan(1);
  await page.keyboard.press("Escape");
  const selectedNames = new Set<string>();
  for (let index = 0; index < count; index++) {
    await trigger.click();
    const option = page.locator("[data-access-picker]").getByRole("option").nth(index);
    const mode = (await option.textContent())?.trim() ?? String(index);
    if (await option.isDisabled()) {
      await page.keyboard.press("Escape");
      continue;
    }
    await option.click();
    await check(mode);
    selectedNames.add((await trigger.getAttribute("aria-label")) ?? "");
    await trigger.click();
    await expect(options.nth(index)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
  }
  expect(selectedNames.size).toBeGreaterThan(1);
});

for (const { theme, width } of themeByWidth([420, 800, 1280])) {
  const light = theme === "light";
  test(`shows a send on the Send button and keeps the box at ${width}px ${light ? "light" : "dark"}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ sendingSteer: "", turns: "4" }, light));
    // The steer is a normal message, its progress is on Send, and nothing sits above the chat.
    const send = page.getByRole("button", { name: "Sending…", exact: true });
    await expect(send).toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await expect(field(page)).toBeVisible();
    await expect(field(page)).toBeEditable();
    await expect(page.locator('[data-prompt-anchor="sending-steer"]')).toContainText(
      "Use the blue theme",
    );
    await expect(page.getByRole("button", { name: /draft$/i })).toHaveCount(0);
    await expect(page.getByText("Waiting for the host to confirm your request.")).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath(`sending-${width}-${light ? "light" : "dark"}.png`),
    });
  });
}

for (const { theme, width } of PANE_MATRIX) {
  test(`follow-up controls stay in place as send progress changes (${theme} ${width})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url({ draft: "short" }, theme === "light"));
    await stream(page, 1);
    const composer = page.locator("[data-composer]");
    if (width === 800) {
      await composer.evaluate((element) => (element.style.maxInlineSize = "22rem"));
    }
    const action = composer.locator("button:has(.composer-action-label)");
    const upload = composer.getByRole("button", { name: "Upload file" });
    const box = composer.locator("[data-composer-box]");
    const layout = async () =>
      Promise.all([box.boundingBox(), upload.boundingBox(), action.boundingBox()]);
    await expect(action).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const before = await layout();

    for (const label of ["Uploading attachment: 100%", "Sending…", undefined]) {
      await page.evaluate((value) => window.compactFixture.setSendingLabel(value), label);
      await expect(
        composer.getByRole("button", { name: label ?? "Steer", exact: true }),
      ).toBeVisible();
      await expect.poll(layout).toEqual(before);
    }

    await expect(field(page)).toHaveValue("Summarise the failing tests");
    await capture(page, `follow-up-stable-${theme}-${width}`);
  });
}

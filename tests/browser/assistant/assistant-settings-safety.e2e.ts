import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

const translations = JSON.parse(
  await readFile(new URL("../../../src/shared/i18n/locales/tr.json", import.meta.url), "utf8"),
);
const tr = (key: string) => translations[key] ?? key;

for (const { theme, width } of themeByWidth([1280, 800])) {
  test(`settings and quick setup open the same AI interview ${theme} ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(
      `/tests/browser/assistant/assistant-room.html?real-controls&interview&lang=tr&theme=${theme}`,
    );
    await page.getByRole("button", { name: tr("Settings"), exact: true }).click();
    const settings = page.getByRole("dialog");
    const interview = page.getByRole("dialog", { name: tr("Create with AI"), exact: true });
    const setupWithAI = (dialog: Locator) =>
      dialog.getByRole("button", { name: tr("Set up with AI"), exact: true });
    await settings.getByRole("tab", { name: tr("Personal"), exact: true }).click();
    await setupWithAI(settings).click();
    await expect(
      interview.getByRole("textbox", { name: tr("Your answer"), exact: true }),
    ).toBeVisible();
    await interview.getByRole("button", { name: tr("Cancel"), exact: true }).click();
    await settings.getByRole("button", { name: tr("Quick setup"), exact: true }).click();
    const setup = page.getByRole("dialog", { name: tr("Set up"), exact: true });
    await expect(setup.getByRole("button", { name: tr("Start"), exact: true })).toBeVisible();
    await setup.screenshot({
      path: `temp/verification/assistant-settings/quick-setup-ai-${theme}-${width}.png`,
      animations: "disabled",
    });
    await setupWithAI(setup).click();
    await expect(
      interview.getByRole("textbox", { name: tr("Your answer"), exact: true }),
    ).toBeVisible();
    await interview.getByRole("button", { name: tr("Cancel"), exact: true }).click();
    await expect(setupWithAI(setup)).toBeFocused();
    expect((await requests(page)).filter((r) => r.input.op === "profile.update")).toEqual([]);

    await setupWithAI(setup).click();
    await interview
      .getByRole("textbox", { name: tr("Your answer"), exact: true })
      .fill("Türkçe ve kısa yanıtlar ver.");
    await interview.getByRole("button", { name: tr("Preview assistant"), exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as any).interviewFixture.requests.length))
      .toBe(1);
    await page.evaluate(() =>
      (window as any).interviewFixture.resolve({
        kind: "proposal",
        summary: "Kısa Türkçe yanıtlar.",
        profile: {
          name: "Emir AI",
          persona: "Kısa yanıtlar ver.",
          perWakeTokenCap: 9000,
          summaryRefreshMessages: 25,
          chiefSoftContext: 60000,
          chiefHardContext: 120000,
          voiceNarration: true,
        },
      }),
    );
    await page.getByRole("button", { name: tr("Apply to settings"), exact: true }).click();
    await expect(
      setup.getByRole("textbox", { name: tr("Assistant name"), exact: true }),
    ).toHaveValue("Emir AI");
    expect((await requests(page)).filter((r) => r.input.op === "profile.update")).toEqual([]);
    await setup.getByRole("button", { name: tr("Start"), exact: true }).click();
    await expect(setup).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__setupProfile)).toMatchObject({
      name: "Emir AI",
      persona: "Kısa yanıtlar ver.",
      perWakeTokenCap: 9000,
      summaryRefreshMessages: 25,
      chiefSoftContext: 60000,
      chiefHardContext: 120000,
      voiceNarration: true,
    });
  });
}

async function requests(page: Page) {
  return page.evaluate(() => (window as any).__setupRequests ?? []) as Promise<
    Array<{ method: string; input: { op: string } }>
  >;
}
async function openSettings(page: Page, extra = "") {
  await page.goto(
    `/tests/browser/assistant/assistant-room.html?real-controls&desktop&manual&native-consent&lang=tr${extra}`,
  );
  await page.getByRole("button", { name: tr("Settings"), exact: true }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.getByRole("tab", { name: tr("Access"), exact: true }).click();
  return dialog;
}
/** The alert owns one plain sentence; the raw Host text sits behind its Details link. */
async function expectStatusUnavailable(page: Page, section: Locator) {
  const alert = section.getByRole("alert");
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText(tr("Computer use could not complete this."));
  await alert.getByRole("button", { name: new RegExp(`^${tr("Details")}`) }).click();
  await expect(page.getByLabel(tr("Error details"), { exact: true })).toContainText(
    "Desktop status unavailable",
  );
  await page.keyboard.press("Escape");
}

test("Access keeps computer controls visible and folds individual grants and helper files", async ({
  page,
}) => {
  const dialog = await openSettings(page);
  const authority = dialog.getByText(tr("Assistant authority"), { exact: true });
  const helper = dialog.getByRole("textbox", { name: tr("Helper file"), exact: true });
  await expect(
    dialog.getByRole("switch", { name: tr("Enable computer use"), exact: true }),
  ).toBeVisible();
  const driver = dialog.getByText(tr("Driver"), { exact: true });
  await expect(driver).toBeHidden();
  await expect(authority).toBeHidden();
  await expect(helper).toHaveCount(0);
  await dialog.locator("summary").getByText(tr("Customize access"), { exact: true }).click();
  await expect(authority).toBeVisible();
  await expect(helper).toHaveCount(0);
  await dialog
    .locator("summary")
    .getByText(tr("Advanced helper settings"), { exact: true })
    .click();
  await expect(helper).toBeVisible();
  await expect(driver).toBeVisible();
  expect((await requests(page)).filter((r) => r.input.op === "configure")).toEqual([]);
});

test("turning off stops computer use immediately, without Save", async ({ page }) => {
  const dialog = await openSettings(page, "&desktop-enabled");
  const toggle = dialog.getByRole("switch", { name: tr("Enable computer use"), exact: true });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect
    .poll(() => page.evaluate(() => (window as any).__desktopFixtureConfiguration.enabled))
    .toBe(false);
  const writes = (await requests(page)).filter(
    (r) => r.method === "desktop.request" && r.input.op !== "status",
  );
  expect(writes.map((r) => r.input.op)).toEqual(["stop"]);
});
for (const state of ["disabled", "enabled-idle", "active", "stopped", "unavailable"] as const)
  test(`computer settings only read state on open: ${state}`, async ({ page }) => {
    if (state === "unavailable")
      await page.addInitScript(() => {
        (window as any).__desktopStatusFailure = true;
      });
    const params =
      state === "enabled-idle"
        ? "&desktop-enabled"
        : state === "active"
          ? "&desktop-enabled&desktop-active"
          : state === "stopped"
            ? "&desktop-stopped"
            : "";
    const dialog = await openSettings(page, params);
    const computer = dialog
      .locator("section")
      .and(dialog.getByRole("region", { name: tr("Computer use"), exact: true }));
    const toggle = computer.getByRole("switch", { name: tr("Enable computer use"), exact: true });
    const unavailable = state === "unavailable";
    if (unavailable) {
      // A failed status read leaves no stale state: the error shows and no control is offered.
      await expectStatusUnavailable(page, computer);
      await expect(toggle).toHaveCount(0);
      const before = (await requests(page)).length;
      await page.evaluate(() => {
        (window as any).__desktopStatusFailure = false;
      });
      await computer.getByRole("button", { name: tr("Refresh"), exact: true }).click();
      await expect(toggle).toBeVisible();
      await expect(computer.getByRole("alert")).toHaveCount(0);
      await expect
        .poll(async () =>
          (await requests(page))
            .slice(before)
            .filter((r) => r.input.op === "status")
            .map((r) => r.method),
        )
        .toEqual(expect.arrayContaining(["desktop.request", "desktop.helper.request"]));
    } else {
      const enabled = state === "enabled-idle" || state === "active";
      await expect(toggle).toHaveAttribute("aria-checked", String(enabled));
      await expect(computer.getByText(tr("Running"), { exact: true })).toHaveCount(
        state === "active" ? 1 : 0,
      );
      if (state === "disabled") {
        await page.evaluate(() => {
          (window as any).__desktopStatusFailure = true;
        });
        await computer.getByRole("button", { name: tr("Refresh"), exact: true }).click();
        await expectStatusUnavailable(page, computer);
        await expect(computer.getByText(tr("Running"), { exact: true })).toHaveCount(0);
      }
    }
    const requested = await requests(page);
    // The desktop itself is only ever asked for its status; an enabled draft may also let the
    // helper row prepare its pinned helper, which never enables or drives control.
    const desktopRequests = requested.filter((r) => r.method === "desktop.request");
    expect(desktopRequests.length).toBeGreaterThan(0);
    expect(desktopRequests.every((r) => r.input.op === "status")).toBe(true);
    const helperRequests = requested.filter((r) => r.method === "desktop.helper.request");
    expect(helperRequests.length).toBeGreaterThan(0);
    expect(
      helperRequests.every(
        (r) =>
          r.input.op === "status" ||
          (r.input.op === "prepare" && (state === "enabled-idle" || state === "active")),
      ),
    ).toBe(true);
  });

test("single save writes the profile and the computer draft together", async ({ page }) => {
  const dialog = await openSettings(page);
  await dialog.getByRole("tab", { name: tr("Personal"), exact: true }).click();
  await dialog
    .getByRole("textbox", { name: tr("Assistant name"), exact: true })
    .fill("Saved profile");
  await dialog.getByRole("tab", { name: tr("Access"), exact: true }).click();
  const toggle = dialog.getByRole("switch", { name: tr("Enable computer use"), exact: true });
  await toggle.click();
  // The switch edits a draft; the saved permission stays disabled until the footer saves it.
  expect(
    await page.evaluate(() => (window as any).__desktopFixtureConfiguration?.enabled ?? false),
  ).toBe(false);
  await page.evaluate(() => {
    (window as any).__desktopHoldConfigure = true;
  });
  const save = dialog.getByRole("button", { name: tr("Save"), exact: true });
  await save.click();
  await expect(dialog.getByRole("button", { name: tr("Saving…"), exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: tr("Close"), exact: true })).toBeDisabled();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(tr("Save changes before leaving?"), { exact: true })).toHaveCount(
    0,
  );
  await expect(dialog.getByRole("button", { name: tr("Quick setup"), exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).__desktopConfigureRelease());
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => (window as any).__desktopFixtureConfiguration)).toMatchObject({
    enabled: true,
    allowedApps: [],
    allowPhysicalInput: false,
  });
  await expect(dialog.getByText(tr("Running"), { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: tr("Close"), exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("Full access is the one full choice and lists each exception once in the Access panel", async ({
  page,
}) => {
  const dialog = await openSettings(page);
  const exception = (label: string) =>
    dialog.getByRole("checkbox", { name: tr(label), exact: true });
  const labels = [
    "Push to main",
    "Delete projects",
    "Delete conversations",
    "Send messages",
    "Computer use",
    "Spend money",
    "Physical input",
    "Commands",
    "File changes",
  ];
  // Opening settings grants nothing and shows no exceptions outside Full access.
  await expect(exception("Physical input")).toHaveCount(0);
  await dialog.getByRole("button", { name: new RegExp(`^${tr("Access presets")}:`) }).click();
  await expect(page.getByRole("option", { name: tr("Full autonomy"), exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: tr("Full access"), exact: true }).click();
  await dialog.locator("summary").getByText(tr("Customize access"), { exact: true }).click();
  await dialog
    .locator("summary")
    .getByText(tr("Advanced helper settings"), { exact: true })
    .click();
  for (const label of labels) {
    await expect(exception(label)).toHaveCount(1);
    await expect(exception(label)).toBeChecked();
  }
  // The individual switches behind those exceptions are not shown a second time.
  for (const name of [
    "Allow physical input",
    "Run commands without asking",
    "Allow file changes without asking",
  ])
    await expect(dialog.getByRole("switch", { name: tr(name), exact: true })).toHaveCount(0);
  await exception("Physical input").click();
  await exception("Commands").click();
  await expect(exception("Physical input")).not.toBeChecked();
  await expect(
    dialog.getByRole("button", { name: new RegExp(`^${tr("Access presets")}:`) }),
  ).toHaveAccessibleName(`${tr("Access presets")}: ${tr("Full access")}`);
  expect(
    (await requests(page)).filter((r) => ["configure", "folders.set"].includes(r.input.op)),
  ).toEqual([]);
  await dialog.getByRole("button", { name: tr("Save"), exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__desktopFixtureConfiguration))
    .toMatchObject({ enabled: true, permissionMode: "full", allowPhysicalInput: false });
  expect(await page.evaluate(() => (window as any).__foldersFixtureConfiguration)).toMatchObject({
    runWithoutAsking: false,
    allowChangesWithoutAsking: true,
  });
});

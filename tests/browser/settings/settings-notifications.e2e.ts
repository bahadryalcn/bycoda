import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { themeByWidth } from "../support/uiLayoutAssertions";

for (const { theme, width } of themeByWidth([390, 800, 1280])) {
  test(`account channels align and required deliveries have no switches: ${theme} ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(
      `/tests/browser/settings/settings.html?section=notifications&account=signedIn&theme=${theme}&lang=en`,
    );
    const rows = page.locator(".settings-row-control").filter({
      has: page.getByRole("checkbox", { name: "Account feed", exact: true }),
    });
    await expect(rows.first()).toBeVisible();
    // The size of the row's own label, with the box centred on the text.
    const layouts = await rows.evaluateAll((groups) =>
      groups.map((group) =>
        [...group.querySelectorAll("label")].map((label) => {
          const range = document.createRange();

          const box = label.querySelector("input")!.getBoundingClientRect();
          const text = [...label.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!;
          range.selectNode(text);
          const line = range.getBoundingClientRect();
          return {
            x: Math.round(box.x),
            offset: Math.abs(box.y + box.height / 2 - (line.y + line.height / 2)),
            font: getComputedStyle(label).fontSize,
            title: getComputedStyle(
              group.closest(".settings-row")!.querySelector(".settings-row-title")!,
            ).fontSize,
            top: Math.round(box.y),
          };
        }),
      ),
    );
    for (const row of layouts) {
      expect(row.length).toBeGreaterThanOrEqual(3);
      expect(row.slice(0, 3).map((cell) => cell.x)).toEqual(
        layouts[0]!.slice(0, 3).map((cell) => cell.x),
      );
      if (width === 1280) expect(new Set(row.map((cell) => cell.top)).size).toBe(1);
      for (const cell of row) {
        expect(cell.offset).toBeLessThanOrEqual(1);
        expect(cell.font).toBe(cell.title);
      }
    }
    // An absent channel stays out of the accessibility tree and the tab order.
    const finished = page.getByRole("group", { name: "Agent finished", exact: true });
    await expect(finished.getByRole("checkbox")).toHaveCount(3);
    await expect(finished.getByRole("checkbox", { name: "Desktop" })).toBeEnabled();
    await expect(finished.getByRole("checkbox", { name: "Account push" })).toBeEnabled();
    await expect(
      page.getByText("This computer reports agent events", { exact: false }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Skip optional account push", { exact: false }).first(),
    ).toBeVisible();
    for (const name of ["Sign-in from a new device", "Phone connected to a computer"]) {
      const required = page.getByRole("group", { name, exact: true });
      await expect(required.getByRole("checkbox")).toHaveCount(0);
      await expect(required).toContainText("Required");
    }
    const deletion = page.getByRole("group", { name: "Account deletion scheduled", exact: true });
    await expect(deletion).toContainText("Email (Required)");
    await expect(deletion.getByRole("checkbox")).toHaveCount(3);
    const daily = page.locator('[data-setting-id="daily-summary"]');
    const time = page.getByLabel("Daily summary time", { exact: true });
    await expect(time).toHaveCount(1);
    await expect(time).toBeEnabled();
    const email = daily.getByRole("checkbox", { name: "Email", exact: true });
    await email.click();
    await expect(email).toBeChecked();
    await expect(time).toHaveCount(1);
    await expect(time).toBeEnabled();
    await finished.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("channels.png"), animations: "disabled" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}
for (const { theme, width } of themeByWidth([390, 1280])) {
  test(`notification collection flows with the page and stays searchable: ${theme} ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => {
      localStorage.setItem(
        "bycoda.notificationProjects.v2",
        JSON.stringify(
          Array.from({ length: 40 }, (_, index) => ({
            id: `repository:github.com/team/project-${index}`,
            name: `team/project-${String(index).padStart(2, "0")}`,
            detail: "github.com",
            kind: "repository",
            paths: [],
          })),
        ),
      );
    });
    await page.goto(
      `/tests/browser/settings/settings.html?section=notifications&theme=${theme}&lang=en`,
    );
    mkdirSync("temp/verification/2026-10-18-notifications", { recursive: true });
    const sounds = page.locator('[data-setting-id="sounds"]');
    const label = (await sounds.locator(".settings-row-label").boundingBox())!;
    const control = (await sounds.locator(".settings-row-control").boundingBox())!;
    expect(control.x).toBeGreaterThanOrEqual(label.x + label.width);
    expect(control.y).toBeLessThan(label.y + label.height);
    await page.screenshot({
      path: `temp/verification/2026-10-18-notifications/${theme}-${width}-alerts.png`,
    });
    const list = page.locator(".project-notification-list");
    await expect(list.locator("fieldset")).toHaveCount(41);
    await list.scrollIntoViewIfNeeded();
    await expect(list.locator("fieldset").nth(0)).toHaveCSS("border-top-width", "0px");
    await expect(list.locator("fieldset").nth(1)).toHaveCSS("border-top-width", "1px");
    await expect(list.locator("fieldset").nth(1)).toHaveCSS("border-top-left-radius", "0px");
    await page.screenshot({
      path: testInfo.outputPath("notification-rows.png"),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "Select projects", exact: true }).click();
    const selectAll = page.getByRole("checkbox", {
      name: "Select all known projects",
      exact: true,
    });
    const selectLabel = selectAll.locator("..");
    await selectLabel.hover();
    const colors = await selectLabel.evaluate((element) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--ui-tone-neutral-fg)";
      element.append(probe);
      const result = [getComputedStyle(element).color, getComputedStyle(probe).color];
      probe.remove();
      return result;
    });
    expect(colors[0]).toBe(colors[1]);
    await selectAll.check();
    await expect(selectAll).toBeChecked();
    await page.screenshot({
      path: testInfo.outputPath("notification-selection.png"),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "Done", exact: true }).click();
    // Long project sets scroll inside the bounded card instead of stretching the page.
    const geometry = await list.evaluate((element) => ({
      height: element.clientHeight,
      content: element.scrollHeight,
      overflow: getComputedStyle(element).overflowY,
    }));
    expect(geometry.overflow).toBe("auto");
    expect(geometry.content).toBeGreaterThan(geometry.height);
    const search = page.getByRole("textbox", { name: "Search projects", exact: true });
    await search.fill("project-39");
    await expect(list.locator("fieldset")).toHaveCount(1);
    const trigger = list.getByRole("button", {
      name: "Notification categories for team/project-39 (github.com)",
    });
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await page.screenshot({
      path: `temp/verification/2026-10-18-notifications/${theme}-${width}-categories.png`,
    });
    const category = list.getByRole("switch", {
      name: "Agent finished",
      exact: true,
    });
    await category.focus();
    await page.keyboard.press("Space");
    await expect(category).not.toBeChecked();
    await search.fill("no-such-project");
    await expect(list).toContainText("No projects found");
    await search.fill("project-39");
    await expect(category).not.toBeChecked();
    await search.clear();
    await expect(list.locator("fieldset")).toHaveCount(41);
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    mkdirSync("temp/verification/2026-10-18-notifications", { recursive: true });
    await page.screenshot({
      path: `temp/verification/2026-10-18-notifications/${theme}-${width}.png`,
    });
  });
}

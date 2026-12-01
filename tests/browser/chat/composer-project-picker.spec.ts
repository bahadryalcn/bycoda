import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 800, 390]) {
    test(`a Host-backed draft changes project and opens a terminal ${theme} ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(() => localStorage.setItem("bycoda.language", "en"));
      await page.goto(
        `/tests/browser/chat/composer-extras.html?chat-layout&remote&project-picker&theme=${theme}`,
      );
      const input = page.getByRole("textbox", { name: "Message", exact: true });
      const trigger = page.getByRole("button", { name: /^Project / });
      const menu = page.getByRole("menu", { name: "Project picker", exact: true });
      const picked = page.getByTestId("picked-project");

      await trigger.focus();
      await page.keyboard.press("ArrowDown");
      await expect(menu).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`project-picker-${theme}-${width}.png`) });
      await menu.getByRole("menuitem", { name: "shop" }).click();
      await expect(picked).toHaveText("/work/shop");
      await expect(input).toBeFocused();

      await trigger.click();
      await menu.getByRole("menuitem", { name: "No project" }).click();
      await expect(picked).toHaveText("~");

      await trigger.click();
      await menu.getByRole("menuitem", { name: "New terminal" }).click();
      await expect(page.getByTestId("terminal-opened")).toHaveText("true");
      await expect(input).toHaveValue("Keep this chat draft");
    });
  }
}

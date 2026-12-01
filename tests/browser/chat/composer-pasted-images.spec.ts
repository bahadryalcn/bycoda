import { expect, test, type Page } from "@playwright/test";

const captureRoot = "temp/verification/release-0741-item-19";
const fixture = "/tests/browser/chat/composer-extras.html?chat-layout";

async function openComposer(page: Page, theme: string, width: number) {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("bycoda.language", "en");
    let saved = 0;
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWebview: { label: "fixture" },
          currentWindow: { label: "fixture" },
        },
        convertFileSrc: (path: string) => path,
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (command: string) => {
          if (command === "plugin:event|listen") return 1;
          if (command === "plugin:event|unlisten" || command === "session_set_draft") return null;
          // Images are saved before they join the draft; an isolated path stands in.
          if (command === "write_attachment") return `C:/isolated-fixture/${++saved}.png`;
          throw new Error(`No native host in composer fixture: ${command}`);
        },
      },
    });
  });
  await page.goto(`${fixture}&theme=${theme}`);
  await page.evaluate(
    (light) => document.documentElement.classList.toggle("theme-light", light),
    theme === "light",
  );
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  // A reference opens the inline editor, whose input events arrive in a microtask.
  await field.fill("See https://example.com/shop");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await field.focus();
  await page.keyboard.press("ControlOrMeta+A");
  return field;
}

/** Pastes the way a browser does: text, HTML and the images that have bytes. */
async function pasteShopNotes(page: Page, images: string[]) {
  await page.evaluate(async (names) => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 80;
    const context = canvas.getContext("2d")!;
    const data = new DataTransfer();
    for (const [index, name] of names.entries()) {
      context.fillStyle = index ? "seagreen" : "royalblue";
      context.fillRect(0, 0, 120, 80);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
      data.items.add(new File([blob], name, { type: "image/png" }));
    }
    data.setData(
      "text/plain",
      [
        "1. The shop cart is too narrow:",
        "![cart.png](t3-context://v1/image/a)",
        "2. The total is cut off:",
        "![total.png](t3-context://v1/image/b)",
        "Please fix both.",
      ].join("\n"),
    );
    document
      .querySelector("textarea")!
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
  }, images);
}

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 800]) {
    test(`pasted text keeps its images in place ${theme} ${width}`, async ({ page }) => {
      await openComposer(page, theme, width);
      await pasteShopNotes(page, ["cart.png", "total.png"]);
      const draft = page.locator("textarea").first();
      await expect
        .poll(() => draft.evaluate((element: HTMLTextAreaElement) => element.value))
        .toMatch(
          /narrow:\n\[Image.1[^\]]*\]\n2\. The total is cut off:\n\[Image.2[^\]]*\]\nPlease/,
        );
      await expect(page.getByText("These images were not attached")).toHaveCount(0);
      await page.screenshot({ path: `${captureRoot}/images-in-place-${theme}-${width}.png` });
    });

    test(`pasted text marks and lists its missing images ${theme} ${width}`, async ({ page }) => {
      await openComposer(page, theme, width);
      const draft = page.locator("textarea").first();
      const value = () => draft.evaluate((element: HTMLTextAreaElement) => element.value);
      const before = await value();
      await pasteShopNotes(page, []);
      await expect.poll(value).toContain("narrow:\n[Image not attached: cart.png]\n2.");
      expect(await value()).toContain("cut off:\n[Image not attached: total.png]\nPlease");
      // The inline editor's late input event must not clear the notice.
      await expect(
        page.getByText(
          "These images were not attached: cart.png, total.png. Their places are marked in the text.",
        ),
      ).toBeVisible();
      await page.screenshot({ path: `${captureRoot}/images-missing-${theme}-${width}.png` });
      await page.keyboard.press("ControlOrMeta+Z");
      await expect.poll(value).toBe(before);
    });
  }
}

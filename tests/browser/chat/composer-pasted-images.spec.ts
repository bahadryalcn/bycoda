import { expect, test, type Page } from "@playwright/test";
import { themeByWidth } from "../support/uiLayoutAssertions";

const captureRoot = "temp/verification/release-0741-item-19";
const referenceCaptureRoot = "temp/verification/composer-reference-roundtrip";
const fixture = "/tests/browser/chat/composer-extras.html?chat-layout";

async function openComposer(page: Page, theme: string, width: number, seedReference = true) {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem("bycoda.language", "en");
    let saved = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWebview: { label: "fixture" },
          currentWindow: { label: "fixture" },
        },
        convertFileSrc: (path: string) => path,
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (command: string, args?: { method?: string }) => {
          if (command === "local_host_connect") {
            return {
              id: "composer-fixture-host",
              environmentId: "composer-fixture-env",
              endpoint: "http://127.0.0.1:1",
              localHost: true,
              name: "Composer fixture",
            };
          }
          if (command === "remote_request" && args?.method?.startsWith("composerDrafts."))
            return null;
          if (command === "plugin:event|listen") return 1;
          if (command === "plugin:event|unlisten" || command === "session_set_draft") return null;
          // Images are saved before they join the draft; an isolated path stands in.
          if (command === "write_attachment") {
            await (window as { savingFile?: Promise<void> }).savingFile;
            return `C:/isolated-fixture/${++saved}.png`;
          }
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
  if (!seedReference) {
    await field.fill("");
    await field.focus();
    return field;
  }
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
        "![cart.png](app://clipboard/image/a)",
        "2. The total is cut off:",
        "![total.png](app://clipboard/image/b)",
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

for (const [label, seedReference] of [
  ["blank", false],
  ["populated", true],
] as const) {
  test(`a pasted image and its chip undo and redo in a ${label} draft`, async ({ page }) => {
    await openComposer(page, "dark", 800, seedReference);
    const draft = page.locator("textarea").first();
    const before = await draft.inputValue();
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
      const data = new DataTransfer();
      data.items.add(new File([blob], "pasted.png", { type: "image/png" }));
      document.activeElement!.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(draft).toHaveValue(/pasted\.png[^\]]*\] $/);
    await expect(
      page.getByRole("button", { name: "Details: Could not read attachments." }),
    ).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
    const after = await draft.inputValue();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(draft).toHaveValue(before);
    await page.keyboard.press("ControlOrMeta+y");
    await expect(draft).toHaveValue(after);
  });
}

{
  for (const { theme, width } of themeByWidth([1280, 800])) {
    test(`pasting standalone links twice keeps both chips and their spaces ${theme} ${width}`, async ({
      page,
    }, testInfo) => {
      await openComposer(page, theme, width);
      await page.evaluate(() => {
        for (const text of ["https://example.com/one", "[Guide](https://example.com/two)"]) {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          document
            .querySelector("[data-composer-inline-input]")!
            .dispatchEvent(
              new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
            );
        }
      });
      await expect(page.locator("textarea").first()).toHaveValue(
        "https://example.com/one [Guide](https://example.com/two) ",
      );
      if (testInfo.project.name === "chromium") {
        await page.screenshot({
          path: `${referenceCaptureRoot}/consecutive-links-${theme}-${width}.png`,
        });
      }
    });
  }
}

test("plain text copied through another editor restores the image after reload", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Clipboard permissions are required");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openComposer(page, "light", 800);
  await pasteShopNotes(page, ["cart.png", "total.png"]);
  const draft = page.locator("textarea").first();
  await expect(draft).toHaveValue(/Image.1[^\]]+cart\.png[\s\S]+Image.2[^\]]+total\.png/);
  await page.getByRole("textbox", { name: "Message", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  const plain = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(plain).toContain("; ref=bycoda-");
  const saved = await plain();
  expect(saved).toMatch(/\[Image: cart\.png; ref=bycoda-[\w-]+\]/);
  expect(saved).toContain("2. The total is cut off:");
  const beforeCut = await draft.inputValue();
  await page.keyboard.press("ControlOrMeta+x");
  await expect(draft).toHaveValue("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(draft).toHaveValue(beforeCut);
  await page.keyboard.press("ControlOrMeta+y");
  await expect(draft).toHaveValue("");
  await page.reload();
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  await field.fill("");
  await field.focus();
  // Like a plain text editor: the rich clipboard fragment is discarded.
  await page.evaluate((text) => navigator.clipboard.writeText(text), saved);
  await page.keyboard.press("ControlOrMeta+V");
  await expect(draft).toHaveValue(
    /narrow:\n\[Image.1[^\]]+cart\.png[^\]]*\]\n2\.[\s\S]+total\.png/,
  );
  await expect(draft).not.toHaveValue(/ref=bycoda-/);
  await page.screenshot({ path: `${referenceCaptureRoot}/restored-images-light-800.png` });
});

test("an unavailable plain attachment reference survives paste", async ({ page }) => {
  await openComposer(page, "dark", 800, false);
  const reference = "[File: missing.md; ref=bycoda-00000000-0000-4000-8000-000000000000]";
  await page.evaluate((value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    document.activeElement!.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  }, reference);
  await expect(page.locator("textarea").first()).toHaveValue(reference + " ");
  await expect(page.getByText("Could not read attachments.", { exact: true })).toBeVisible();
});

{
  for (const { theme, width } of themeByWidth([1280, 800])) {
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

/** Pastes into whatever has the focus, the way a browser does. */
async function pasteInto(page: Page, content: { text?: string; file?: [string, string] }) {
  await page.evaluate(({ text, file }) => {
    const data = new DataTransfer();
    if (text) data.setData("text/plain", text);
    if (file) data.items.add(new File([new Uint8Array(2000).fill(37)], file[0], { type: file[1] }));
    document.activeElement!.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, content);
}

/** Holds the next file saves until the returned function runs. */
async function holdSaves(page: Page) {
  await page.evaluate(() => {
    const held = Promise.withResolvers<void>();
    Object.assign(window, { savingFile: held.promise, finishSaving: held.resolve });
  });
  return () => page.evaluate(() => (window as unknown as { finishSaving(): void }).finishSaving());
}

const PDF: [string, string] = ["report.pdf", "application/pdf"];
const LINK = "https://example.com/one";

test.describe("typing after a paste", () => {
  test("goes to the text after a file chip's preview or menu closes", async ({ page }) => {
    await openComposer(page, "dark", 1280, false);
    const draft = page.locator("textarea").first();
    await pasteInto(page, { file: PDF });
    const chip = page.locator("[data-inline-reference=attachment]");
    await chip.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.type("one");
    await expect(draft).toHaveValue(/\] one$/);

    await chip.click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.type("two");
    await expect(draft).toHaveValue(/\] onetwo$/);

    await page.getByRole("button", { name: "Open report.pdf full screen" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.type("three");
    await expect(draft).toHaveValue(/\] onetwothree$/);
  });

  test("goes to the text after a link chip is clicked", async ({ page }) => {
    await openComposer(page, "dark", 1280, false);
    await pasteInto(page, { text: LINK });
    await page.locator("[data-inline-reference=url]").click();
    await page.keyboard.type("go");
    await expect(page.locator("textarea").first()).toHaveValue(`${LINK} go`);
  });

  test("goes to the text from a chip that the keyboard opened", async ({ page }) => {
    await openComposer(page, "dark", 1280, false);
    await pasteInto(page, { file: PDF });
    const chip = page.locator("[data-inline-reference=attachment]");
    await chip.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(chip).toBeFocused();
    await page.keyboard.type("go");
    await expect(page.locator("textarea").first()).toHaveValue(/\] go$/);
  });

  test("adds one space after a reference", async ({ page }) => {
    await openComposer(page, "dark", 1280, false);
    const draft = page.locator("textarea").first();
    await pasteInto(page, { text: LINK });
    await page.keyboard.type(" and ");
    await expect(draft).toHaveValue(`${LINK} and `);
    await pasteInto(page, { file: PDF });
    await expect(draft).toHaveValue(/\] $/);
    await page.keyboard.type(" then  two");
    await expect(draft).toHaveValue(/[^ ]\] then {2}two$/);
  });

  test("stays in view in a tall draft", async ({ page }) => {
    const field = await openComposer(page, "dark", 1280, false);
    await field.fill(Array.from({ length: 14 }, (_, index) => `line ${index}`).join("\n") + "\n");
    await pasteInto(page, { file: PDF });
    const scroller = page.locator(".cm-scroller");
    await expect(page.locator("[data-inline-reference=attachment]")).toBeInViewport();
    await expect
      .poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThan(16);
  });
});

test.describe("a pasted file that is still saved", () => {
  test("says so, and lands where it was pasted", async ({ page }) => {
    await openComposer(page, "dark", 1280, false);
    const draft = page.locator("textarea").first();
    await page.keyboard.type("see ");
    const finish = await holdSaves(page);
    await pasteInto(page, { file: PDF });
    await expect(page.getByText("Adding attachment…")).toBeVisible();
    await page.keyboard.type("hello");
    await page.keyboard.press("ArrowLeft");
    await finish();
    await expect(draft).toHaveValue(/^see \[[^\]]+\] hello$/);
    await expect(page.getByText("Adding attachment…")).toHaveCount(0);
    await page.keyboard.type("X");
    await expect(draft).toHaveValue(/ hellXo$/);
  });

  test("leaves the focus in a field the owner moved to", async ({ page }) => {
    await openComposer(page, "dark", 1280, false);
    await page.evaluate(() => {
      const other = document.createElement("input");
      other.id = "other-field";
      document.body.append(other);
    });
    const finish = await holdSaves(page);
    await pasteInto(page, { file: PDF });
    await page.locator("#other-field").focus();
    await finish();
    await expect(page.locator("textarea").first()).toHaveValue(/report\.pdf/);
    await page.keyboard.type("name");
    await expect(page.locator("#other-field")).toHaveValue("name");
  });
});

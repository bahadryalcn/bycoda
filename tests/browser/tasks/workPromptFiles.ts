import { expect, type Locator } from "@playwright/test";

/** Send a real File through Chromium's DOM clipboard or drag/drop handlers. */
export async function attachWorkImage(prompt: Locator, method: "drop" | "paste" = "paste") {
  await expect(prompt.getByRole("button", { name: "Attach files", exact: true })).toBeEnabled();
  await prompt.locator("textarea").evaluate((field, action) => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 40;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#055045";
    context.fillRect(0, 0, 40, 40);
    context.fillStyle = "#4afad0";
    context.fillRect(10, 10, 20, 20);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]!), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "reference.png", { type: "image/png" }));
    const options = { bubbles: true, cancelable: true };
    field.dispatchEvent(
      action === "paste"
        ? new ClipboardEvent("paste", { ...options, clipboardData: data })
        : new DragEvent("drop", { ...options, dataTransfer: data }),
    );
  }, method);
  const open = prompt.getByRole("button", { name: "Open reference.png full screen" });
  await expect(open.locator("img")).toBeVisible();
  return open;
}

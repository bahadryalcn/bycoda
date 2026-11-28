import { describe, expect, it } from "vitest";
import { framePng, screenshotName } from "./screenshot";

describe("device screenshot", () => {
  it("names the file after the device and capture time", () => {
    expect(screenshotName("Pixel 8 / API 35", "2026-11-28T10:20:30.000Z")).toBe(
      "Pixel-8-API-35-2026-11-28-10-20-30.png",
    );
    expect(screenshotName("///", "2026-11-28T10:20:30.000Z")).toBe(
      "device-2026-11-28-10-20-30.png",
    );
  });

  it("keeps a PNG frame unchanged", async () => {
    await expect(
      framePng({ mime: "image/png", base64: "iVBORw0KGgo=", capturedAt: "2026-11-28T10:20:30Z" }),
    ).resolves.toBe("iVBORw0KGgo=");
  });
});

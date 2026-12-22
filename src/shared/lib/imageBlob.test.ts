import { expect, it } from "vitest";
import { base64ImageBlob } from "./imageBlob";

it("decodes the image bytes and keeps the type", async () => {
  const blob = base64ImageBlob("image/png", "AQID");
  expect(blob.type).toBe("image/png");
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
});

it("gives an empty image for malformed base64 instead of throwing", () => {
  expect(base64ImageBlob("image/jpeg", "not base64!").size).toBe(0);
});

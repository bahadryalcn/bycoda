// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { trackObjectUrls } from "./imageBlob.test-support";
import { loadBase64Image } from "./loadBase64Image";

let held: Set<string>;
let heldWhileLoading: string[];
let outcome: "onload" | "onerror";

beforeEach(() => {
  held = trackObjectUrls();
  heldWhileLoading = [];
  vi.stubGlobal(
    "Image",
    class {
      onload?: () => void;
      onerror?: () => void;
      set src(_url: string) {
        heldWhileLoading = [...held];
        queueMicrotask(() => this[outcome]?.());
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["onload", "onerror"] as const)("releases the exported image after %s", async (event) => {
  outcome = event;
  const loading = loadBase64Image({ mime: "image/jpeg", base64: "QUFB" }, "Could not read it.");
  if (event === "onload") await loading;
  else await expect(loading).rejects.toThrow("Could not read it.");
  expect(heldWhileLoading).toHaveLength(1);
  expect(held.size).toBe(0);
});

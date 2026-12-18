// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { validateChatBackgroundMedia } from "./backgroundMedia";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not load HTML in the privileged app renderer", async () => {
  const create = vi.spyOn(document, "createElement");
  await validateChatBackgroundMedia("/scene.html");
  expect(create).not.toHaveBeenCalled();
});

it("accepts decoded video silently and releases its decoder off the loadeddata event turn", async () => {
  const video = document.createElement("video");
  const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
  const load = vi.spyOn(video, "load").mockImplementation(() => {});
  vi.spyOn(document, "createElement").mockReturnValue(video);
  const pending = validateChatBackgroundMedia("/video.webm");
  let resolved = false;
  void pending.then(() => {
    resolved = true;
  });
  expect(video.muted).toBe(true);
  expect(video.playsInline).toBe(true);
  expect(video.autoplay).toBe(false);
  video.dispatchEvent(new Event("loadeddata"));
  // Immediate detachment happens in the event listener, while decoder teardown and promise
  // settlement yield out of the event turn to prevent long-animation-frame main-thread stalls.
  expect(pause).toHaveBeenCalledOnce();
  expect(video.hasAttribute("src")).toBe(false);
  expect(load).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(resolved).toBe(false);
  await pending;
  expect(load).toHaveBeenCalledOnce();
});

it("requires an image load event, decodes asynchronously, and rejects decode errors", async () => {
  const image = document.createElement("img");
  vi.spyOn(image, "src", "set").mockImplementation(() => {});
  vi.stubGlobal("Image", function () {
    return image;
  });
  const ready = validateChatBackgroundMedia("/image.png");
  let resolved = false;
  void ready.then(() => {
    resolved = true;
  });
  expect(image.decoding).toBe("async");
  image.dispatchEvent(new Event("load"));
  expect(image.hasAttribute("src")).toBe(false);
  // Settlement yields out of the DOM load listener so caller state commits run in a fresh task.
  await Promise.resolve();
  expect(resolved).toBe(false);
  await ready;
  const failed = expect(validateChatBackgroundMedia("/broken.png")).rejects.toThrow(
    "Background could not be loaded",
  );
  image.dispatchEvent(new Event("error"));
  await failed;
});

it("rejects unsupported codecs or a stalled load before selection can change", async () => {
  vi.useFakeTimers();
  const video = document.createElement("video");
  vi.spyOn(video, "pause").mockImplementation(() => {});
  vi.spyOn(video, "load").mockImplementation(() => {});
  vi.spyOn(document, "createElement").mockReturnValue(video);
  const failed = expect(validateChatBackgroundMedia("/broken.mp4")).rejects.toThrow(
    "Background could not be loaded",
  );
  video.dispatchEvent(new Event("error"));
  await failed;
  const stalled = expect(validateChatBackgroundMedia("/stalled.mp4")).rejects.toThrow(
    "Background could not be loaded",
  );
  await vi.advanceTimersByTimeAsync(10_000);
  await stalled;
  expect(video.hasAttribute("src")).toBe(false);
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shownImage, trackObjectUrls } from "../../../../shared/lib/imageBlob.test-support";
import { LIVE_VIEW_POLL_MS } from "../../hooks/useLiveBrowserView";
import type { SocialClient } from "../../model/socialClient";
import { LiveBrowserPanel } from "./LiveBrowserPanel";

vi.mock("../../../../shared/lib/imageBlob", async () => {
  const { readableImageBlob } = await import("../../../../shared/lib/imageBlob.test-support");
  return readableImageBlob;
});

let element: HTMLDivElement, root: Root;
let heldUrls: Set<string>;

beforeEach(() => {
  heldUrls = trackObjectUrls();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function clientWith(frame: unknown) {
  const browserViewFrame = vi.fn(async () => frame);
  const browserViewInput = vi.fn(async () => undefined);
  const client = {
    browserViewFrame,
    browserViewInput,
  } as unknown as SocialClient;
  return { client, browserViewFrame, browserViewInput };
}

async function render(client: SocialClient, onClose = vi.fn()) {
  await act(async () => {
    root.render(createElement(LiveBrowserPanel, { client, accountId: "acc", onClose }));
  });
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
  return onClose;
}

it("holds one image while frames replace each other and none after it closes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let reads = 0;
  const { client, browserViewFrame } = clientWith(null);
  browserViewFrame.mockImplementation(async () => ({
    seq: ++reads,
    jpegBase64: `frame-${reads}`,
    width: 800,
    height: 600,
  }));
  await render(client);
  for (let turn = 0; turn < 4; turn++)
    await act(async () => vi.advanceTimersByTimeAsync(LIVE_VIEW_POLL_MS));
  expect(reads).toBeGreaterThan(3);
  const image = element.querySelector("img");
  expect(shownImage(image)).toBe(`frame-${reads}`);
  expect([...heldUrls]).toEqual([image?.getAttribute("src")]);
  await act(async () => root.render(null));
  expect(heldUrls.size).toBe(0);
});

it("shows the frame as an image and maps a click to frame pixels", async () => {
  const { client, browserViewInput } = clientWith({
    jpegBase64: "QUFB",
    width: 800,
    height: 600,
  });
  await render(client);
  const image = element.querySelector("img");
  expect(shownImage(image)).toBe("QUFB");
  image!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 }) as DOMRect;
  await act(async () => {
    image!.dispatchEvent(
      new MouseEvent("click", {
        clientX: 200,
        clientY: 150,
        detail: 1,
        bubbles: true,
      }),
    );
  });
  expect(browserViewInput).toHaveBeenCalledWith("acc", {
    type: "click",
    x: 400,
    y: 300,
  });
});

it("clicks the center of the page for a keyboard activation of the image, which has no pointer position", async () => {
  const { client, browserViewInput } = clientWith({
    jpegBase64: "QUFB",
    width: 800,
    height: 600,
  });
  await render(client);
  const image = element.querySelector("img")!;
  image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 }) as DOMRect;
  await act(async () => {
    image.dispatchEvent(
      new MouseEvent("click", {
        clientX: 0,
        clientY: 0,
        detail: 0,
        bubbles: true,
      }),
    );
  });
  expect(browserViewInput).toHaveBeenCalledWith("acc", {
    type: "click",
    x: 400,
    y: 300,
  });
});

it("shows the waiting message while the Host has no frame yet and sends no input", async () => {
  const { client, browserViewInput } = clientWith(null);
  await render(client);
  expect(element.textContent).toContain("Waiting for the browser window to start.");
  expect(element.querySelector("img")).toBeNull();
  expect(browserViewInput).not.toHaveBeenCalled();
});

it("closing the panel only calls onClose and sends no input to the browser", async () => {
  const { client, browserViewInput } = clientWith({
    jpegBase64: "QUFB",
    width: 10,
    height: 10,
  });
  const onClose = await render(client);
  const close = [...element.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Close view"),
  );
  await act(async () => {
    close?.click();
  });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(browserViewInput).not.toHaveBeenCalled();
});

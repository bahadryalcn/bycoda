// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VOICE_WINDOW_MAX_IMAGE } from "../../../shared/model/host-contracts/voice-window";
import { windowImageSlot } from "./voiceWindowImage";

const load = vi.hoisted(() => vi.fn());
vi.mock("../../../shared/lib/loadBase64Image", () => ({ loadBase64Image: load }));

/** Bytes of the picture the canvas gives, by width: a smaller picture has fewer. */
let encoded: (width: number) => number;
const drawn: number[] = [];
beforeEach(() => {
  load.mockReset().mockResolvedValue({ naturalWidth: 4000, naturalHeight: 2000 });
  drawn.length = 0;
  encoded = () => 400;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
    type?: string,
  ) {
    drawn.push(this.width);
    return `data:${type};base64,${"B".repeat(encoded(this.width))}`;
  });
});
afterEach(() => vi.restoreAllMocks());

it("hands over a small PNG or JPEG exactly as it is", async () => {
  const slot = windowImageSlot();
  expect(await slot.attach("data:image/jpeg;base64,QUJD")).toEqual({ accepted: true });
  expect(slot.image).toEqual({ mimeType: "image/jpeg", data: "QUJD" });
  expect(load).not.toHaveBeenCalled();
});

it("shrinks a picture that would not fit into one message to the Host", async () => {
  encoded = (width) => (width > 1500 ? VOICE_WINDOW_MAX_IMAGE + 4 : 800);
  const slot = windowImageSlot();
  const large = `data:image/png;base64,${"A".repeat(VOICE_WINDOW_MAX_IMAGE + 4)}`;
  expect(await slot.attach(large)).toEqual({ accepted: true });
  expect(slot.image).toEqual({ mimeType: "image/jpeg", data: "B".repeat(800) });
  expect(drawn.at(-1)).toBeLessThanOrEqual(1500);
});

it("turns a format the assistant cannot read into one it can", async () => {
  const slot = windowImageSlot();
  expect(await slot.attach("data:image/webp;base64,QUJD")).toEqual({ accepted: true });
  expect(slot.image?.mimeType).toBe("image/jpeg");
});

it("never claims a picture that could not be read or made small enough", async () => {
  const slot = windowImageSlot();
  load.mockRejectedValueOnce(new Error("broken"));
  expect(await slot.attach("data:image/webp;base64,QUJD")).toMatchObject({ accepted: false });
  encoded = () => VOICE_WINDOW_MAX_IMAGE + 4;
  expect(await slot.attach("data:image/gif;base64,QUJD")).toMatchObject({ accepted: false });
  expect(await slot.attach("https://example.org/a.png")).toMatchObject({ accepted: false });
  expect(slot.image).toBeUndefined();
});

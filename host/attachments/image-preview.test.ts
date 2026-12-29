import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageSize } from "image-size";
// @ts-expect-error -- pngjs ships no types; only this test and the untyped worker use it.
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { afterEach, expect, it } from "vitest";
import { imageFileVersion } from "./attachments";
import { ImagePreviews } from "./image-preview";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "image-preview-"));
  folders.push(folder);
  const previews = new ImagePreviews(join(folder, "previews"));
  const source = (name: string, bytes: Uint8Array) => {
    const resolvedPath = join(folder, name);
    writeFileSync(resolvedPath, bytes);
    const info = statSync(resolvedPath, { bigint: true });
    return { resolvedPath, size: Number(info.size), version: imageFileVersion(info) };
  };
  return { folder, previews, source };
}

/** Left half red, right half blue, with noise so the file is as large as a real photo. */
function pixels(width: number, height: number, alpha = 255) {
  const data = Buffer.alloc(width * height * 4);
  const noise = randomBytes(width * height);
  for (let index = 0; index < width * height; index++) {
    const left = index % width < width / 2;
    data[index * 4] = left ? 200 + (noise[index]! & 31) : 0;
    data[index * 4 + 1] = noise[index]! & 31;
    data[index * 4 + 2] = left ? 0 : 200 + (noise[index]! & 31);
    data[index * 4 + 3] = alpha;
  }
  return { width, height, data };
}
const png = (width: number, height: number, alpha?: number): Buffer =>
  PNG.sync.write(Object.assign(new PNG({ width, height }), pixels(width, height, alpha)));

it("serves a large opaque PNG as a much smaller JPEG and keeps it for the next read", async () => {
  const f = fixture();
  const source = f.source("shot.png", png(2400, 1200));
  const preview = (await f.previews.get(source))!;
  expect(preview.mimeType).toBe("image/jpeg");
  expect(preview.size).toBeLessThan(source.size / 4);
  expect(imageSize(readFileSync(preview.path))).toMatchObject({ width: 1200, height: 600 });
  expect(preview.version).toBe(imageFileVersion(statSync(preview.path, { bigint: true })));
  const { mtimeMs } = statSync(preview.path);
  expect(await new ImagePreviews(join(f.folder, "previews")).get(source)).toEqual(preview);
  expect(statSync(preview.path).mtimeMs).toBe(mtimeMs);
  expect(readdirSync(join(f.folder, "previews"))).toHaveLength(1);
});

it("keeps transparency", async () => {
  const f = fixture();
  const preview = (await f.previews.get(f.source("window.png", png(2400, 1200, 128))))!;
  expect(preview.mimeType).toBe("image/png");
  expect(PNG.sync.read(readFileSync(preview.path)).data[3]).toBe(128);
});

it("turns a phone photo upright, because the preview carries no EXIF orientation", async () => {
  const f = fixture();
  const plain = jpeg.encode(pixels(2000, 1000), 95).data;
  // Orientation 6: the stored left edge is the top of the shown picture.
  const tiff = Buffer.from(
    "4d4d002a0000000800010112000300000001000600000000 0000".replace(" ", ""),
    "hex",
  );
  const body = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  const head = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]);
  const photo = Buffer.concat([plain.subarray(0, 2), head, body, plain.subarray(2)]);
  expect(imageSize(photo).orientation).toBe(6);
  const preview = (await f.previews.get(f.source("photo.jpg", photo)))!;
  const shown = jpeg.decode(readFileSync(preview.path));
  expect([shown.width, shown.height]).toEqual([600, 1200]);
  const at = (x: number, y: number) => shown.data.subarray((y * shown.width + x) * 4);
  expect(at(300, 100)[0]).toBeGreaterThan(150);
  expect(at(300, 1100)[2]).toBeGreaterThan(150);
});

it("leaves small, damaged and non-image files to the original read", async () => {
  const f = fixture();
  expect(await f.previews.get(f.source("small.png", png(100, 100)))).toBeUndefined();
  expect(await f.previews.get(f.source("noise.png", randomBytes(400 * 1024)))).toBeUndefined();
  const cut = png(1200, 1200).subarray(0, 400 * 1024);
  expect(await f.previews.get(f.source("cut.png", cut))).toBeUndefined();
});

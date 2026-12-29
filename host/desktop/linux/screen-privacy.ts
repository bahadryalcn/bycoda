import { posix } from "node:path";
import { maskingFailed, type visibleWindows } from "../privacy/frame";
import { protectedWindow } from "../privacy/text";
import { neverStarted } from "../system/system-control";
import type { LinuxExec } from "./exec";
import type { z } from "zod";

const OCR_TIMEOUT_MS = 30_000;
/** Sparse text with adaptive thresholding: the default page layout misreads UI screenshots,
 * and a misread label would leave the secret next to it uncovered. */
const OCR_ARGS = ["stdin", "stdout", "--psm", "11", "-c", "thresholding_method=2", "tsv"];
const XWININFO_TIMEOUT_MS = 5_000;

type Box = { text: string; x: number; y: number; width: number; height: number; word?: boolean };

/** Centre and size as fractions of the image, the form the shared privacy frame reads. */
function normalized(
  left: number,
  top: number,
  width: number,
  height: number,
  image: { width: number; height: number },
) {
  return {
    x: (left + width / 2) / image.width,
    y: (top + height / 2) / image.height,
    width: width / image.width,
    height: height / image.height,
  };
}

/** Each line box is followed by its word boxes, as `shieldFrame` expects. */
export function parseTesseractTsv(tsv: string, image: { width: number; height: number }): Box[] {
  const lines = new Map<string, { words: Box[]; box: number[] }>();
  for (const row of tsv.split(/\r?\n/)) {
    const cells = row.split("\t");
    if (cells.length < 12 || (cells[0] !== "4" && cells[0] !== "5")) continue;
    const key = cells.slice(1, 5).join("/");
    const [left, top, width, height] = cells.slice(6, 10).map(Number);
    if (![left, top, width, height].every(Number.isFinite)) throw maskingFailed();
    let line = lines.get(key);
    if (!line) lines.set(key, (line = { words: [], box: [left, top, width, height] }));
    const text = cells.slice(11).join("\t").trim();
    if (cells[0] === "5" && text)
      line.words.push({ text, ...normalized(left, top, width, height, image), word: true });
  }
  return [...lines.values()].flatMap(({ words, box: [left, top, width, height] }) =>
    words.length
      ? [
          {
            text: words.map((word) => word.text).join(" "),
            ...normalized(left, top, width, height, image),
          },
          ...words,
        ]
      : [],
  );
}

/** Names the package the owner can install, so it may be shown as it is. */
export class TextRecognitionMissing extends Error {
  constructor() {
    super(
      "Desktop privacy masking needs text recognition, so no image was returned. Install tesseract-ocr.",
    );
  }
}

export async function recognizeText(
  exec: LinuxExec,
  png: Buffer,
  image: { width: number; height: number },
  signal?: AbortSignal,
): Promise<Box[]> {
  let stdout: Buffer | string;
  try {
    ({ stdout } = await exec("tesseract", OCR_ARGS, {
      input: png,
      timeoutMs: OCR_TIMEOUT_MS,
      signal,
    }));
  } catch (error) {
    signal?.throwIfAborted();
    if (neverStarted(error)) throw new TextRecognitionMissing();
    throw maskingFailed();
  }
  return parseTesseractTsv(stdout.toString(), image);
}

/** Process ids of running password managers. */
export async function passwordManagerProcesses(ports: {
  readDir(path: string): Promise<{ name: string }[]>;
  readFile(path: string): Promise<Buffer>;
}): Promise<number[]> {
  const processes = await ports.readDir("/proc").catch(() => {
    throw maskingFailed();
  });
  const found = await Promise.all(
    processes
      .filter(({ name }) => /^\d+$/.test(name))
      .map(async ({ name }) => {
        // A process that ended between the listing and the read has no window left.
        const command = await ports.readFile(posix.join("/proc", name, "comm")).catch(() => "");
        return protectedWindow(command.toString().trim()) ? Number(name) : undefined;
      }),
  );
  return found.filter((pid) => pid !== undefined);
}

const X_WINDOW =
  /^\s*(0x[\da-f]+) (?:"(.*)"|\(has no name\)): \((?:"(.*?)" "(.*?)")?\)\s+(\d+)x(\d+)\+-?\d+\+-?\d+\s+\+(-?\d+)\+(-?\d+)\s*$/i;

/**
 * The visible password manager windows the X server knows. An app without accessibility
 * support is missing from the helper's window list, so it is looked for here.
 */
export async function xPasswordManagerWindows(
  exec: LinuxExec,
  signal?: AbortSignal,
): Promise<z.infer<typeof visibleWindows>> {
  const run = async (args: string[]) => {
    signal?.throwIfAborted();
    const { stdout } = await exec("xwininfo", args, {
      timeoutMs: XWININFO_TIMEOUT_MS,
      signal,
    });
    return stdout.toString();
  };
  const windows: z.infer<typeof visibleWindows> = [];
  for (const line of (await run(["-root", "-tree"])).split("\n")) {
    signal?.throwIfAborted();
    const match = X_WINDOW.exec(line);
    if (!match) continue;
    const [, id, title = "", instance = "", className = "", width, height, x, y] = match;
    const app = [className, instance].find((name) => protectedWindow(name));
    // Tray icons and the toolkit's helper windows are a few pixels wide.
    if ((!app && !protectedWindow("", title)) || Number(width) < 32 || Number(height) < 32)
      continue;
    if (!/Map State: IsViewable/.test(await run(["-id", id]))) continue;
    windows.push({
      id,
      app: app ?? className,
      title,
      bounds: { x: Number(x), y: Number(y), width: Number(width), height: Number(height) },
    });
  }
  return windows;
}

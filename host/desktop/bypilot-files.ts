import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { chmod, link, lstat, mkdir, open, realpath, unlink, utimes } from "node:fs/promises";
import { DesktopNotDelivered } from "./desktop-not-delivered";
import { VoiceToolInputError } from "../voice/voice-tool-error";
import { basename, dirname, extname, join, posix, win32 } from "node:path";
import { zipSync, type Zippable } from "fflate";
import type { DesktopControlRequest } from "../../src/shared/model/host-contracts/desktop-control";
import { decodeWholeText, extractPdfDocument, MAX_PDF_PAGES } from "../mcp/hub/tool-analysis";
import { pageText } from "../../src/shared/lib/text/page";
import type { ByPilotActionResult } from "./bypilot-windows";

type Command = Extract<DesktopControlRequest, { op: "files.manage" }>;
type Clipboard = Extract<DesktopControlRequest, { op: "clipboard" }>;
type Row = NonNullable<Command["rows"]>[number];
type Check = () => Promise<void>;
const textFormats = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".log", ".srt"]);
const documentFormats = new Set([
  ...textFormats,
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".rtf",
  ".odt",
  ".ods",
  ".zip",
  ".jpg",
  ".jpeg",
  ".gif",
  ".png",
  ".webp",
  ".heic",
  ".mp4",
  ".mov",
  ".mkv",
  ".mp3",
  ".wav",
  ".m4a",
  ".flac",
]);
const maxBytes = 32 * 1024 * 1024;
const defaultPageChars = 12_000;
const extension = (path: string) => extname(path).toLowerCase();

/** Path rules of the computer that holds the file, which a test may simulate. */
const pathRules = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

function normalizeParentForCompare(path: string, platform = process.platform): string {
  const normalized = pathRules(platform).normalize(path);
  if (platform === "win32" && /^[a-z]:\\/.test(normalized)) {
    return normalized[0].toUpperCase() + normalized.slice(1);
  }
  return normalized;
}

function checkPath(raw: string, platform: NodeJS.Platform) {
  const { isAbsolute, normalize, parse } = pathRules(platform);
  // Accept both native Windows paths and paths returned with forward slashes.
  // Keep dot segments and repeated separators visible to validation.
  const path = platform === "win32" ? raw.replaceAll("/", "\\") : raw;
  if (
    !isAbsolute(path) ||
    normalize(path) !== path ||
    path.startsWith("\\\\") ||
    (platform === "win32" && !/^[a-z]:\\/i.test(path)) ||
    /[\p{Cc}\p{Cf}]/u.test(path) ||
    path
      .slice(parse(path).root.length)
      .split(/[\\/]/)
      .some(
        (part) =>
          !part ||
          part.startsWith(".") ||
          /[.: ]$|:/.test(part) ||
          /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) ||
          /^(?:startup|launchagents|launchdaemons)$/i.test(part),
      )
  ) {
    throw new VoiceToolInputError(
      "Use an absolute local document path without hidden, reserved or startup components.",
    );
  }
}

/** The same shape is validated before presenting an approval and before dispatch. */
export function fileDetails(input: Command, platform = process.platform) {
  const { dirname } = pathRules(platform);
  const { action, path, destination, paths, text, rows, sumColumn, offset, maxChars } = input;
  const transfer = ["copy", "move", "rename"].includes(action);
  if (
    transfer !== (destination !== undefined) ||
    (action === "archive") !== !!paths ||
    (action === "spreadsheet") !== !!rows ||
    (action === "create") !== (text !== undefined) ||
    (sumColumn !== undefined && !rows) ||
    (action !== "read" && (offset !== undefined || maxChars !== undefined))
  )
    throw new VoiceToolInputError(
      "File arguments do not match this action. Use destination for transfers, paths for archive, rows for spreadsheet, text for create and offset or maxChars for read.",
    );
  for (const name of [path, ...(paths ?? []), ...(destination ? [destination] : [])])
    checkPath(name, platform);
  if (action !== "mkdir" && !documentFormats.has(extension(path)))
    throw new VoiceToolInputError("Unsupported document type.");
  if (
    destination &&
    (destination === path ||
      extension(destination) !== extension(path) ||
      (action === "rename" &&
        normalizeParentForCompare(dirname(destination), platform) !==
          normalizeParentForCompare(dirname(path), platform)))
  )
    throw new VoiceToolInputError(
      "Use a different destination with the same extension. Rename stays in one folder.",
    );
  if (action === "create" && (!textFormats.has(extension(path)) || text?.includes("\0")))
    throw new VoiceToolInputError("Create requires a plain text document.");
  if (
    paths &&
    (extension(path) !== ".zip" || paths.some((name) => !documentFormats.has(extension(name))))
  )
    throw new VoiceToolInputError("Archive requires local documents and a .zip output.");
  if (rows && extension(path) !== ".xlsx")
    throw new VoiceToolInputError("Spreadsheet requires a .xlsx output.");
  const details = JSON.stringify({
    path,
    destination,
    paths,
    text,
    rows,
    sumColumn,
    offset,
    maxChars,
  });
  if (details.length > 110000) throw new VoiceToolInputError("File command is too large.");
  return details;
}

async function plainParent(path: string) {
  const parent = normalizeParentForCompare(dirname(path));
  if (normalizeParentForCompare(await realpath(parent)) !== parent)
    throw new Error("Use the actual folder without redirected components.");
}

/** Checked before the approval is shown and again before dispatch. */
export function checkClipboardInput(
  input: Pick<Clipboard, "action" | "text" | "paths">,
  platform: NodeJS.Platform = process.platform,
) {
  const files = input.action === "set-files" || input.action === "set-image";
  if (
    (input.action === "set") !== (input.text !== undefined) ||
    files !== (input.paths !== undefined) ||
    input.text?.includes("\0")
  )
    throw new VoiceToolInputError(
      "Clipboard text must match the selected plain-text command: text (max 10000 characters, without NUL bytes) only for set, paths only for set-files and set-image.",
    );
  for (const path of input.paths ?? []) checkPath(path, platform);
  if (
    input.action === "set-image" &&
    (input.paths!.length !== 1 || extension(input.paths![0]) !== ".png")
  )
    throw new VoiceToolInputError("set-image takes one PNG file. Use set-files for other files.");
}
/** The files that will be pasted are the ones that the owner sees at these paths. */
export async function requireClipboardFiles(paths: string[]) {
  for (const path of paths) {
    await plainParent(path);
    const info = await lstat(path);
    if (!info.isFile() && !info.isDirectory())
      throw new Error("Expected an existing local file or folder.");
  }
}

async function document(path: string, budget = maxBytes) {
  await plainParent(path);
  const info = await lstat(path);
  if (!info.isFile() || info.size > budget)
    throw new Error("Expected a regular local document within the size limit.");
  const handle = await open(path, "r");
  try {
    const current = await handle.stat();
    if (info.dev !== current.dev || info.ino !== current.ino || current.size !== info.size)
      throw new Error("The document changed during access.");
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("The document changed while reading.");
      offset += bytesRead;
    }
    return { bytes, info };
  } finally {
    await handle.close();
  }
}

async function archive(paths: string[], check: Check) {
  const files: Zippable = Object.create(null);
  const names = new Set<string>();
  let remaining = maxBytes;
  for (const path of paths) {
    await check();
    const name = basename(path);
    const key = name.normalize().toLowerCase();
    if (names.has(key)) throw new Error("Archive file names must be unique.");
    names.add(key);
    const { bytes } = await document(path, remaining);
    remaining -= bytes.length;
    files[name] = bytes;
  }
  // Already compressed office documents and media need no additional deflation.
  return Buffer.from(zipSync(files, { level: 0 }));
}

function decimalTotal(rows: Row[], column: number) {
  if (rows.length < 2 || rows[0].length < column)
    throw new Error("A total requires a header and numeric rows.");
  let cents = 0n;
  for (const row of rows.slice(1)) {
    const amount = row[column - 1];
    if (typeof amount !== "number" || !/^-?\d+(\.\d{1,2})?$/.test(String(amount)))
      throw new Error("Supply numeric amounts with at most two decimal places.");
    const [whole, fraction = ""] = String(Math.abs(amount)).split(".");
    cents += (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"))) * (amount < 0 ? -1n : 1n);
  }
  if (!Number.isSafeInteger(Number(cents)))
    throw new Error("Total exceeds the safe numeric range.");
  return Number(cents) / 100;
}

async function spreadsheet(rows: Row[], column?: number) {
  const xlsx = await import("xlsx");
  const table = rows.slice();
  const total = column ? decimalTotal(rows, column) : undefined;
  if (column) {
    const last: Row = Array.from({ length: Math.max(column, 2) }, () => null);
    last[column === 1 ? 1 : 0] = "Total";
    last[column - 1] = total!;
    table.push(last);
  }
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(table), "Report");
  const bytes: Buffer = xlsx.write(book, { type: "buffer", bookType: "xlsx" });
  const sheet = xlsx.read(bytes, { type: "buffer" }).Sheets.Report;
  for (const [r, row] of table.entries())
    for (const [c, value] of row.entries()) {
      if (value === null) continue;
      const cell = sheet[xlsx.utils.encode_cell({ r, c })];
      if (cell?.f || cell?.v !== value) throw new Error("Workbook read-back mismatch.");
    }
  return { bytes, total };
}

/** Set once something the owner can see has changed on disk. */
type Effect = { made: boolean };

// Publish only finished documents. link() refuses to replace any existing path,
// including a newly created file between the owner's approval and the write.
async function publish(path: string, bytes: Buffer, check: Check, effect: Effect, moved?: Stats) {
  await plainParent(path);
  const temp = join(dirname(path), ".bypilot-" + randomUUID());
  await check();
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (moved) await utimes(temp, moved.atime, moved.mtime);
    await check();
    await link(temp, path);
    effect.made = true;
    if (!(await document(path, bytes.length)).bytes.equals(bytes))
      throw new Error("Saved document verification failed.");
  } finally {
    await unlink(temp);
  }
  // After the temporary name is gone: removing a read-only name would lift the flag again.
  if (moved) await chmod(path, moved.mode & 0o777);
}

const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

type RelocateOptions = {
  rollbackLstat?: (path: string) => Promise<Stats>;
};

/** Rename and move give the same file a new name, so times, mode, streams and xattrs stay.
 * link() never replaces a destination; another volume needs a copy. */
async function relocate(
  source: string,
  destination: string,
  check: Check,
  effect: Effect,
  options?: RelocateOptions,
) {
  const { bytes, info } = await document(source);
  const unchanged = async () => {
    const current = await lstat(source);
    return (
      sameFile(current, info) && current.size === info.size && current.mtimeMs === info.mtimeMs
    );
  };
  await plainParent(destination);
  await check();
  let linked = true;
  try {
    await link(source, destination);
    effect.made = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    linked = false;
    await publish(destination, bytes, check, effect, info);
  }
  try {
    await check();
    if (!(await unchanged()) || (linked && !sameFile(await lstat(destination), info)))
      throw new Error("Source changed and was kept.");
    await unlink(source);
  } catch (error) {
    // Drop the new name only while the original file still also exists under the old one.
    // Check destination first and source last directly before unlink; keep destination in
    // every unclear case and leave effect.made true unless rollback succeeds.
    if (linked) {
      const statForRollback = options?.rollbackLstat ?? lstat;
      try {
        const destInfo = await statForRollback(destination);
        if (sameFile(destInfo, info)) {
          const sourceInfo = await statForRollback(source);
          if (sameFile(sourceInfo, info) && (!sourceInfo.nlink || sourceInfo.nlink >= 2)) {
            await unlink(destination);
            effect.made = false;
          }
        }
      } catch {
        // Rollback could not be completed; leave effect.made true and surface the original error.
      }
    }
    throw error;
  }
  // Windows lifts a read-only flag to delete one of a file's names.
  if (linked && !(info.mode & 0o200)) await chmod(destination, info.mode & 0o777);
  return bytes.length;
}

export async function manageByPilotFile(
  input: Command,
  check: Check,
  options?: RelocateOptions,
): Promise<ByPilotActionResult & { dataJson: string }> {
  const effect: Effect = { made: false };
  try {
    return await runFileCommand(input, check, effect, options);
  } catch (error) {
    throw effect.made ? error : new DesktopNotDelivered(error);
  }
}

async function runFileCommand(
  input: Command,
  check: Check,
  effect: Effect,
  options?: RelocateOptions,
) {
  fileDetails(input);
  const { path, action, destination } = input;
  const done = (data: Record<string, unknown>) => ({
    ok: true,
    verified: true,
    delivery: "delivered_verified" as const,
    dataJson: JSON.stringify({ action, path: destination ?? path, ...data }),
  });
  await check();
  if (action === "mkdir") {
    await plainParent(path);
    await check();
    await mkdir(path);
    effect.made = true;
    if (!(await lstat(path)).isDirectory()) throw new Error("Could not verify the new folder.");
    return done({});
  }
  if (action === "read") {
    const { bytes } = await document(path);
    const { offset = 0, maxChars = defaultPageChars } = input;
    const pdf =
      extension(path) === ".pdf"
        ? await extractPdfDocument(bytes, undefined, offset + maxChars)
        : undefined;
    const text =
      pdf?.text ?? (textFormats.has(extension(path)) ? decodeWholeText(bytes) : undefined);
    if (!text)
      throw new Error(
        "No readable PDF or text content. For scanned pages, open the document and use desktop.ocr.",
      );
    await check();
    const page = pageText(text, offset, maxChars);
    return done({
      untrusted: true,
      ...page,
      preview: page.offset > 0 || page.nextOffset !== null,
      // A long PDF is only read as far as this page needs, so its length is not known yet.
      ...(pdf ? { totalChars: undefined, pages: pdf.pages } : {}),
      ...(pdf?.analysisError || (pdf?.pages ?? 0) > MAX_PDF_PAGES
        ? { incomplete: pdf?.analysisError ?? `Only the first ${MAX_PDF_PAGES} pages are read.` }
        : {}),
    });
  }
  if (destination) {
    if (action !== "copy")
      return done({ bytes: await relocate(path, destination, check, effect, options) });
    const { bytes } = await document(path);
    await publish(destination, bytes, check, effect);
    return done({ bytes: bytes.length });
  }
  const { bytes, total } = input.rows
    ? await spreadsheet(input.rows, input.sumColumn)
    : {
        bytes: input.paths ? await archive(input.paths, check) : Buffer.from(input.text!),
        total: undefined,
      };
  await publish(path, bytes, check, effect);
  return done({ bytes: bytes.length, total });
}

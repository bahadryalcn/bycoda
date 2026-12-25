import { stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import type { ByPilotStatFn } from "./bypilot-windows";
import { validateAppLink } from "./system/app-links";

/**
 * The only file types `desktop.open` hands to the default app, on every platform: the handler
 * shows, plays or unpacks them and never runs them. Anything else is refused, including types a
 * handler may execute (scripts, installers, shortcuts, web pages, macro documents).
 */
const OPENABLE_EXTENSIONS = new Set(
  [
    // Documents
    "pdf doc docx xls xlsx ppt pptx odt ods odp rtf epub pages numbers key",
    // Images
    "png jpg jpeg gif webp bmp tif tiff heic heif avif ico psd",
    // Audio and video
    "mp3 wav m4a aac flac ogg opus aif aiff wma mp4 m4v mov mkv avi webm wmv mpg mpeg",
    // Archives
    "zip 7z rar tar gz tgz bz2 xz",
    // Data and plain text
    "txt md markdown log csv tsv json jsonl xml yaml yml toml ini cfg conf ics vcf srt vtt",
    // Source that opens in an editor
    "ts tsx css scss less vue svelte rs go java c h cpp hpp cs swift kt sql diff patch",
  ]
    .join(" ")
    .split(" ")
    .map((type) => "." + type),
);
/** macOS folders that are really programs or installers. */
const MAC_BUNDLE_EXTENSIONS = new Set(
  "app pkg mpkg workflow scptd prefpane saver plugin bundle kext qlgenerator wdgt action service terminal appex xpc component mdimporter"
    .split(" ")
    .map((type) => "." + type),
);
const REFUSED =
  "desktop.open only opens folders, web links and documents, media, archives, data or text files that are not run. To use or install an app, open it with desktop.launch; to read this file, use desktop.files.manage with action read.";

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates a target for desktop.open: an http/https URL, an allowed app link, an existing
 * absolute folder, or an existing absolute file of an openable type.
 */
export async function validateOpenTarget(
  target: string,
  statPath: ByPilotStatFn = stat,
  platform: "win32" | "darwin" = "win32",
): Promise<{ kind: "url" | "app" | "path"; target: string }> {
  if (typeof target !== "string") throw new Error("Target must be a string.");
  const trimmed = target.trim();
  if (trimmed.length === 0) throw new Error("Target must not be empty.");
  if (trimmed.length > 2048) throw new Error("Target exceeds maximum length of 2048 characters.");
  if (hasControlChars(trimmed)) throw new Error("Target contains forbidden control characters.");

  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
  const isUncPath = trimmed.startsWith("\\\\");
  const hasScheme = !isWindowsDrive && !isUncPath && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);

  if (hasScheme) {
    const appLink = validateAppLink(trimmed);
    if (appLink) return { kind: "app", target: appLink };
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Target is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
    }
    return { kind: "url", target: parsed.toString() };
  }

  if (!isWindowsDrive && !isUncPath && !isAbsolute(trimmed)) {
    throw new Error("Local open target must be an absolute path.");
  }
  // Windows drops trailing dots and spaces and reads ":" as a stream, so the name that gets
  // checked would not be the file that opens.
  if (
    platform === "win32" &&
    (trimmed.slice(2).includes(":") || trimmed.split(/[\\/]/).some((part) => /[. ]$/.test(part)))
  ) {
    throw new Error("Use the file's exact name, without a data stream or trailing dot or space.");
  }

  let info: Awaited<ReturnType<ByPilotStatFn>>;
  try {
    info = await statPath(trimmed);
  } catch {
    throw new Error("Target path does not exist or cannot be accessed.");
  }
  const extension = extname(trimmed.replace(/[\\/]+$/, "")).toLowerCase();
  if (info.isDirectory()) {
    if (platform === "darwin" && MAC_BUNDLE_EXTENSIONS.has(extension)) throw new Error(REFUSED);
  } else if (!info.isFile()) {
    throw new Error("Target path must be a regular file or directory.");
  } else if (!OPENABLE_EXTENSIONS.has(extension)) {
    throw new Error(REFUSED);
  } else if (platform === "darwin" && (info.mode ?? 0) & 0o111) {
    throw new Error(`This file is marked executable. ${REFUSED}`);
  }

  return { kind: "path", target: trimmed };
}

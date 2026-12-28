import { constants } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";

const SOURCE_MAX_BYTES = 256 * 1024;
export const MAX_HOST_LOGO_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_DIM = 8192;
const CACHE_LIMIT = 128;
export const HOST_LOGO_CACHE_TTL_MS = 60_000;

/** Lowercases ASCII A–Z without changing UTF-16 code-unit offsets (e.g. Turkish `İ`). */
function toAsciiLowerCase(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

function samePhysicalPath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export const SUPPORTED_LOGO_EXTS = ["svg", "png", "webp", "jpg", "jpeg", "ico"] as const;
export type HostLogoExt = (typeof SUPPORTED_LOGO_EXTS)[number];

const MIME_BY_EXT: Record<HostLogoExt, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  ico: "image/x-icon",
};

export type HostDetectedProjectLogo = {
  ext: HostLogoExt;
  mimeType: string;
  dataBase64: string;
};

const WEB_MANIFESTS = [
  "manifest.webmanifest",
  "site.webmanifest",
  "manifest.json",
  "public/manifest.webmanifest",
  "public/site.webmanifest",
  "public/manifest.json",
] as const;

const DOCUMENT_HEADS = [
  "index.html",
  "public/index.html",
  "src/index.html",
  "src/app.html",
  "src/layouts/Layout.astro",
  "app/root.tsx",
  "src/root.tsx",
  "app/routes/__root.tsx",
  "src/routes/__root.tsx",
] as const;

const ICON_DIRECTORIES: readonly [string, number][] = [
  ["", 0],
  ["public", 0],
  ["assets", 0],
  ["assets/images", 0],
  ["static", 1],
  ["app", 1],
  ["src", 1],
  ["src/app", 1],
  ["src/assets", 1],
  ["src-tauri/icons", 2],
  ["build", 2],
  ["resources", 2],
];

type RankedCandidate = {
  score: number;
  path: string;
};

type CacheEntry = {
  at: number;
  filePath: string | null;
  stamp: string | null;
  logo: HostDetectedProjectLogo | null;
};

const logoCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<HostDetectedProjectLogo | null>>();

export function invalidateHostProjectLogo(root?: string): void {
  if (root === undefined) {
    logoCache.clear();
  } else {
    logoCache.delete(root);
  }
}

function isInsidePhysicalDir(candidate: string, dir: string): boolean {
  const left = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const right = process.platform === "win32" ? dir.toLowerCase() : dir;
  const rel = relative(right, left);
  return rel === "" || (rel !== ".." && !/^\.\.[\\/]/.test(rel) && !isAbsolute(rel));
}

function imageExt(filePath: string): HostLogoExt | null {
  const raw = toAsciiLowerCase(extname(filePath).slice(1));
  return (SUPPORTED_LOGO_EXTS as readonly string[]).includes(raw) ? (raw as HostLogoExt) : null;
}

function fileStem(filePath: string): string {
  const name = basename(filePath);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function formatQuality(ext: HostLogoExt): number {
  switch (ext) {
    case "svg":
      return 400;
    case "png":
      return 300;
    case "webp":
      return 280;
    case "jpg":
    case "jpeg":
      return 200;
    case "ico":
      return 100;
  }
}

/** Extracts a square dimension hint such as `128` from `128x128` or `icon-192x192`. */
function sizeHintBonus(text: string): number {
  const lower = toAsciiLowerCase(text);
  if (lower.includes("any")) return 60;
  let bestDim = 0;
  for (const token of lower.split(/[^a-z0-9]+/)) {
    const x = token.indexOf("x");
    if (x <= 0 || x !== token.lastIndexOf("x")) continue;
    const w = Number(token.slice(0, x));
    const h = Number(token.slice(x + 1));
    if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0) {
      bestDim = Math.max(bestDim, Math.min(w, h));
    }
  }
  if (bestDim === 0) return 20;
  if (bestDim <= 31) return 5;
  if (bestDim <= 63) return 25;
  if (bestDim <= 256) return 50;
  return 45;
}

/** Joins a project-relative path, refusing anything that escapes `canonicalRoot`. */
async function withinRoot(canonicalRoot: string, rel: string): Promise<string | null> {
  const trimmed = rel.replace(/^[\\/]+/, "");
  if (!trimmed || trimmed.includes("\0") || trimmed.split(/[\\/]/).some((part) => part === ".."))
    return null;
  const joined = resolve(canonicalRoot, trimmed);
  const resolved = await realpath(joined).catch(() => null);
  if (!resolved || !isInsidePhysicalDir(resolved, canonicalRoot)) return null;
  return resolved;
}

async function readLimited(
  canonicalRoot: string,
  filePath: string,
  limit: number,
  afterOpen?: () => Promise<void>,
): Promise<{ bytes: Buffer; stamp: string } | null> {
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let handle;
  try {
    handle = await open(filePath, flags);
  } catch {
    return null;
  }
  try {
    if (afterOpen) await afterOpen();
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > BigInt(limit)) return null;
    // Re-resolve after open so a swap or symlink replacement between check and open is refused.
    const verifiedPath = await realpath(filePath).catch(() => null);
    if (
      !verifiedPath ||
      !samePhysicalPath(verifiedPath, filePath) ||
      !isInsidePhysicalDir(verifiedPath, canonicalRoot)
    ) {
      return null;
    }
    const current = await stat(verifiedPath, { bigint: true }).catch(() => null);
    if (!current || current.dev !== info.dev || current.ino !== info.ino) return null;

    const buf = Buffer.allocUnsafe(Number(info.size) + 1);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > limit) return null;

    const finalPath = await realpath(filePath).catch(() => null);
    if (!finalPath || !samePhysicalPath(finalPath, verifiedPath)) return null;
    const finalStat = await stat(finalPath, { bigint: true }).catch(() => null);
    if (!finalStat || finalStat.dev !== info.dev || finalStat.ino !== info.ino) return null;

    return {
      bytes: buf.subarray(0, offset),
      stamp: `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`,
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function readHostLogoFile(
  canonicalRoot: string,
  filePath: string,
  limit = MAX_HOST_LOGO_BYTES,
  afterOpen?: () => Promise<void>,
): Promise<Buffer | null> {
  return (await readLimited(canonicalRoot, filePath, limit, afterOpen))?.bytes ?? null;
}

function isRemoteHref(href: string): boolean {
  const trimmed = href.trim();
  return (
    !trimmed || trimmed.includes("://") || trimmed.startsWith("data:") || trimmed.startsWith("//")
  );
}

async function resolveAssetPaths(
  canonicalRoot: string,
  baseDir: string,
  rawHref: string,
): Promise<string[]> {
  if (isRemoteHref(rawHref)) return [];
  const clean = rawHref.trim().split(/[?#]/, 1)[0].replace(/^\.\//, "");
  if (!clean) return [];

  const attempts: string[] = [];
  if (clean.startsWith("/")) {
    const rooted = clean.slice(1);
    attempts.push(`public/${rooted}`, `static/${rooted}`, rooted);
  } else {
    if (baseDir) attempts.push(`${baseDir}/${clean}`);
    attempts.push(clean, `public/${clean}`, `static/${clean}`);
  }

  const resolved: string[] = [];
  for (const rel of attempts) {
    const found = await withinRoot(canonicalRoot, rel);
    if (found && !resolved.includes(found)) resolved.push(found);
  }
  return resolved;
}

function pushCandidate(out: RankedCandidate[], filePath: string, baseScore: number): void {
  const ext = imageExt(filePath);
  if (!ext) return;
  const stem = fileStem(filePath);
  const score = baseScore + formatQuality(ext) + (stem ? sizeHintBonus(stem) : 0);
  const existing = out.find((item) => item.path === filePath);
  if (existing) existing.score = Math.max(existing.score, score);
  else out.push({ score, path: filePath });
}

async function readJsonFile(
  canonicalRoot: string,
  rel: string,
): Promise<Record<string, unknown> | null> {
  const filePath = await withinRoot(canonicalRoot, rel);
  if (!filePath) return null;
  const read = await readLimited(canonicalRoot, filePath, SOURCE_MAX_BYTES);
  if (!read) return null;
  try {
    const parsed = JSON.parse(read.bytes.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function pushManifestIconRef(
  canonicalRoot: string,
  baseDir: string,
  rawRef: string,
  baseScore: number,
  out: RankedCandidate[],
): Promise<void> {
  const direct = await resolveAssetPaths(canonicalRoot, baseDir, rawRef);
  if (direct.length > 0) {
    for (const filePath of direct) pushCandidate(out, filePath, baseScore);
    return;
  }
  if (!extname(rawRef)) {
    for (const ext of ["svg", "png", "webp", "ico"]) {
      for (const filePath of await resolveAssetPaths(canonicalRoot, baseDir, `${rawRef}.${ext}`)) {
        pushCandidate(out, filePath, baseScore);
      }
    }
  }
}

async function collectManifestCandidates(
  canonicalRoot: string,
  out: RankedCandidate[],
): Promise<void> {
  const pkg = await readJsonFile(canonicalRoot, "package.json");
  if (pkg) {
    if (typeof pkg.icon === "string") {
      await pushManifestIconRef(canonicalRoot, "", pkg.icon, 900, out);
    }
    const build = pkg.build as Record<string, unknown> | undefined;
    if (build && typeof build === "object" && typeof build.icon === "string") {
      await pushManifestIconRef(canonicalRoot, "", build.icon, 880, out);
    }
  }

  const appJson = await readJsonFile(canonicalRoot, "app.json");
  const expo = appJson?.expo as Record<string, unknown> | undefined;
  if (expo && typeof expo === "object" && typeof expo.icon === "string") {
    await pushManifestIconRef(canonicalRoot, "", expo.icon, 900, out);
  }

  const tauriConf = await readJsonFile(canonicalRoot, "src-tauri/tauri.conf.json");
  const bundle = tauriConf?.bundle as Record<string, unknown> | undefined;
  if (bundle && typeof bundle === "object" && Array.isArray(bundle.icon)) {
    for (const icon of bundle.icon) {
      if (typeof icon === "string") {
        await pushManifestIconRef(canonicalRoot, "src-tauri", icon, 880, out);
      }
    }
  }

  for (const manifestRel of WEB_MANIFESTS) {
    const manifest = await readJsonFile(canonicalRoot, manifestRel);
    if (!manifest || !Array.isArray(manifest.icons)) continue;
    const baseDir = dirname(manifestRel) === "." ? "" : dirname(manifestRel).replace(/\\/g, "/");
    for (const entry of manifest.icons) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.src !== "string") continue;
      const sizesBonus = typeof record.sizes === "string" ? sizeHintBonus(record.sizes) : 0;
      const monochromePenalty =
        typeof record.purpose === "string" && record.purpose.toLowerCase().includes("monochrome");
      const baseScore = (monochromePenalty ? 780 : 860) + sizesBonus;
      for (const filePath of await resolveAssetPaths(canonicalRoot, baseDir, record.src)) {
        pushCandidate(out, filePath, baseScore);
      }
    }
  }
}

function attrValue(tag: string, name: string): string | null {
  const lower = toAsciiLowerCase(tag);
  let from = 0;
  for (;;) {
    const found = lower.indexOf(name, from);
    if (found < 0) return null;
    from = found + name.length;
    const prev = found === 0 ? "" : lower[found - 1];
    const boundary = found === 0 || !/[a-z0-9]/.test(prev);
    const rest = lower.slice(from).trimStart();
    if (!boundary || (!rest.startsWith("=") && !rest.startsWith(":"))) continue;
    const value = rest.slice(1).trimStart();
    const quote = value[0];
    if (quote !== '"' && quote !== "'") continue;
    const offset = tag.length - value.length + 1;
    const end = tag.indexOf(quote, offset);
    if (end < 0) return null;
    return tag.slice(offset, end);
  }
}

function iconRelScore(value: string): number | null {
  switch (toAsciiLowerCase(value.trim())) {
    case "icon":
      return 840;
    case "shortcut icon":
      return 820;
    case "apple-touch-icon":
      return 760;
    default:
      return null;
  }
}

export function extractDocumentIcons(source: string): [string, number][] {
  const icons: [string, number][] = [];
  const lower = toAsciiLowerCase(source);
  let from = 0;
  for (;;) {
    const start = lower.indexOf("<link", from);
    if (start < 0) break;
    const endIdx = lower.indexOf(">", start);
    const end = endIdx < 0 ? source.length : endIdx;
    const tag = source.slice(start, end);
    from = end;
    const rel = attrValue(tag, "rel");
    const score = rel !== null ? iconRelScore(rel) : null;
    const href = score !== null ? attrValue(tag, "href") : null;
    if (score !== null && href !== null) icons.push([href, score]);
  }
  if (icons.length === 0) {
    for (const run of source.split("}")) {
      const rel = attrValue(run, "rel");
      const score = rel !== null ? iconRelScore(rel) : null;
      const href = score !== null ? attrValue(run, "href") : null;
      if (score !== null && href !== null) icons.push([href, score]);
    }
  }
  return icons;
}

async function collectDocumentCandidates(
  canonicalRoot: string,
  out: RankedCandidate[],
): Promise<void> {
  for (const rel of DOCUMENT_HEADS) {
    const docPath = await withinRoot(canonicalRoot, rel);
    if (!docPath) continue;
    const read = await readLimited(canonicalRoot, docPath, SOURCE_MAX_BYTES);
    if (!read) continue;
    const baseDir = dirname(rel) === "." ? "" : dirname(rel).replace(/\\/g, "/");
    const source = new TextDecoder("utf-8", { fatal: false }).decode(read.bytes);
    for (const [href, relScore] of extractDocumentIcons(source)) {
      for (const filePath of await resolveAssetPaths(canonicalRoot, baseDir, href)) {
        pushCandidate(out, filePath, relScore);
      }
    }
  }
}

function stemPriority(dir: string, stem: string): number | null {
  const lower = toAsciiLowerCase(stem);
  if (lower === "logo" || lower === "app-icon") return 120;
  if (lower === "icon") return 115;
  if (lower === "favicon") return 100;
  if (dir === "src-tauri/icons" && sizeHintBonus(lower) >= 25) return 95;
  return null;
}

async function collectDirectoryCandidates(
  canonicalRoot: string,
  out: RankedCandidate[],
): Promise<void> {
  for (const [dirRel, tier] of ICON_DIRECTORIES) {
    const dirPath = dirRel ? await withinRoot(canonicalRoot, dirRel) : canonicalRoot;
    if (!dirPath) continue;
    const entries = await readdir(dirPath).catch(() => null);
    if (!entries) continue;
    const tierScore = tier === 0 ? 500 : tier === 1 ? 470 : 440;
    for (const name of entries) {
      const full = resolve(dirPath, name);
      const stem = fileStem(full);
      const stemScore = stem ? stemPriority(dirRel, stem) : null;
      if (stemScore === null || !imageExt(full)) continue;
      const resolved = await realpath(full).catch(() => null);
      if (resolved && isInsidePhysicalDir(resolved, canonicalRoot)) {
        pushCandidate(out, resolved, tierScore + stemScore);
      }
    }
  }
}

function validDimension(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    width <= MAX_IMAGE_DIM &&
    height >= 1 &&
    height <= MAX_IMAGE_DIM
  );
}

function validateSvgBytes(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  let i = 0;
  const len = text.length;
  let depth = 0;
  let sawRoot = false;
  const stack: string[] = [];

  while (i < len) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      if (depth === 0 && text.slice(i).trim().length > 0) return false;
      break;
    }
    if (depth === 0 && text.slice(i, lt).trim().length > 0) return false;
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) return false;
      i = end + 2;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      if (depth === 0) return false;
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    if (text.slice(lt, lt + 9).toUpperCase() === "<!DOCTYPE") return false;
    if (text.startsWith("<!", lt)) return false;

    // Scan to matching '>' outside quoted attributes.
    let j = lt + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= len || quote !== null) return false;

    const rawTag = text.slice(lt + 1, j).trim();
    i = j + 1;
    if (!rawTag) return false;

    if (rawTag.startsWith("/")) {
      const name = rawTag.slice(1).trim();
      if (!name || stack.length === 0 || stack[stack.length - 1] !== name) return false;
      stack.pop();
      depth--;
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const nameMatch = /^([A-Za-z_][\w:.-]*)/.exec(body);
    if (!nameMatch) return false;
    const tagName = nameMatch[1];
    const localName = tagName.includes(":") ? tagName.slice(tagName.indexOf(":") + 1) : tagName;

    if (depth === 0) {
      if (sawRoot || localName !== "svg") return false;
      sawRoot = true;
    }
    if (!selfClosing) {
      stack.push(tagName);
      depth++;
    }
  }

  return sawRoot && depth === 0 && stack.length === 0;
}

function validatePngBytes(bytes: Buffer): boolean {
  if (bytes.length < 33) return false;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return false;
  }
  const ihdrLen = bytes.readUInt32BE(8);
  if (ihdrLen !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!validDimension(width, height)) return false;

  let offset = 8;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const chunkLen = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const next = offset + 12 + chunkLen;
    if (next > bytes.length) return false;
    offset = next;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }
  return sawIend;
}

function validateJpegBytes(bytes: Buffer): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return false;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return false;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return false;
    const segmentLen = bytes.readUInt16BE(offset);
    if (segmentLen < 2 || offset + segmentLen > bytes.length) return false;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLen < 7) return false;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      return validDimension(width, height);
    }
    offset += segmentLen;
  }
  return false;
}

function validateWebpBytes(bytes: Buffer): boolean {
  if (
    bytes.length < 20 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return false;
  }
  const riffSize = bytes.readUInt32LE(4);
  if (riffSize + 8 > bytes.length) return false;
  const chunk = bytes.toString("ascii", 12, 16);
  const chunkSize = bytes.readUInt32LE(16);
  if (20 + chunkSize > bytes.length) return false;
  if (chunk === "VP8 " && bytes.length >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return false;
    const width = bytes.readUInt16LE(26) & 0x3fff;
    const height = bytes.readUInt16LE(28) & 0x3fff;
    return validDimension(width, height);
  }
  if (chunk === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return validDimension(width, height);
  }
  if (chunk === "VP8X" && bytes.length >= 30) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return validDimension(width, height);
  }
  return false;
}

function validateIcoBytes(bytes: Buffer): boolean {
  if (bytes.length < 22) return false;
  if (bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1) return false;
  const count = bytes.readUInt16LE(4);
  if (count < 1 || 6 + count * 16 > bytes.length) return false;
  for (let idx = 0; idx < count; idx++) {
    const entry = 6 + idx * 16;
    const size = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    if (size === 0 || offset < 6 + count * 16 || offset + size > bytes.length) return false;
  }
  return true;
}

export function validateHostLogoBytes(bytes: Buffer, ext: HostLogoExt): boolean {
  if (!bytes.length || bytes.length > MAX_HOST_LOGO_BYTES) return false;
  switch (ext) {
    case "svg":
      return validateSvgBytes(bytes);
    case "png":
      return validatePngBytes(bytes);
    case "jpg":
    case "jpeg":
      return validateJpegBytes(bytes);
    case "webp":
      return validateWebpBytes(bytes);
    case "ico":
      return validateIcoBytes(bytes);
  }
}

async function fileStamp(filePath: string): Promise<string | null> {
  const info = await stat(filePath, { bigint: true }).catch(() => null);
  if (!info?.isFile()) return null;
  return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`;
}

async function firstValidCandidate(
  canonicalRoot: string,
  candidates: RankedCandidate[],
): Promise<{ filePath: string; stamp: string | null; logo: HostDetectedProjectLogo } | null> {
  candidates.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const candidate of candidates) {
    const ext = imageExt(candidate.path);
    if (!ext) continue;
    const read = await readLimited(canonicalRoot, candidate.path, MAX_HOST_LOGO_BYTES);
    if (!read || !validateHostLogoBytes(read.bytes, ext)) continue;
    return {
      filePath: candidate.path,
      stamp: read.stamp,
      logo: {
        ext,
        mimeType: MIME_BY_EXT[ext],
        dataBase64: read.bytes.toString("base64"),
      },
    };
  }
  return null;
}

async function scanProjectLogo(canonicalRoot: string): Promise<{
  filePath: string | null;
  stamp: string | null;
  logo: HostDetectedProjectLogo | null;
}> {
  const declared: RankedCandidate[] = [];
  await collectManifestCandidates(canonicalRoot, declared);
  await collectDocumentCandidates(canonicalRoot, declared);
  const foundDeclared = await firstValidCandidate(canonicalRoot, declared);
  if (foundDeclared) return foundDeclared;

  const discovered: RankedCandidate[] = [];
  await collectDirectoryCandidates(canonicalRoot, discovered);
  const foundDiscovered = await firstValidCandidate(canonicalRoot, discovered);
  if (foundDiscovered) return foundDiscovered;

  return { filePath: null, stamp: null, logo: null };
}

function storeCache(canonicalRoot: string, entry: CacheEntry): void {
  logoCache.delete(canonicalRoot);
  logoCache.set(canonicalRoot, entry);
  while (logoCache.size > CACHE_LIMIT) {
    const oldest = logoCache.keys().next();
    if (oldest.done) break;
    logoCache.delete(oldest.value);
  }
}

/**
 * Discovers a validated logo shipped by a project directory on this Host,
 * matching the desktop's local Rust detection rules, cached per canonical root.
 */
export async function detectHostProjectLogo(root: string): Promise<HostDetectedProjectLogo | null> {
  const canonicalRoot = await realpath(root).catch(() => null);
  if (!canonicalRoot) return null;
  const info = await stat(canonicalRoot).catch(() => null);
  if (!info?.isDirectory()) return null;

  const cached = logoCache.get(canonicalRoot);
  if (cached && elapsedSince(cached.at) < HOST_LOGO_CACHE_TTL_MS) {
    if (!cached.filePath || !cached.stamp) return cached.logo;
    const currentStamp = await fileStamp(cached.filePath);
    if (currentStamp === cached.stamp) return cached.logo;
  }

  const running = inFlight.get(canonicalRoot);
  if (running) return running;

  const work = scanProjectLogo(canonicalRoot)
    .then((result) => {
      storeCache(canonicalRoot, {
        at: monotonicNow(),
        filePath: result.filePath,
        stamp: result.stamp,
        logo: result.logo,
      });
      return result.logo;
    })
    .finally(() => {
      if (inFlight.get(canonicalRoot) === work) inFlight.delete(canonicalRoot);
    });
  inFlight.set(canonicalRoot, work);
  return work;
}

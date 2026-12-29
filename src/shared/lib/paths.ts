import { IS_WIN } from "../../platform/tauri/platform";
import { FILE_LOCATION_SUFFIX } from "./fileReferenceKind";
import { REMOTE_PATH_PREFIX } from "./remotePaths";

const MSYS_DRIVE_PATH = /^\/([A-Za-z])\/(.+)$/;
const BARE_WEB_URL =
  /^www\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:[/?#]\S*)?$/i;

/** True for Git Bash / MSYS2 drive paths such as `/c/Users/dev/app.ts` or `/g/Projects/app`. */
export function isMsysWindowsPath(path: string): boolean {
  return MSYS_DRIVE_PATH.test(path);
}

/** True for protocol-less `www.example.com[/...]` web addresses written in Markdown links. */
export function isBareWebUrl(value: string): boolean {
  return BARE_WEB_URL.test(value.trim());
}

/** True when a local or connected-machine cwd belongs to a Windows host. */
export function isWindowsWorkspacePath(cwd?: string): boolean {
  return cwd ? hostWindowsPath(cwd) : IS_WIN;
}

function windowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || path.startsWith("//");
}

// The remote prefix consumes the first slash of a UNC share.
function remoteWindowsPath(suffix: string): boolean {
  return suffix.startsWith("/") || windowsPath(suffix);
}

/** Separator semantics follow the machine that owns the path, including remote:// paths. */
function hostWindowsPath(path: string): boolean {
  const remote = /^remote:\/\/[^/]+\/(.*)$/.exec(path);
  return remote ? remoteWindowsPath(remote[1]) : windowsPath(path);
}

export function slash(path: string): string {
  const remote = /^(remote:\/\/[^/]+\/)(.*)$/.exec(path);
  if (remote) {
    // The connected machine's path determines separator semantics, not the
    // operating system running this client. Machine IDs remain opaque.
    return remote[1] + (remoteWindowsPath(remote[2]) ? remote[2].replace(/\\/g, "/") : remote[2]);
  }
  return windowsPath(path) || (IS_WIN && !path.startsWith("/")) ? path.replace(/\\/g, "/") : path;
}

function trimSlash(path: string): string {
  return slash(path).replace(/\/+$/, "") || "/";
}

/** Normalize a project path for display without changing its case. */
export function normalizeProjectPath(path: string): string {
  return trimSlash(path);
}

export function isRemoteProjectPath(path: string): boolean {
  return slash(path).startsWith(REMOTE_PATH_PREFIX);
}

export function sameProjectPath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** Project comparisons run per session on every workspace update; the same few
 * paths come back each time. Bounded: cleared once it holds this many. */
const PATH_KEY_CACHE_LIMIT = 2048;
const pathKeys = new Map<string, string>();

/** Stable comparison key for Windows paths without changing their display case. */
export function pathKey(path: string): string {
  let key = pathKeys.get(path);
  if (key === undefined) {
    if (pathKeys.size >= PATH_KEY_CACHE_LIMIT) pathKeys.clear();
    pathKeys.set(path, (key = computePathKey(path)));
  }
  return key;
}

const LOCAL_EXTENDED_DRIVE_PREFIX = /^\/\/\?\/(?=[A-Za-z]:(?:\/|$))/;
const REMOTE_EXTENDED_DRIVE_PREFIX = /^\/\/?\?\/(?=[A-Za-z]:(?:\/|$))/;
const DRIVE_ROOT = /^(?:\/\/\?\/)?[A-Za-z]:$/;
const LEGACY_EXTENDED_PATH_KEY =
  /^(?:(?:\/\/\?\/|\\\\\?\\)|remote:\/\/[^/]+\/(?:\/\/?\?\/|\\\\\?\\))(?=[A-Za-z]:(?:[\\/]|$))/;

function stripExtendedDrivePrefix(normalized: string): string {
  const remote = /^(remote:\/\/[^/]+\/)(.*)$/.exec(normalized);
  if (remote) {
    const hostPath = remote[2];
    return REMOTE_EXTENDED_DRIVE_PREFIX.test(hostPath)
      ? remote[1] + hostPath.replace(REMOTE_EXTENDED_DRIVE_PREFIX, "")
      : normalized;
  }
  return LOCAL_EXTENDED_DRIVE_PREFIX.test(normalized) ? normalized.slice(4) : normalized;
}

/** Maps a previously stored extended-drive key (`//?/g:/repo`, `remote://PC//?/g:/repo`) to its canonical `pathKey`. */
export function normalizeLegacyExtendedPathKey(key: string): string {
  return LEGACY_EXTENDED_PATH_KEY.test(key) ? pathKey(key) : key;
}

function computePathKey(path: string): string {
  const normalized = stripExtendedDrivePrefix(trimSlash(path));
  const remote = /^(remote:\/\/[^/]+\/)(.*)$/.exec(normalized);
  if (remote) {
    const hostPath = remote[2];
    return (
      remote[1] +
      (/^[A-Za-z]:(?:\/|$)/.test(hostPath) || hostPath.startsWith("/")
        ? hostPath.toLowerCase()
        : hostPath)
    );
  }
  return /^[A-Za-z]:(?:\/|$)/.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

export function prettyCwd(cwd: string): string {
  const trimmed = trimSlash(cwd);
  if (trimmed === "~") return "~";

  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length >= 2 && (parts[0] === "Users" || parts[0] === "home")) {
    const rest = parts.slice(2).join("/");
    return rest ? `~/${rest}` : "~";
  }
  if (parts.length >= 3 && /^[A-Za-z]:$/.test(parts[0]) && parts[1] === "Users") {
    const rest = parts.slice(3).join("/");
    return rest ? `~/${rest}` : "~";
  }
  return trimmed;
}

export function parentPath(path: string): string {
  const remote = /^(remote:\/\/[^/]+\/)(.*)$/.exec(path);
  if (remote) {
    const hostPath = /^[A-Za-z]:/.test(remote[2]) ? remote[2] : `/${remote[2]}`;
    return remote[1] + parentPath(hostPath).replace(/^\//, "");
  }
  const trimmed = trimSlash(path);
  if (DRIVE_ROOT.test(trimmed)) return `${trimmed}/`;
  if (/^\/\/[^/]+\/[^/]+$/.test(trimmed)) return trimmed;
  const i = trimmed.lastIndexOf("/");
  if (i <= 0) return "/";
  const parent = trimmed.slice(0, i);
  if (DRIVE_ROOT.test(parent)) return `${parent}/`;
  return parent;
}

function relativeAfterBase(normalized: string, base: string): string | undefined {
  const key = pathKey(normalized);
  const baseKey = pathKey(base);
  const prefix = baseKey === "/" ? "/" : `${baseKey}/`;
  if (!key.startsWith(prefix)) return undefined;
  // Map the lowercased key length back to `comparable` per UTF-16 unit because `İ` (U+0130)
  // expands to 2 units under `toLowerCase()`.
  const comparable = stripExtendedDrivePrefix(normalized);
  let keyOffset = 0;
  let origOffset = 0;
  const remote = /^(remote:\/\/[^/]+\/)/.exec(comparable);
  if (remote) {
    keyOffset = remote[1].length;
    origOffset = remote[1].length;
  }
  if (key === comparable) {
    origOffset = prefix.length;
  } else {
    while (origOffset < comparable.length && keyOffset < prefix.length) {
      keyOffset += comparable[origOffset].toLowerCase().length;
      origOffset++;
    }
  }
  return comparable.slice(origOffset);
}

export function rebasePath(path: string, from: string, to: string): string {
  const normalized = trimSlash(path);
  const source = trimSlash(from);
  const dest = trimSlash(to);
  if (pathKey(normalized) === pathKey(source))
    return /^[A-Za-z]:$/.test(stripExtendedDrivePrefix(dest)) ? `${dest}/` : dest;
  const relative = relativeAfterBase(normalized, source);
  if (relative !== undefined) return joinPath(dest, relative);
  return slash(path);
}

export function isEqualOrInside(path: string, root: string): boolean {
  const normalized = trimSlash(path);
  const base = trimSlash(root);
  const key = pathKey(normalized);
  const baseKey = pathKey(base);
  return key === baseKey || key.startsWith(baseKey === "/" ? "/" : `${baseKey}/`);
}

export function joinPath(parent: string, relative: string): string {
  const base = trimSlash(parent);
  const parts = relative
    .split(hostWindowsPath(parent) ? /[/\\]/ : /\//)
    .filter((part) => part && part !== ".");
  let out = base;
  for (const part of parts) {
    if (part === "..") {
      out = parentPath(out);
      continue;
    }
    out = out === "/" ? `/${part}` : `${out}/${part}`;
  }
  return out;
}

const DOCUMENT_IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

/** True for references that never name a file in the project. */
function isForeignImageReference(value: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:/i.test(value) ||
    value.startsWith("//") ||
    value.startsWith("~") ||
    value.includes("\\") ||
    value.includes("\0")
  );
}

/**
 * The project file an image in a Markdown document refers to, as GitHub reads
 * it: relative to the document's folder, or to the project root when it starts
 * with `/`. The document is untrusted, so anything that is not a plain image
 * path inside `root` is refused: URLs of any scheme, `//host` and `~` paths,
 * backslashes, and `..` that climbs out of the project. `relative` is the
 * same file relative to `root`.
 */
export function resolveDocumentImage(
  src: string,
  documentPath: string,
  root: string,
): { path: string; relative: string } | undefined {
  let value = src.trim();
  if (!value || !documentPath || !root || root.trim() === "~") return undefined;
  if (isForeignImageReference(value)) return undefined;
  value = value.replace(/[?#][\s\S]*$/, "");
  try {
    value = decodeURIComponent(value);
  } catch {
    return undefined;
  }
  if (!value || isForeignImageReference(value)) return undefined;

  const base = trimSlash(root);
  const path = value.startsWith("/")
    ? joinPath(base, value)
    : joinPath(parentPath(documentPath), value);
  if (pathKey(path) === pathKey(base)) return undefined;
  const relative = relativeAfterBase(trimSlash(path), base);
  if (relative === undefined) return undefined;
  if (!DOCUMENT_IMAGE_EXTENSION.test(path)) return undefined;
  return relative ? { path, relative } : undefined;
}

/**
 * The real OS home directory, primed once at startup from `fs.homeDir()`
 * (see `setHomeDir`). This module has no direct OS access of its own, so
 * until it is primed - or in a context that never primes it, like a test -
 * a `~/` reference falls back to `homeDirFromCwd`, which only works when the
 * project's own cwd happens to sit under a recognisable home.
 */
let cachedHomeDir: string | undefined;
let pathEnvironment: Record<string, string> = {};

let pathEnvironmentRevision = 0;
const pathEnvironmentListeners = new Set<() => void>();

function pathEnvironmentChanged() {
  pathEnvironmentRevision += 1;
  for (const listener of pathEnvironmentListeners) listener();
}

/** Home directory and directory variables change at boot; components that resolve
 * file references while rendering re-render through this subscription. */
export function subscribePathEnvironment(listener: () => void): () => void {
  pathEnvironmentListeners.add(listener);
  return () => {
    pathEnvironmentListeners.delete(listener);
  };
}

export function getPathEnvironmentRevision(): number {
  return pathEnvironmentRevision;
}

/** Only directory variables explicitly supplied by the owning machine. */
export function setPathEnvironment(values: Record<string, string>): void {
  pathEnvironment = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key.toUpperCase(), slash(value)]),
  );
  pathEnvironmentChanged();
}

/**
 * Record the OS's actual home directory so `~/` references resolve exactly,
 * instead of only being inferred from `cwd`. That inference fails whenever a
 * project lives outside the usual `/Users/<name>` or `/home/<name>` shape -
 * a custom install location, a container, a drive letter this module does
 * not recognise - even though the real home directory is known. Pass
 * `undefined` to clear it, e.g. between tests.
 */
export function setHomeDir(path: string | undefined): void {
  cachedHomeDir = path ? trimSlash(slash(path)) : undefined;
  pathEnvironmentChanged();
}

/**
 * Home directory, recognised the same way `prettyCwd` finds one inside a
 * project path. This module has no direct OS access, so a `~/` reference can
 * only be expanded when the project's own cwd sits under a recognisable home.
 */
function homeDirFromCwd(cwd: string): string | undefined {
  const remoteRoot = /^remote:\/\/[^/]+\//.exec(cwd)?.[0];
  const trimmed = trimSlash(remoteRoot ? `/${cwd.slice(remoteRoot.length)}` : cwd);
  if (trimmed === "~") return undefined;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length >= 2 && (parts[0] === "Users" || parts[0] === "home")) {
    const home = `/${parts[0]}/${parts[1]}`;
    return remoteRoot ? `${remoteRoot}${home.slice(1)}` : home;
  }
  if (parts.length >= 3 && /^[A-Za-z]:$/.test(parts[0]) && parts[1].toLowerCase() === "users") {
    const home = `${parts[0]}/${parts[1]}/${parts[2]}`;
    return remoteRoot ? `${remoteRoot}${home}` : home;
  }
  return undefined;
}

/** Absolute path for a workspace file href, local or on a connected machine. */
export function resolveWorkspacePath(href: string, cwd?: string): string | undefined {
  return parseWorkspaceFileReference(href, cwd, false)?.path;
}

/** Keep source positions while resolving a local Markdown file reference. */
export function resolveWorkspaceFileReference(
  href: string,
  cwd?: string,
): { path: string; navigation?: { line: number; column?: number } } | undefined {
  // A lone separator in prose ("a.png / b.png") names no file; it must not become the root folder.
  const named = href.trim().replace(FILE_LOCATION_SUFFIX, "");
  if (/^[\\/]+$/.test(named)) return undefined;
  return parseWorkspaceFileReference(href, cwd, true);
}

function parseWorkspaceFileReference(href: string, cwd: string | undefined, decodeUrl: boolean) {
  let value = href.trim();
  if (!value) return undefined;

  // Windows extended drive paths are local paths, not network URLs.
  value = value.replace(/^\\\\\?\\([A-Za-z]:\\)/, "$1");
  const variable = /^%([A-Za-z_][A-Za-z0-9_]*(?:\(x86\))?)%(?=[\\/]|$)/i.exec(value);
  if (variable) {
    if (cwd?.startsWith("remote://")) return undefined;
    const directory = pathEnvironment[variable[1].toUpperCase()];
    if (!directory) return undefined;
    value = directory + value.slice(variable[0].length).replace(/\\/g, "/");
  }

  // Strip heading anchors before decoding, keeping encoded '#' in filenames.
  if (decodeUrl) {
    const hash = value.indexOf("#");
    if (hash > 0 && !/^L\d+(?::\d+)?(?:-L?\d+(?::\d+)?)?$/.test(value.slice(hash + 1)))
      value = value.slice(0, hash);
  }
  const location = value.match(FILE_LOCATION_SUFFIX);
  const line = Number(location?.[1] ?? location?.[5]);
  const rawColumn = location?.[2] ?? location?.[6];
  const column = rawColumn ? Number(rawColumn) : undefined;
  const navigation =
    Number.isSafeInteger(line) && line > 0
      ? { line, ...(column && Number.isSafeInteger(column) ? { column } : {}) }
      : undefined;
  if (location) value = value.slice(0, location.index);

  const fileUrl = /^file:/i.test(value);
  if (fileUrl) {
    try {
      const url = new URL(value);
      // Network authorities must never become project-relative directories.
      // URL canonicalization treats localhost as the empty local authority.
      if (url.hostname && url.hostname.toLowerCase() !== "localhost") return undefined;
      value = url.pathname;
    } catch {
      return undefined;
    }
  }
  if (decodeUrl || fileUrl) {
    try {
      value = decodeURIComponent(value);
    } catch {
      // A literal percent sign is valid in a local filename.
    }
  }

  value = slash(value);
  const remoteRoot = cwd ? /^remote:\/\/[^/]+\//.exec(cwd)?.[0] : undefined;
  if (remoteRoot && value.startsWith(remoteRoot)) return { path: value, navigation };
  // File URLs can also decode to UNC paths. Windows accepts mixed separators.
  if ((decodeUrl || fileUrl) && /^[\\/]{2}/.test(value)) return undefined;
  // A provider-relative `~/` reference means the user's home directory, not a
  // path relative to the project's cwd. Expand it to an absolute path up
  // front when a home directory can be recognised, so it flows through the
  // same absolute-path handling below instead of being joined onto cwd.
  if (value === "~" || value.startsWith("~/")) {
    const home = remoteRoot
      ? homeDirFromCwd(cwd!)
      : (cachedHomeDir ?? (cwd ? homeDirFromCwd(cwd) : undefined));
    // Without a recognisable home, joining "~/..." onto cwd like an ordinary
    // relative path would silently produce a nonsense location instead of
    // the file the reference actually means.
    if (!home) return undefined;
    value = value === "~" ? home : joinPath(home, value.slice(2));
  }
  if (remoteRoot && value.startsWith(remoteRoot)) return { path: value, navigation };
  // A bare filename's :line[:column] suffix must be removed before this check.
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[A-Za-z]:\//.test(value)) return undefined;
  if (
    !value ||
    value === "." ||
    value.startsWith("#") ||
    value.startsWith("?") ||
    value.includes("://")
  ) {
    return undefined;
  }
  if (!looksLikeFilePath(value)) return undefined;

  // Git Bash / MSYS2 on Windows emits `/c/Users/...` or `/g/Projects/...`. Normalize it to a
  // Windows drive path only when the owning workspace (local or remote) is Windows.
  if (isWindowsWorkspacePath(cwd)) {
    const msys = MSYS_DRIVE_PATH.exec(value);
    if (msys) value = `${msys[1].toUpperCase()}:/${msys[2]}`;
  }
  // A path in the other operating system's form cannot live on the cwd's machine: leave it
  // unprefixed so cross-machine resolution can route it to a machine of that system.
  const remoteWindows = remoteRoot ? hostWindowsPath(cwd!) : undefined;
  if (remoteWindows === false && /^\/?[A-Za-z]:\//.test(value))
    return { path: value.replace(/^\//, ""), navigation };
  if (
    remoteWindows === true &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/^\/[A-Za-z]:\//.test(value)
  )
    return { path: value, navigation };
  if (/^[A-Za-z]:\//.test(value))
    return { path: remoteRoot ? `${remoteRoot}${value}` : value, navigation };
  if (remoteRoot && value.startsWith("//"))
    return { path: `${remoteRoot}${value.slice(1)}`, navigation };
  if (value.startsWith("/")) {
    return {
      path: remoteRoot
        ? `${remoteRoot}${value.replace(/^\/+/, "")}`
        : /^\/[A-Za-z]:\//.test(value)
          ? value.slice(1)
          : value,
      navigation,
    };
  }
  if (!cwd || cwd === "~") return undefined;
  return { path: joinPath(cwd, value), navigation };
}

export function isExtensionlessFileName(value: string): boolean {
  return /^(dockerfile|makefile|gemfile|license)$/i.test(value);
}

export function looksLikeFilePath(value: string): boolean {
  if (isEmailAddress(value) || isBareWebUrl(value)) return false;
  if (value.startsWith("/") || /^[A-Za-z]:\//.test(value)) return true;
  if (value.includes("/")) return true;
  return isExtensionlessFileName(value) || /\.[A-Za-z][A-Za-z0-9+]{0,11}$/.test(value);
}

/** Bare addresses in agent prose are not workspace file references. */
export function isEmailAddress(value: string): boolean {
  return /^[^\s@/\\:]+@[^\s@/\\:]+\.[^\s@/\\:]+$/u.test(value.trim());
}

/**
 * A path as its own computer shows it. `remote://` is this app's address for a connected machine's
 * folder and is never shown.
 */
export function readablePath(path: string): string {
  const remote = /^remote:\/\/[^/]+\/(.*)$/.exec(slash(path));
  if (!remote) return prettyCwd(path);
  const rest = remote[1];
  return prettyCwd(rest === "~" || windowsPath(rest) ? rest : `/${rest}`);
}

export function prettyParent(path: string): string {
  return readablePath(parentPath(path));
}

/** Strip a file-URI leading slash before a Windows drive letter (`/G:/...` -> `G:/...`). */
function stripLeadingDriveSlash(path: string): string {
  const remote = /^(remote:\/\/[^/]+\/)(.*)$/.exec(path);
  if (remote) return remote[1] + remote[2].replace(/^\/([A-Za-z]:[\\/])/, "$1");
  return path.replace(/^\/([A-Za-z]:[\\/])/, "$1");
}

/** Path relative to cwd when it lives under the project, otherwise unchanged. */
export function displayPath(path: string, cwd?: string): string {
  const normalized = trimSlash(stripLeadingDriveSlash(path));
  const base = cwd ? trimSlash(stripLeadingDriveSlash(cwd)) : undefined;
  if (base && base !== "~") {
    if (pathKey(normalized) === pathKey(base)) {
      return normalized.split("/").filter(Boolean).pop() || normalized;
    }
    const relative = relativeAfterBase(normalized, base);
    if (relative !== undefined) return relative;
  }
  return normalized;
}

/** Folder name for tab labels — `~` when the cwd is home. */
export function projectName(cwd: string): string {
  if (!cwd || prettyCwd(cwd) === "~") return "~";
  const trimmed = trimSlash(cwd);
  if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

/**
 * Identity for a project's saved appearance and data. Folder names repeat across
 * checkouts (`cortex/agentbase` and `cortex-finance/agentbase`), so the whole
 * path is the key — `projectName` is for display only.
 */
export function projectKey(cwd: string): string {
  return pathKey(cwd);
}

/** Directory label of a Git project-relative slash-separated path. */
export function relativeDirname(relative: string): string {
  const i = relative.lastIndexOf("/");
  return i > 0 ? relative.slice(0, i) : "";
}

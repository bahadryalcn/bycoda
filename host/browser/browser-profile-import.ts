import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { HostDomainRefusalError } from "../domains/context";
import type { BrowserKey, BrowserSource } from "./browser-profile-sources";

export const MAX_IMPORT_COOKIES = 500;
/** Playwright defaults that replace the OS key store a real profile's cookies are encrypted with. */
export const KEYCHAIN_OVERRIDES = ["--use-mock-keychain", "--password-store=basic"];
export const MAX_IMPORT_ORIGINS = 100;
const MAX_IMPORT_LOCAL_STORAGE = 500;

export type ImportedCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Unix seconds, or -1 for a session cookie. */
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
  partitionKey?: string;
};
export type ImportedState = {
  cookies: ImportedCookie[];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
};
type RawCookie = Record<
  | "name"
  | "value"
  | "domain"
  | "path"
  | "expires"
  | "httpOnly"
  | "secure"
  | "sameSite"
  | "partitionKey",
  unknown
>;
export type RawBrowserState = {
  cookies: Partial<RawCookie>[];
  origins?: { origin?: unknown; localStorage?: { name?: unknown; value?: unknown }[] }[];
};
type PersistentContext = { storageState(): Promise<RawBrowserState>; close(): Promise<void> };
export type ProfileSignInBrowser = {
  newContext(options: { acceptDownloads: false }): Promise<{
    newPage(): Promise<unknown>;
    pages(): unknown[];
    storageState(): Promise<RawBrowserState>;
  }>;
  isConnected(): boolean;
  close(): Promise<void>;
};
export type PlaywrightLauncher = () => Promise<{
  chromium: {
    launch?(options: { headless: false; timeout: number }): Promise<ProfileSignInBrowser>;
    launchPersistentContext(
      userDataDir: string,
      options: {
        executablePath?: string;
        headless: boolean;
        timeout: number;
        args: string[];
        ignoreDefaultArgs: string[];
      },
    ): Promise<PersistentContext>;
  };
}>;

/** Raised for failures the owner can fix; its message is safe to show. */
export class BrowserImportError extends HostDomainRefusalError {
  constructor(
    message: string,
    code:
      | "BROWSER_PROFILE_UNAVAILABLE"
      | "BROWSER_PROFILE_IMPORT_UNSUPPORTED" = "BROWSER_PROFILE_UNAVAILABLE",
  ) {
    super(code, "validation", false, message);
  }
}

/**
 * Where the browser-readable copy of a profile is staged. A snap-confined browser sees a private
 * `/tmp`, so its copy goes under `~/snap/<name>/common`, which the snap can read and write.
 */
export function importStagingRoot(
  source: Pick<BrowserSource, "executable" | "userDataDir">,
  home: string,
  temporary: string,
): string {
  const name =
    /(?:^|[\\/])snap[\\/]([^\\/]+)[\\/]/.exec(source.userDataDir)?.[1] ??
    /^[\\/]snap[\\/]bin[\\/]([^\\/]+)$/.exec(source.executable ?? "")?.[1];
  return name && name !== "bin" ? join(home, "snap", name, "common") : temporary;
}

function sameSite(value: unknown): ImportedCookie["sameSite"] {
  return value === "Strict" || value === "Lax" ? value : "None";
}

/**
 * Maps browser cookies and local storage into the stored profile shape within its limits:
 * drops expired and malformed entries and keeps secure/HTTP-only (sign-in) cookies first, then
 * the longest-lived ones.
 * shortcut: no per-cookie recency is available from Playwright; upgrade if a recency signal is exposed.
 */
export function limitImportedState(raw: RawBrowserState, nowSeconds: number): ImportedState {
  const seen = new Set<string>();
  const cookies: ImportedCookie[] = [];
  for (const cookie of raw.cookies) {
    const { name, value, domain, path } = cookie;
    if (
      typeof name !== "string" ||
      typeof value !== "string" ||
      typeof domain !== "string" ||
      !domain ||
      typeof path !== "string" ||
      !path.startsWith("/")
    )
      continue;
    const expires =
      typeof cookie.expires === "number" && Number.isFinite(cookie.expires) ? cookie.expires : -1;
    if (expires !== -1 && expires <= nowSeconds) continue;
    const partitionKey = typeof cookie.partitionKey === "string" ? cookie.partitionKey : undefined;
    const key = JSON.stringify([domain, path, name, partitionKey]);
    if (seen.has(key)) continue;
    seen.add(key);
    cookies.push({
      name,
      value,
      domain,
      path,
      expires,
      httpOnly: cookie.httpOnly === true,
      secure: cookie.secure === true,
      sameSite: sameSite(cookie.sameSite),
      ...(partitionKey ? { partitionKey } : {}),
    });
  }
  const rank = (cookie: ImportedCookie) => Number(cookie.secure || cookie.httpOnly);
  cookies.sort(
    (left, right) =>
      rank(right) - rank(left) ||
      (right.expires === -1 ? Infinity : right.expires) -
        (left.expires === -1 ? Infinity : left.expires),
  );
  const origins: ImportedState["origins"] = [];
  for (const entry of raw.origins ?? []) {
    const url = typeof entry.origin === "string" ? URL.parse(entry.origin) : null;
    if (!url || !["http:", "https:"].includes(url.protocol) || entry.origin !== url.origin)
      continue;
    const localStorage = (entry.localStorage ?? [])
      .flatMap(({ name, value }) =>
        typeof name === "string" && typeof value === "string" ? [{ name, value }] : [],
      )
      .slice(0, MAX_IMPORT_LOCAL_STORAGE);
    if (localStorage.length) origins.push({ origin: url.origin, localStorage });
    if (origins.length >= MAX_IMPORT_ORIGINS) break;
  }
  return { cookies: cookies.slice(0, MAX_IMPORT_COOKIES), origins };
}

/** Firefox `moz_cookies.sameSite`: 0 none, 1 lax, 2 strict. */
const FIREFOX_SAME_SITE = ["None", "Lax", "Strict"] as const;

export function firefoxRowsToCookies(rows: Record<string, unknown>[]): RawBrowserState["cookies"] {
  return rows.map((row) => {
    const expiry = Number(row.expiry);
    return {
      name: row.name,
      value: row.value,
      domain: row.host,
      path: row.path,
      // Older profiles stored milliseconds.
      expires: expiry > 1e11 ? Math.floor(expiry / 1000) : expiry,
      httpOnly: Number(row.isHttpOnly) === 1,
      secure: Number(row.isSecure) === 1,
      sameSite: FIREFOX_SAME_SITE[Number(row.sameSite)] ?? "None",
    };
  });
}

/** A file another process holds open reads as busy; a missing one is skipped. */
async function copyIfPresent(from: string, to: string, browserName: string) {
  try {
    await copyFile(from, to);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES")
      throw new HostDomainRefusalError(
        "BROWSER_PROFILE_LOCKED",
        "conflict",
        true,
        `${browserName} is using its profile. Close ${browserName} completely, then try again.`,
        { cause: error },
      );
    throw error;
  }
}

export type DevToolsCookieReader = (
  endpoint: string,
  browserName: string,
) => Promise<RawBrowserState | undefined>;

const DEVTOOLS_PORT_MAX_BYTES = 1024;
const DEVTOOLS_IMPORT_TIMEOUT_MS = 25_000;

/** Internal page where a Chromium browser lets the owner enable local remote debugging. */
export function browserRemoteDebuggingUrl(browser: BrowserKey): string | undefined {
  switch (browser) {
    case "chrome":
    case "chromium":
    case "helium":
      return "chrome://inspect/#remote-debugging";
    case "edge":
      return "edge://inspect/#remote-debugging";
    case "brave":
      return "brave://inspect/#remote-debugging";
    case "vivaldi":
      return "vivaldi://inspect/#remote-debugging";
    case "opera":
    case "opera-gx":
      return "opera://inspect/#remote-debugging";
    default:
      return undefined;
  }
}

/** Reads `DevToolsActivePort` from a Chromium user-data dir; returns undefined if absent or invalid. */
export async function readDevToolsEndpoint(userDataDir: string): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(join(userDataDir, "DevToolsActivePort"), "r");
    const buffer = Buffer.alloc(DEVTOOLS_PORT_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > DEVTOOLS_PORT_MAX_BYTES) return undefined;
    const [port, path, ...extra] = buffer
      .subarray(0, bytesRead)
      .toString("ascii")
      .trim()
      .split(/\r?\n/);
    if (
      !/^\d{1,5}$/.test(port ?? "") ||
      Number(port) < 1 ||
      Number(port) > 65535 ||
      !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(path ?? "") ||
      extra.length
    )
      return undefined;
    return `ws://127.0.0.1:${Number(port)}${path}`;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

export function cdpCookiesToRaw(cookies: Record<string, unknown>[]): RawBrowserState["cookies"] {
  return cookies.map((cookie) => {
    const partition = cookie.partitionKey;
    const partitionKey =
      typeof partition === "string"
        ? partition
        : typeof partition === "object" &&
            partition !== null &&
            typeof (partition as { topLevelSite?: unknown }).topLevelSite === "string"
          ? (partition as { topLevelSite: string }).topLevelSite
          : undefined;
    return {
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path,
      expires: cookie.session === true ? -1 : cookie.expires,
      httpOnly: cookie.httpOnly === true,
      secure: cookie.secure === true,
      sameSite: cookie.sameSite,
      ...(partitionKey ? { partitionKey } : {}),
    };
  });
}

/**
 * Reads cookies from a running Chromium browser that has owner-enabled remote debugging.
 * Returns undefined when the endpoint is unreachable (e.g. a stale `DevToolsActivePort` file).
 */
export async function readLiveChromiumCookies(
  endpoint: string,
  browserName: string,
  timeoutMs = DEVTOOLS_IMPORT_TIMEOUT_MS,
): Promise<RawBrowserState | undefined> {
  const socket = new WebSocket(endpoint);
  let opened = false;
  try {
    const connected = await new Promise<"open" | "unreachable" | "timeout">((resolve) => {
      const timer = setTimeout(() => {
        try {
          socket.close();
        } catch {}
        resolve("timeout");
      }, timeoutMs);
      timer.unref();
      socket.addEventListener(
        "open",
        () => {
          opened = true;
          clearTimeout(timer);
          resolve("open");
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          resolve("unreachable");
        },
        { once: true },
      );
      socket.addEventListener(
        "close",
        () => {
          clearTimeout(timer);
          resolve("unreachable");
        },
        { once: true },
      );
    });
    if (connected === "unreachable") return undefined;
    if (connected === "timeout")
      throw new BrowserImportError(
        `Approve the remote debugging prompt in ${browserName}, then try again.`,
      );
    const cookies = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new BrowserImportError(
            `Approve the remote debugging prompt in ${browserName}, then try again.`,
          ),
        );
      }, timeoutMs);
      timer.unref();
      const finish = (outcome: () => void) => {
        clearTimeout(timer);
        outcome();
      };
      socket.addEventListener("message", (event) => {
        try {
          const text =
            typeof event.data === "string"
              ? event.data
              : Buffer.from(event.data as ArrayBuffer).toString("utf8");
          const frame = JSON.parse(text) as {
            id?: unknown;
            error?: { message?: unknown };
            result?: { cookies?: unknown };
          };
          if (frame.id !== 1) return;
          if (frame.error) {
            finish(() => reject(new Error(String(frame.error?.message ?? "CDP error"))));
            return;
          }
          const list = Array.isArray(frame.result?.cookies)
            ? (frame.result.cookies as Record<string, unknown>[])
            : [];
          finish(() => resolve(list));
        } catch {
          // Ignore unrelated or malformed frames until the response id arrives.
        }
      });
      socket.addEventListener(
        "close",
        () => finish(() => reject(new Error("Browser debugging connection closed."))),
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => finish(() => reject(new Error("Browser debugging connection failed."))),
        { once: true },
      );
      socket.send(JSON.stringify({ id: 1, method: "Storage.getCookies", params: {} }));
    });
    return { cookies: cdpCookiesToRaw(cookies) };
  } finally {
    if (opened || socket.readyState === WebSocket.CONNECTING) {
      try {
        socket.close();
      } catch {}
    }
  }
}

async function hasAppBoundLocalState(localStatePath: string): Promise<boolean> {
  try {
    const parsed = JSON.parse(await readFile(localStatePath, "utf8")) as {
      os_crypt?: { app_bound_encrypted_key?: unknown };
    };
    return (
      typeof parsed?.os_crypt?.app_bound_encrypted_key === "string" &&
      parsed.os_crypt.app_bound_encrypted_key.length > 0
    );
  } catch {
    return false;
  }
}

function appBoundEncryptionError(source: BrowserSource) {
  const inspectUrl = browserRemoteDebuggingUrl(source.browser);
  const guidance = inspectUrl
    ? `Open ${inspectUrl} in ${source.browserName}, enable remote debugging, keep ${source.browserName} open, and try again.`
    : "It cannot be imported automatically.";
  return new BrowserImportError(
    `${source.browserName} protects this profile's cookies with app-bound encryption. ${guidance}`,
    "BROWSER_PROFILE_IMPORT_UNSUPPORTED",
  );
}

/** Checks live cookies on the snapshot. Chrome timestamps use microseconds since 1601. */
function hasAppBoundCookies(profile: string, nowSeconds: number) {
  for (const file of ["Network/Cookies", "Cookies"]) {
    const path = join(profile, file);
    if (!existsSync(path)) continue;
    try {
      const sqlite = new DatabaseSync(path, { readOnly: true });
      try {
        const row = sqlite
          .prepare(
            `SELECT 1 FROM cookies WHERE substr(encrypted_value, 1, 3) = x'763230'
             AND (expires_utc = 0 OR expires_utc > ?) LIMIT 1`,
          )
          .get(Math.trunc((nowSeconds + 11_644_473_600) * 1_000_000));
        return row !== undefined;
      } finally {
        sqlite.close();
      }
    } catch {
      return false;
    }
  }
  return false;
}

async function importChromium(
  source: BrowserSource,
  nowSeconds: number,
  load?: PlaywrightLauncher,
  readDevTools: DevToolsCookieReader = readLiveChromiumCookies,
) {
  if (!source.executable) throw new BrowserImportError(`${source.browserName} was not found.`);
  // When the owner enabled remote debugging in the running browser, read decrypted cookies directly
  // over local CDP so app-bound encryption and profile file locks do not block the import.
  const endpoint = await readDevToolsEndpoint(source.userDataDir);
  if (endpoint) {
    const live = await readDevTools(endpoint, source.browserName);
    if (live) return live;
  }
  const staging = importStagingRoot(source, homedir(), tmpdir());
  await mkdir(staging, { recursive: true });
  const temp = await mkdtemp(join(staging, "bycoda-browser-import-"));
  try {
    // A separate profile lets the installed browser read cookies backed by the OS key store.
    const localStateCopy = join(temp, "Local State");
    if (
      !(await copyIfPresent(
        join(source.userDataDir, "Local State"),
        localStateCopy,
        source.browserName,
      ))
    )
      throw new BrowserImportError(`${source.browserName} profile data could not be found.`);
    const profile = join(temp, source.profileDir);
    await mkdir(join(profile, "Network"), { recursive: true });
    let cookies = false;
    try {
      for (const file of [
        "Preferences",
        "Network/Cookies",
        "Network/Cookies-journal",
        "Network/Cookies-wal",
        "Network/Cookies-shm",
        "Cookies",
        "Cookies-journal",
        "Cookies-wal",
        "Cookies-shm",
      ]) {
        const copied = await copyIfPresent(
          join(source.userDataDir, source.profileDir, file),
          join(profile, file),
          source.browserName,
        );
        if (copied && file.endsWith("Cookies")) cookies = true;
      }
    } catch (error) {
      // If the browser is open AND uses app-bound encryption, closing it will still fail offline;
      // guide the owner to remote debugging right away instead of a dead-end close/retry loop.
      if (
        error instanceof HostDomainRefusalError &&
        error.code === "BROWSER_PROFILE_LOCKED" &&
        (await hasAppBoundLocalState(localStateCopy))
      )
        throw appBoundEncryptionError(source);
      throw error;
    }
    if (!cookies) return { cookies: [], origins: [] };
    if (hasAppBoundCookies(profile, nowSeconds)) throw appBoundEncryptionError(source);
    if (!load) throw new BrowserImportError("The browser runtime is unavailable.");
    const { chromium } = await load();
    const context = await chromium.launchPersistentContext(temp, {
      executablePath: source.executable,
      headless: true,
      timeout: 15_000,
      args: source.profileDir ? [`--profile-directory=${source.profileDir}`] : [],
      // The cookie key lives in the macOS Keychain or the Linux secret service; Playwright's mock
      // keychain and basic password store would hide it and the browser would drop every cookie.
      ignoreDefaultArgs: KEYCHAIN_OVERRIDES,
    });
    try {
      return await withTimeout(context.storageState(), 8000, "Read browser profile");
    } finally {
      await withTimeout(context.close(), 5000, "Close temporary browser").catch(() => undefined);
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(
      () => undefined,
    );
  }
}

async function importFirefox(source: BrowserSource): Promise<RawBrowserState> {
  const temp = await mkdtemp(join(tmpdir(), "bycoda-browser-import-"));
  try {
    const database = join(temp, "cookies.sqlite");
    if (
      !(await copyIfPresent(
        join(source.userDataDir, "cookies.sqlite"),
        database,
        source.browserName,
      ))
    )
      return { cookies: [] };
    for (const suffix of ["-wal", "-shm"])
      await copyIfPresent(
        join(source.userDataDir, `cookies.sqlite${suffix}`),
        `${database}${suffix}`,
        source.browserName,
      );
    const sqlite = new DatabaseSync(database);
    try {
      // Containers and partitioned cookies carry origin attributes and do not apply to a plain context.
      const rows = sqlite
        .prepare(
          `SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies
           WHERE originAttributes = '' ORDER BY lastAccessed DESC LIMIT 5000`,
        )
        .all() as Record<string, unknown>[];
      return { cookies: firefoxRowsToCookies(rows) };
    } finally {
      sqlite.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(
      () => undefined,
    );
  }
}

/** Reads a detected browser profile's sign-in state in the stored profile shape. */
export async function importBrowserState(
  source: BrowserSource,
  load?: PlaywrightLauncher,
  nowSeconds = Date.now() / 1000,
  readDevTools?: DevToolsCookieReader,
) {
  const raw =
    source.family === "firefox"
      ? await importFirefox(source)
      : await importChromium(source, nowSeconds, load, readDevTools);
  const state = limitImportedState(raw, nowSeconds);
  if (!state.cookies.length)
    throw new BrowserImportError(`${source.browserName} returned no transferable cookies.`);
  return state;
}

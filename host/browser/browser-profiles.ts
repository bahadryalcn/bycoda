import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { HostDomainRefusalError } from "../domains/context";
import { join } from "node:path";
import { z } from "zod";
import { isBrowserDevelopmentAddress } from "../../src/shared/lib/browserProfile";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import { RECORDING_FPS_OPTIONS } from "./browser-recording";
import {
  browserRemoteDebuggingUrl,
  importBrowserState,
  limitImportedState,
  type PlaywrightLauncher,
  type ProfileSignInBrowser,
} from "./browser-profile-import";
import { detectBrowserSources, publicSource, type BrowserSource } from "./browser-profile-sources";

const MAX_PROFILES = 12;

/** Wait for launch only. The owner keeps control of the visible browser. */
function openSettingsPage(executable: string, url: string) {
  return withTimeout(
    new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    }),
    5000,
    "Open browser settings",
  );
}
const isRecordingFps = (value: unknown): value is number =>
  RECORDING_FPS_OPTIONS.some((option) => option === value);
/** Frame rates the owner can pick for the live Browser panel stream. */
export const LIVE_FPS_OPTIONS = [10, 15, 30, 60] as const;
const isLiveFps = (value: unknown): value is number =>
  LIVE_FPS_OPTIONS.some((option) => option === value);
const MAX_IMPORT_BYTES = 256 * 1024;
const SIGN_IN_LIFETIME_MS = 10 * 60_000;
type ProfileSignIn = {
  id: string;
  name: string;
  timer: ReturnType<typeof setTimeout>;
  browser?: ProfileSignInBrowser;
  context?: Awaited<ReturnType<ProfileSignInBrowser["newContext"]>>;
  saving?: boolean;
};
type PersistentSignInPage = {
  goto?(url: string, options?: { timeout?: number; waitUntil?: string }): Promise<unknown>;
};
type PersistentSignInContext = {
  pages?(): PersistentSignInPage[];
  newPage?(): Promise<PersistentSignInPage>;
  storageState(): Promise<unknown>;
  close(): Promise<void>;
};
type PersistentProfileSignIn = {
  id: string;
  name: string;
  dir: string;
  timer: ReturnType<typeof setTimeout>;
  context?: PersistentSignInContext;
  saving?: boolean;
};
const stateSchema = z.object({
  cookies: z
    .array(
      z.object({
        name: z.string(),
        value: z.string(),
        domain: z.string().min(1),
        path: z.string().startsWith("/"),
        expires: z.number().finite(),
        httpOnly: z.boolean(),
        secure: z.boolean(),
        sameSite: z.enum(["Strict", "Lax", "None"]),
        partitionKey: z.string().optional(),
      }),
    )
    .max(500),
  origins: z
    .array(
      z.object({
        origin: z.string().refine((value) => {
          const url = URL.parse(value);
          return url !== null && ["http:", "https:"].includes(url.protocol) && value === url.origin;
        }),
        localStorage: z.array(z.object({ name: z.string(), value: z.string() })).max(500),
      }),
    )
    .max(100),
});
export type BrowserProfileStorage = z.infer<typeof stateSchema>;
const profileKindSchema = z.enum(["snapshot", "persistent"]);
export type BrowserProfileKind = z.infer<typeof profileKindSchema>;
const EMPTY_STORAGE: BrowserProfileStorage = { cookies: [], origins: [] };
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{C}]+$/u);
const profileSchema = z.object({
  id: z.string().uuid(),
  name: nameSchema,
  kind: profileKindSchema.default("snapshot"),
  agents: z.boolean(),
  storage: stateSchema.optional().default(() => ({ cookies: [], origins: [] })),
});
const settingsSchema = z.object({
  agentAccess: z.boolean(),
  claudeChrome: z.boolean(),
  // Owner switch for browser.evaluate; off until the owner turns it on.
  agentScripts: z.boolean().default(false),
  // Owner switch for browser downloads; on by default unless disabled.
  browserDownloads: z.boolean().default(true),
  autoShow: z.boolean().default(true),
  // A stored rate outside the offered set reads as the default.
  recordingFps: z.number().refine(isRecordingFps).default(10).catch(10),
  liveFps: z.number().refine(isLiveFps).default(60).catch(60),
  defaultProfileId: z.string().uuid().nullable(),
  developmentProfileId: z.string().uuid().nullable().default(null),
  profiles: z.array(profileSchema).max(MAX_PROFILES),
});
type Settings = z.infer<typeof settingsSchema>;
const initial: Settings = {
  agentAccess: true,
  claudeChrome: false,
  agentScripts: false,
  browserDownloads: true,
  autoShow: true,
  recordingFps: 10,
  liveFps: 60,
  defaultProfileId: null,
  developmentProfileId: null,
  profiles: [],
};
type StoredProfile = Settings["profiles"][number];
const keyOf = (name: string) => name.normalize("NFKC").toLowerCase();
/** "Chrome – Personal": the short browser name and the profile's own name, without control characters. */
export function importedName({
  browserName,
  profileName,
}: Pick<BrowserSource, "browserName" | "profileName">) {
  const browser = browserName.replace(/^(Google|Microsoft|Mozilla) /, "");
  const profile = profileName.replace(/\p{C}/gu, "").trim();
  // The stored name is limited in UTF-16 units; a cut must not leave half a surrogate pair,
  // which the settings schema rejects when the file is read again.
  return truncateCodeUnits(
    `${browser}${profile && profile !== browser ? ` – ${profile}` : ""}`,
    60,
  ).trim();
}
const summary = ({ id, name, kind, agents }: StoredProfile) => ({ id, name, kind, agents });

function parseOptionalHttpsUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("Persistent sign-in URL must be a valid https: address without credentials.");
  }
  return parsed.href;
}

export class BrowserProfiles {
  private readonly directory: string;
  private readonly file: string;
  private pending: Promise<unknown> = Promise.resolve();
  private current?: Promise<Settings>;
  private signIn?: ProfileSignIn;
  private persistentSignIn?: PersistentProfileSignIn;

  constructor(
    directory: string,
    private readonly browserImport: {
      detect?: typeof detectBrowserSources;
      openSettings?: typeof openSettingsPage;
      load?: PlaywrightLauncher;
      loadSignIn?: PlaywrightLauncher;
    } = {},
  ) {
    this.directory = directory;
    this.file = join(directory, "browser-profiles.json");
  }

  /** Directory storing on-disk Chromium user data for a persistent profile. */
  persistentDir(id: string): string {
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      throw new Error("Invalid browser profile identifier.");
    }
    return join(this.directory, "persistent-profiles", id);
  }

  /** Default Host directory for controlled browser downloads. */
  downloadsDir(): string {
    return join(this.directory, "browser-downloads");
  }

  private read() {
    return (this.current ??= readStateFile(
      this.file,
      (raw) => settingsSchema.parse(JSON.parse(raw)),
      { quarantine: false },
    )
      .then((result) => {
        if (result.status === "corrupt")
          throw new Error("Browser profile settings could not be read.");
        return result.value ?? initial;
      })
      .catch((error: unknown) => {
        this.current = undefined;
        throw error;
      }));
  }

  private change(edit: (current: Settings) => Settings) {
    const changed = this.pending.then(async () => {
      const next = edit(await this.read());
      await writeFileAtomic(this.file, JSON.stringify(next));
      this.current = Promise.resolve(next);
      return this.describe(next);
    });
    this.pending = changed.catch(() => undefined);
    return changed;
  }

  private describe(settings: Settings) {
    return {
      agentAccess: settings.agentAccess,
      claudeChrome: settings.claudeChrome,
      agentScripts: settings.agentScripts,
      browserDownloads: settings.browserDownloads,
      autoShow: settings.autoShow,
      recordingFps: settings.recordingFps,
      liveFps: settings.liveFps,
      localSignIn: !!this.browserImport.loadSignIn,
      defaultProfileId: settings.defaultProfileId,
      developmentProfileId: settings.developmentProfileId,
      profiles: settings.profiles.map(summary),
    };
  }

  async list() {
    return this.describe(await this.read());
  }

  async liveFrameRate() {
    return (await this.read()).liveFps;
  }

  /** Whether the owner allows agents to run page scripts (browser.evaluate). */
  async agentScriptsEnabled() {
    return (await this.read()).agentScripts;
  }

  /** Whether browser downloads are enabled (on by default unless disabled by the owner). */
  async browserDownloadsEnabled(): Promise<boolean> {
    return (await this.read()).browserDownloads;
  }

  /** Look up a stored profile by id, including its persistent user-data directory when applicable. */
  async getProfileById(id: string): Promise<
    | {
        id: string;
        name: string;
        kind: BrowserProfileKind;
        agents: boolean;
        storage: BrowserProfileStorage;
        persistentDir?: string;
      }
    | undefined
  > {
    if (typeof id !== "string" || !id) return undefined;
    const settings = await this.read();
    const profile = settings.profiles.find((entry) => entry.id === id);
    if (!profile) return undefined;
    return {
      id: profile.id,
      name: profile.name,
      kind: profile.kind,
      agents: profile.agents,
      storage: profile.storage,
      ...(profile.kind === "persistent" ? { persistentDir: this.persistentDir(profile.id) } : {}),
    };
  }

  /** Installed browsers whose profiles can be imported, the OS default browser first. */
  async sources() {
    const { defaultBrowser, sources } = await (this.browserImport.detect ?? detectBrowserSources)();
    return { defaultBrowser, sources: sources.map(publicSource) };
  }

  private async detectedSource(value: unknown) {
    const { sourceId } = z.object({ sourceId: z.string().max(120) }).parse(value);
    const { sources } = await (this.browserImport.detect ?? detectBrowserSources)();
    const source = sources.find(({ id }) => id === sourceId);
    if (!source)
      throw new HostDomainRefusalError(
        "BROWSER_PROFILE_UNAVAILABLE",
        "conflict",
        false,
        "This browser profile is no longer available.",
      );
    return source;
  }

  /** Only a fixed internal page in the locally detected browser. No launch flags or permissions. */
  async openProfileSettings(value: unknown) {
    const source = await this.detectedSource(value);
    const url = browserRemoteDebuggingUrl(source.browser);
    if (!url || !source.executable) throw new Error("Browser settings unavailable.");
    await (this.browserImport.openSettings ?? openSettingsPage)(source.executable, url);
  }

  private async importBrowser(value: unknown) {
    const source = await this.detectedSource(value);
    if ((await this.read()).profiles.length >= MAX_PROFILES)
      throw new HostDomainRefusalError(
        "BROWSER_PROFILE_LIMIT",
        "conflict",
        false,
        "Browser profile limit reached.",
      );
    const storage = stateSchema.parse(await importBrowserState(source, this.browserImport.load));
    return this.addProfile(importedName(source), storage, true);
  }

  /** An owner can sign in inside a fresh, visible browser without exposing it to a conversation. */
  async startSignIn(value: unknown) {
    const { name } = z.object({ name: nameSchema }).parse(value);
    if (this.signIn || this.persistentSignIn) throw new Error("A browser sign-in is already open.");
    const id = randomUUID();
    const timer = setTimeout(() => {
      void this.cancelSignIn(id).catch(() => undefined);
    }, SIGN_IN_LIFETIME_MS).unref();
    const attempt: ProfileSignIn = { id, name, timer };
    this.signIn = attempt;
    try {
      if ((await this.read()).profiles.length >= MAX_PROFILES)
        throw new HostDomainRefusalError(
          "BROWSER_PROFILE_LIMIT",
          "conflict",
          false,
          "Browser profile limit reached.",
        );
      const runtime = await this.browserImport.loadSignIn?.();
      if (!runtime?.chromium.launch) throw new Error("The browser runtime is unavailable.");
      const browser = await runtime.chromium.launch({ headless: false, timeout: 15_000 });
      if (this.signIn !== attempt) {
        await withTimeout(browser.close(), 5000, "Close sign-in browser");
        throw new Error("Browser sign-in was cancelled.");
      }
      attempt.browser = browser;
      const context = await withTimeout(
        browser.newContext({ acceptDownloads: false }),
        5000,
        "Open sign-in context",
      );
      await withTimeout(context.newPage(), 5000, "Open sign-in page");
      if (this.signIn !== attempt) throw new Error("Browser sign-in was cancelled.");
      attempt.context = context;
      return { signInId: id };
    } catch (error) {
      await this.cancelSignIn(id);
      throw error;
    }
  }

  async finishSignIn(id: unknown) {
    const attempt = this.signIn;
    if (!attempt?.context || attempt.id !== id)
      throw new Error("Browser sign-in is no longer open.");
    if (!attempt.browser?.isConnected() || !attempt.context.pages().length) {
      await this.cancelSignIn(id);
      throw new Error("Browser sign-in is no longer open.");
    }
    if (attempt.saving) throw new Error("Browser sign-in is already being saved.");
    attempt.saving = true;
    try {
      const raw = await withTimeout(attempt.context.storageState(), 8000, "Read browser sign-in");
      if (this.signIn !== attempt) throw new Error("Browser sign-in is no longer open.");
      const storage = stateSchema.parse(limitImportedState(raw, Date.now() / 1000));
      if (!storage.cookies.length && !storage.origins.length)
        throw new Error("The browser has no sign-in data to save.");
      const result = await this.addProfile(attempt.name, storage, true);
      await this.cancelSignIn(id);
      return result;
    } finally {
      attempt.saving = false;
    }
  }

  async cancelSignIn(id: unknown) {
    const attempt = this.signIn;
    if (!attempt || attempt.id !== id) return;
    this.signIn = undefined;
    clearTimeout(attempt.timer);
    if (attempt.browser)
      await withTimeout(attempt.browser.close(), 5000, "Close sign-in browser").catch(
        () => undefined,
      );
  }

  /** Opens a visible persistent Chromium context so the owner can sign into a reusable on-disk profile. */
  async startPersistentSignIn(value: unknown) {
    const parsed = z
      .object({
        name: nameSchema,
        url: z.string().trim().max(2048).optional(),
      })
      .parse(value);
    const targetUrl = parseOptionalHttpsUrl(parsed.url);
    if (this.signIn || this.persistentSignIn) throw new Error("A browser sign-in is already open.");
    const id = randomUUID();
    const dir = this.persistentDir(id);
    const timer = setTimeout(() => {
      void this.cancelPersistentSignIn(id).catch(() => undefined);
    }, SIGN_IN_LIFETIME_MS).unref();
    const attempt: PersistentProfileSignIn = { id, name: parsed.name, dir, timer };
    this.persistentSignIn = attempt;
    try {
      if ((await this.read()).profiles.length >= MAX_PROFILES)
        throw new HostDomainRefusalError(
          "BROWSER_PROFILE_LIMIT",
          "conflict",
          false,
          "Browser profile limit reached.",
        );
      const runtime = await (this.browserImport.loadSignIn ?? this.browserImport.load)?.();
      if (!runtime?.chromium.launchPersistentContext)
        throw new Error("The browser runtime is unavailable.");
      await mkdir(dir, { recursive: true });
      const context = (await runtime.chromium.launchPersistentContext(dir, {
        headless: false,
        timeout: 25_000,
        args: [],
        ignoreDefaultArgs: [],
      })) as PersistentSignInContext;
      if (this.persistentSignIn !== attempt) {
        await withTimeout(context.close(), 5000, "Close persistent sign-in browser").catch(
          () => undefined,
        );
        throw new Error("Browser sign-in was cancelled.");
      }
      attempt.context = context;
      const existingPages = context.pages?.() ?? [];
      const page =
        existingPages[0] ??
        (context.newPage
          ? await withTimeout(context.newPage(), 5000, "Open persistent sign-in page")
          : undefined);
      if (targetUrl && page?.goto) {
        await withTimeout(
          page.goto(targetUrl, { timeout: 15_000, waitUntil: "domcontentloaded" }),
          16_000,
          "Navigate persistent sign-in page",
        );
      }
      if (this.persistentSignIn !== attempt) throw new Error("Browser sign-in was cancelled.");
      return { signInId: id };
    } catch (error) {
      await this.cancelPersistentSignIn(id);
      throw error;
    }
  }

  async finishPersistentSignIn(id: unknown) {
    const attempt = this.persistentSignIn;
    if (!attempt?.context || attempt.id !== id)
      throw new Error("Browser sign-in is no longer open.");
    if (attempt.saving) throw new Error("Browser sign-in is already being saved.");
    attempt.saving = true;
    try {
      const context = attempt.context;
      attempt.context = undefined;
      await withTimeout(context.close(), 8000, "Close persistent sign-in browser").catch(
        () => undefined,
      );
      if (this.persistentSignIn !== attempt) throw new Error("Browser sign-in is no longer open.");
      const result = await this.addProfile(attempt.name, EMPTY_STORAGE, true, {
        id: attempt.id,
        kind: "persistent",
        agents: true,
      });
      this.persistentSignIn = undefined;
      clearTimeout(attempt.timer);
      return result;
    } catch (error) {
      await this.cancelPersistentSignIn(id);
      throw error;
    } finally {
      attempt.saving = false;
    }
  }

  async cancelPersistentSignIn(id: unknown) {
    const attempt = this.persistentSignIn;
    if (!attempt || attempt.id !== id) return;
    this.persistentSignIn = undefined;
    clearTimeout(attempt.timer);
    if (attempt.context) {
      await withTimeout(attempt.context.close(), 5000, "Close persistent sign-in browser").catch(
        () => undefined,
      );
    }
    await rm(attempt.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      () => undefined,
    );
  }

  async close() {
    await this.cancelSignIn(this.signIn?.id);
    await this.cancelPersistentSignIn(this.persistentSignIn?.id);
  }

  private addProfile(
    name: string,
    storage: BrowserProfileStorage,
    unique = false,
    options: { id?: string; kind?: BrowserProfileKind; agents?: boolean } = {},
  ) {
    return this.change((settings) => {
      if (settings.profiles.length >= MAX_PROFILES)
        throw new HostDomainRefusalError(
          "BROWSER_PROFILE_LIMIT",
          "conflict",
          false,
          "Browser profile limit reached.",
        );
      const taken = (candidate: string) =>
        keyOf(candidate) === "isolated" ||
        settings.profiles.some((profile) => keyOf(profile.name) === keyOf(candidate));
      let unused = name;
      for (let number = 2; unique && taken(unused); number++) {
        const suffix = ` ${number}`;
        unused = `${truncateCodeUnits(name, 60 - suffix.length).trimEnd()}${suffix}`;
      }
      if (taken(unused)) throw new Error("Choose a unique browser profile name.");
      // Never write a name the next read of the file would reject.
      unused = nameSchema.parse(unused);
      return {
        ...settings,
        profiles: [
          ...settings.profiles,
          {
            id: options.id ?? randomUUID(),
            name: unused,
            kind: options.kind ?? "snapshot",
            storage,
            agents: options.agents ?? false,
          },
        ],
      };
    });
  }

  async chromeEnabled() {
    const settings = await this.read();
    return settings.agentAccess && settings.claudeChrome;
  }

  async agentProfiles() {
    const settings = await this.read();
    if (!settings.agentAccess) throw new Error("The owner turned off agent browser access.");
    return settings.profiles.filter(({ agents }) => agents).map(summary);
  }

  async resolve(selector: unknown, owner: boolean, active?: string, address?: string) {
    const settings = await this.read();
    if (!owner && !settings.agentAccess)
      throw new Error("The owner turned off agent browser access.");
    const automaticOpen = selector === undefined && address !== undefined;
    const configured = automaticOpen
      ? isBrowserDevelopmentAddress(address)
        ? settings.developmentProfileId
        : settings.defaultProfileId
      : undefined;
    const target = selector === undefined ? (active ?? configured) : selector;
    if (target == null || target === "isolated") return undefined;
    if (typeof target !== "string" || target.length > 60)
      throw new Error("Invalid browser profile.");
    const profile = settings.profiles.find(
      ({ id, name }) => id === target || keyOf(name) === keyOf(target.trim()),
    );
    if (profile && (owner || profile.agents)) return profile;
    if (automaticOpen) return undefined;
    throw new HostDomainRefusalError(
      "BROWSER_PROFILE_UNAVAILABLE",
      "conflict",
      false,
      "This browser profile is unavailable or has not been granted to agents.",
    );
  }

  update(action: unknown, value: unknown) {
    if (action === "import") {
      const input = z.object({ name: nameSchema, json: z.string() }).safeParse(value);
      if (!input.success || Buffer.byteLength(input.data.json) > MAX_IMPORT_BYTES)
        throw new Error("Choose a named Playwright browser state JSON file up to 256 KB.");
      const { name, json } = input.data;
      let storage: BrowserProfileStorage;
      try {
        storage = stateSchema.parse(JSON.parse(json));
      } catch {
        throw new Error("Invalid Playwright browser state JSON.");
      }
      return this.addProfile(name, storage);
    }
    if (action === "importBrowser") return this.importBrowser(value);
    if (action === "recordingFps") {
      if (!isRecordingFps(value)) throw new Error("Choose a recording frame rate from the list.");
      const recordingFps = value;
      return this.change((settings) => ({ ...settings, recordingFps }));
    }
    if (action === "liveFps") {
      if (!isLiveFps(value)) throw new Error("Choose a live view frame rate from the list.");
      const liveFps = value;
      return this.change((settings) => ({ ...settings, liveFps }));
    }
    if (action === "setAgentScripts") {
      if (typeof value !== "boolean") throw new Error("Invalid agent page scripts setting.");
      const agentScripts = value;
      return this.change((settings) => ({ ...settings, agentScripts }));
    }
    if (action === "setBrowserDownloads") {
      if (typeof value !== "boolean") throw new Error("Invalid browser downloads setting.");
      const browserDownloads = value;
      return this.change((settings) => ({ ...settings, browserDownloads }));
    }
    if (action === "agentAccess" || action === "claudeChrome" || action === "autoShow") {
      if (typeof value !== "boolean") throw new Error("Invalid browser access setting.");
      return this.change((settings) => ({ ...settings, [action]: value }));
    }
    if (action === "grant") {
      const grant = z.object({ id: z.string().uuid(), agents: z.boolean() }).parse(value);
      return this.change((settings) => {
        if (!settings.profiles.some(({ id }) => id === grant.id))
          throw new HostDomainRefusalError(
            "BROWSER_PROFILE_UNAVAILABLE",
            "conflict",
            false,
            "Browser profile is unavailable.",
          );
        return {
          ...settings,
          profiles: settings.profiles.map((profile) =>
            profile.id === grant.id ? { ...profile, agents: grant.agents } : profile,
          ),
        };
      });
    }
    let removedPersistentDir: string | undefined;
    const updated = this.change((settings) => {
      if (action === "default" || action === "development") {
        if (value !== null && !settings.profiles.some(({ id }) => id === value))
          throw new HostDomainRefusalError(
            "BROWSER_PROFILE_UNAVAILABLE",
            "conflict",
            false,
            "Browser profile is unavailable.",
          );
        const field = action === "default" ? "defaultProfileId" : "developmentProfileId";
        return { ...settings, [field]: value as string | null };
      }
      const target = settings.profiles.find(({ id }) => id === value);
      if (!target)
        throw new HostDomainRefusalError(
          "BROWSER_PROFILE_UNAVAILABLE",
          "conflict",
          false,
          "Browser profile is unavailable.",
        );
      if (action === "remove") {
        if (target.kind === "persistent") {
          removedPersistentDir = this.persistentDir(target.id);
        }
        return {
          ...settings,
          defaultProfileId: settings.defaultProfileId === value ? null : settings.defaultProfileId,
          developmentProfileId:
            settings.developmentProfileId === value ? null : settings.developmentProfileId,
          profiles: settings.profiles.filter(({ id }) => id !== value),
        };
      }
      throw new Error("Invalid browser profile action.");
    });
    return updated.then(async (result) => {
      if (removedPersistentDir) {
        await rm(removedPersistentDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        }).catch(() => undefined);
      }
      return result;
    });
  }
}

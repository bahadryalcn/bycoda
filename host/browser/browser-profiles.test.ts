import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { BrowserProfiles, importedName } from "./browser-profiles";
import { SessionBrowserRegistry, type BrowserLoader } from "./shared-browser";

const storage = {
  cookies: [],
  origins: [
    {
      origin: "https://example.com",
      localStorage: [{ name: "test", value: "fixture-only" }],
    },
  ],
};

it("opens a separate sign-in browser and saves only the matching completed attempt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-sign-in-"));
  const storageState = vi.fn().mockResolvedValueOnce({ cookies: [] }).mockResolvedValue(storage);
  const context = { newPage: vi.fn(async () => ({})), storageState, pages: () => [{}] };
  const browser = {
    newContext: vi.fn(async () => context),
    isConnected: () => true,
    close: vi.fn(async () => {}),
  };
  const launch = vi.fn(async () => browser);
  const profiles = new BrowserProfiles(directory, {
    loadSignIn: async () => ({ chromium: { launch, launchPersistentContext: vi.fn() } }),
  });
  try {
    const { signInId } = await profiles.startSignIn({ name: "Work sign-in" });
    expect(launch).toHaveBeenCalledWith({ headless: false, timeout: 15_000 });
    expect(browser.newContext).toHaveBeenCalledWith({ acceptDownloads: false });
    expect(context.newPage).toHaveBeenCalledOnce();
    await expect(profiles.startSignIn({ name: "Other" })).rejects.toThrow("already open");
    await expect(profiles.finishSignIn("other-attempt")).rejects.toThrow("no longer open");
    expect(storageState).not.toHaveBeenCalled();
    await expect(profiles.finishSignIn(signInId)).rejects.toThrow("no sign-in data");
    expect((await profiles.list()).profiles).toEqual([]);
    const result = await profiles.finishSignIn(signInId);
    expect(result.profiles).toMatchObject([{ name: "Work sign-in", agents: false }]);
    expect(result.defaultProfileId).toBeNull();
    expect(await profiles.resolve(result.profiles[0]!.id, true)).toMatchObject({ storage });
    expect(await profiles.agentProfiles()).toEqual([]);
    expect(browser.close).toHaveBeenCalledOnce();
    await expect(profiles.finishSignIn(signInId)).rejects.toThrow("no longer open");

    const next = await profiles.startSignIn({ name: "Cancelled" });
    await profiles.cancelSignIn(signInId);
    expect(browser.close).toHaveBeenCalledOnce();
    await profiles.cancelSignIn(next.signInId);
    expect(browser.close).toHaveBeenCalledTimes(2);
    expect((await profiles.list()).profiles).toHaveLength(1);
  } finally {
    await profiles.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("imports a profile, gates named browser access and isolates it from other sessions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-profiles-"));
  const profiles = new BrowserProfiles(directory);
  const goto = vi.fn();
  const newContext = vi.fn(async () => ({
    newPage: async () => ({
      goto,
      url: () => "https://example.com/",
      screenshot: async () => Buffer.from("frame"),
      setViewportSize: async () => {},
      mouse: { click: vi.fn(), wheel: vi.fn() },
      keyboard: { type: vi.fn(), press: vi.fn() },
    }),
  }));
  const loader: BrowserLoader = async () => ({
    chromium: { launch: async () => ({ newContext, close: vi.fn() }) },
  });
  const browser = new SessionBrowserRegistry(loader, Date.now, { profiles });
  try {
    const [{ id }] = (
      await profiles.update("import", {
        name: "Work",
        json: JSON.stringify(storage),
      })
    ).profiles;
    await expect(
      profiles.update("import", { name: "work", json: JSON.stringify(storage) }),
    ).rejects.toThrow("unique");
    expect((await new BrowserProfiles(directory).list()).profiles).toEqual([
      { id, name: "Work", kind: "snapshot", agents: false },
    ]);
    await profiles.update("default", id);
    const scope = { projectId: "project", sessionId: "agent-session" };
    const claim = await browser.dispatchForSession("browser.claim", scope, "agent");
    const params = { ...scope, leaseId: claim.leaseId };
    await expect(
      browser.dispatchForSession(
        "browser.open",
        {
          ...params,
          url: "https://example.com/",
          profile: "Work",
        },
        "agent",
      ),
    ).rejects.toThrow("not been granted");
    expect(newContext).not.toHaveBeenCalled();
    await browser.dispatchForSession(
      "browser.open",
      { ...params, url: "https://example.com/" },
      "agent",
    );
    expect(newContext).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ storageState: expect.anything() }),
    );
    await profiles.update("grant", { id, agents: true });
    const status = await browser.dispatchForSession("browser.status", scope, "agent");
    expect(status).toMatchObject({ profiles: [{ id, name: "Work", agents: true }] });
    expect(JSON.stringify(status)).not.toContain("fixture-only");
    await browser.dispatchForSession(
      "browser.open",
      {
        ...params,
        url: "https://example.com/",
        profile: "work",
      },
      "agent",
    );
    expect(newContext).toHaveBeenLastCalledWith(expect.objectContaining({ storageState: storage }));
    await browser.dispatchForSession(
      "browser.resize",
      {
        ...params,
        width: 3840,
        height: 2160,
      },
      "agent",
    );
    expect(await browser.dispatchForSession("browser.frame", scope, "agent")).toMatchObject({
      width: 3840,
      height: 2160,
    });
    await profiles.update("grant", { id, agents: false });
    expect(await browser.dispatchForSession("browser.status", scope, "agent")).toMatchObject({
      open: false,
      url: null,
      profiles: [],
    });
    await expect(browser.dispatchForSession("browser.frame", scope, "agent")).rejects.toThrow(
      "not been granted",
    );
    await browser.dispatchForSession(
      "browser.open",
      {
        ...params,
        url: "https://example.com/",
        profile: "isolated",
      },
      "agent",
    );
    expect(newContext).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ storageState: expect.anything() }),
    );
    const contextsBeforeLoopback = newContext.mock.calls.length;
    await browser.dispatchForSession(
      "browser.open",
      { ...params, url: "http://localhost:3000/" },
      "agent",
    );
    expect(newContext).toHaveBeenCalledTimes(contextsBeforeLoopback + 1);
    expect(newContext).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ storageState: expect.anything() }),
    );
    await profiles.update("grant", { id, agents: true });
    await profiles.update("development", id);
    await browser.dispatchForSession(
      "browser.open",
      { ...params, url: "http://localhost:3000/settings" },
      "agent",
    );
    expect(newContext).toHaveBeenLastCalledWith(expect.objectContaining({ storageState: storage }));
    await profiles.update("agentAccess", false);
    await expect(browser.dispatchForSession("browser.status", scope, "agent")).rejects.toThrow(
      "turned off",
    );
    const owner = await browser.dispatch("browser.claim", {}, "owner");
    await browser.dispatch(
      "browser.open",
      { leaseId: owner.leaseId, url: "https://example.com/" },
      "owner",
    );
    expect(newContext).toHaveBeenLastCalledWith(expect.objectContaining({ storageState: storage }));
    expect((await profiles.update("remove", id)).defaultProfileId).toBeNull();
  } finally {
    await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("selects independent default and development profiles while enforcing agent grants", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-routes-"));
  const profiles = new BrowserProfiles(directory);
  try {
    const [{ id }] = (
      await profiles.update("import", {
        name: "Work",
        json: JSON.stringify(storage),
      })
    ).profiles;
    await profiles.update("default", id);
    expect(
      await profiles.resolve(undefined, true, undefined, "https://example.com/"),
    ).toMatchObject({ id });
    expect(
      await profiles.resolve(undefined, true, undefined, "http://localhost:3000/"),
    ).toBeUndefined();
    await profiles.update("development", id);
    expect(
      await profiles.resolve(undefined, true, undefined, "http://127.0.0.1:3000/"),
    ).toMatchObject({ id });
    expect(
      await profiles.resolve(undefined, false, undefined, "http://localhost:3000/"),
    ).toBeUndefined();
    await profiles.update("grant", { id, agents: true });
    expect(
      await profiles.resolve(undefined, false, undefined, "https://example.com/"),
    ).toMatchObject({ id });
    expect(await profiles.resolve(undefined, false, undefined, "http://[::1]:3000/")).toMatchObject(
      { id },
    );
    expect(
      await profiles.resolve("isolated", false, undefined, "http://localhost:3000/"),
    ).toBeUndefined();
    await profiles.update("default", null);
    expect((await new BrowserProfiles(directory).list()).developmentProfileId).toBe(id);
    expect((await profiles.update("remove", id)).developmentProfileId).toBeNull();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("imports a detected browser profile by id, names it uniquely and rejects unknown ids", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-profiles-"));
  try {
    const source = {
      id: "chrome:Default",
      browser: "chrome" as const,
      browserName: "Google Chrome",
      profileName: "Personal",
      isDefault: true,
      family: "chromium" as const,
      executable: "chrome.exe",
      userDataDir: join(directory, "missing"),
      profileDir: "Default",
    };
    const load = vi.fn(async () => {
      throw new Error("must not launch");
    });
    const openSettings = vi.fn(async () => {});
    const profiles = new BrowserProfiles(directory, {
      openSettings,
      detect: async () => ({
        defaultBrowser: { browser: "chrome", name: "Google Chrome" },
        sources: [source],
      }),
      load,
    });
    expect(await profiles.sources()).toEqual({
      defaultBrowser: { browser: "chrome", name: "Google Chrome" },
      sources: [
        {
          id: "chrome:Default",
          browser: "chrome",
          browserName: "Google Chrome",
          profileName: "Personal",
          isDefault: true,
        },
      ],
    });
    await profiles.openProfileSettings({
      sourceId: source.id,
      url: "https://invalid.example",
      executable: "other.exe",
    });
    expect(openSettings).toHaveBeenCalledWith("chrome.exe", "chrome://inspect/#remote-debugging");
    await expect(profiles.openProfileSettings({ sourceId: "gone" })).rejects.toThrow(
      "no longer available",
    );
    expect(openSettings).toHaveBeenCalledTimes(1);
    await expect(profiles.update("importBrowser", { sourceId: "../../etc" })).rejects.toThrow(
      "no longer available",
    );
    await expect(profiles.update("importBrowser", { path: "C:/x" })).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("never cuts an imported profile name inside an emoji", () => {
  const name = importedName({
    browserName: "Google Chrome",
    profileName: "Team workspace for the spring marketing campaigns 🚀",
  });
  expect(name.length).toBeLessThanOrEqual(60);
  // A lone surrogate is a control character the stored settings schema rejects on reload.
  expect(name).toMatch(/^[^\p{C}]+$/u);
  expect(JSON.parse(JSON.stringify(name))).toBe(name);
});

it("stores the recording and live frame rates, rejecting rates outside the lists", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-fps-"));
  const profiles = new BrowserProfiles(directory);
  try {
    expect(await profiles.list()).toMatchObject({ recordingFps: 10, liveFps: 60 });
    await profiles.update("recordingFps", 30);
    await profiles.update("liveFps", 30);
    expect(await new BrowserProfiles(directory).list()).toMatchObject({
      recordingFps: 30,
      liveFps: 30,
    });
    expect(() => profiles.update("recordingFps", 12)).toThrow("recording frame rate");
    expect(() => profiles.update("liveFps", 4)).toThrow("live view frame rate");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps agent page scripts off until the owner turns them on and stores the choice", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-scripts-"));
  try {
    const profiles = new BrowserProfiles(directory);
    expect(await profiles.agentScriptsEnabled()).toBe(false);
    expect(await profiles.list()).toMatchObject({ agentScripts: false });
    expect(await profiles.update("setAgentScripts", true)).toMatchObject({ agentScripts: true });
    expect(await profiles.agentScriptsEnabled()).toBe(true);
    // A new instance reads the stored choice from disk.
    const reopened = new BrowserProfiles(directory);
    expect(await reopened.agentScriptsEnabled()).toBe(true);
    for (const value of ["true", 1, undefined, null])
      expect(() => reopened.update("setAgentScripts", value)).toThrow("Invalid agent page scripts");
    expect(await reopened.agentScriptsEnabled()).toBe(true);
    expect(await reopened.update("setAgentScripts", false)).toMatchObject({ agentScripts: false });
    // Other settings leave the switch alone.
    expect(await reopened.update("autoShow", false)).toMatchObject({ agentScripts: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("reads settings stored before the page scripts switch existed as off", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-scripts-old-"));
  try {
    await writeFile(
      join(directory, "browser-profiles.json"),
      JSON.stringify({
        agentAccess: true,
        claudeChrome: false,
        autoShow: true,
        recordingFps: 4,
        liveFps: 60,
        defaultProfileId: null,
        developmentProfileId: null,
        profiles: [],
      }),
    );
    expect(await new BrowserProfiles(directory).agentScriptsEnabled()).toBe(false);
    expect(await new BrowserProfiles(directory).browserDownloadsEnabled()).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("defaults browser downloads to enabled and persists owner changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-downloads-setting-"));
  try {
    const profiles = new BrowserProfiles(directory);
    expect(await profiles.browserDownloadsEnabled()).toBe(true);
    expect(await profiles.list()).toMatchObject({ browserDownloads: true });
    expect(await profiles.update("setBrowserDownloads", false)).toMatchObject({
      browserDownloads: false,
    });
    expect(await profiles.browserDownloadsEnabled()).toBe(false);
    const reopened = new BrowserProfiles(directory);
    expect(await reopened.browserDownloadsEnabled()).toBe(false);
    for (const value of ["false", 0, undefined, null])
      expect(() => reopened.update("setBrowserDownloads", value)).toThrow(
        "Invalid browser downloads",
      );
    expect(await reopened.update("setBrowserDownloads", true)).toMatchObject({
      browserDownloads: true,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("manages persistent browser profiles: sign-in, lookup, cancel cleanup, and remove cleanup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bycoda-browser-persistent-"));
  const goto = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const context = {
    pages: () => [{ goto }],
    newPage: vi.fn(async () => ({ goto })),
    storageState: vi.fn(async () => ({ cookies: [], origins: [] })),
    close,
  };
  const launchPersistentContext = vi.fn(async () => context);
  const profiles = new BrowserProfiles(directory, {
    loadSignIn: async () => ({
      chromium: { launch: vi.fn(), launchPersistentContext },
    }),
  });
  try {
    await expect(
      profiles.startPersistentSignIn({ name: "Bad URL", url: "http://example.com" }),
    ).rejects.toThrow("https:");

    const { signInId } = await profiles.startPersistentSignIn({
      name: "Google Flow",
      url: "https://flow.google.com",
    });
    const dir = profiles.persistentDir(signInId);
    expect(existsSync(dir)).toBe(true);
    expect(launchPersistentContext).toHaveBeenCalledWith(dir, {
      headless: false,
      timeout: 25_000,
      args: [],
      ignoreDefaultArgs: [],
    });
    expect(goto).toHaveBeenCalledWith("https://flow.google.com/", {
      timeout: 15_000,
      waitUntil: "domcontentloaded",
    });
    await expect(profiles.startPersistentSignIn({ name: "Another" })).rejects.toThrow(
      "already open",
    );

    const saved = await profiles.finishPersistentSignIn(signInId);
    expect(close).toHaveBeenCalledOnce();
    expect(saved.profiles).toEqual([
      { id: signInId, name: "Google Flow", kind: "persistent", agents: true },
    ]);
    expect(existsSync(dir)).toBe(true);

    const reopened = new BrowserProfiles(directory);
    const lookedUp = await reopened.getProfileById(signInId);
    expect(lookedUp).toEqual({
      id: signInId,
      name: "Google Flow",
      kind: "persistent",
      agents: true,
      storage: { cookies: [], origins: [] },
      persistentDir: dir,
    });
    expect(await reopened.getProfileById("missing-id")).toBeUndefined();

    const cancelled = await profiles.startPersistentSignIn({ name: "Cancelled Persistent" });
    const cancelledDir = profiles.persistentDir(cancelled.signInId);
    expect(existsSync(cancelledDir)).toBe(true);
    await profiles.cancelPersistentSignIn(cancelled.signInId);
    expect(existsSync(cancelledDir)).toBe(false);

    await profiles.update("remove", signInId);
    expect(existsSync(dir)).toBe(false);
    expect((await profiles.list()).profiles).toEqual([]);
  } finally {
    await profiles.close();
    await rm(directory, { recursive: true, force: true });
  }
});

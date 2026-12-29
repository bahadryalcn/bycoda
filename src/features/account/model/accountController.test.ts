import { AccountApiError, DEFAULT_ACCOUNT_TIMEOUT_MS } from "@bycoda/account-contracts";
import { createMockAccountServer } from "@bycoda/account-contracts/mock";
import { describe, expect, it, vi } from "vitest";
import { createAccountController } from "./accountController";
import { readDeviceId } from "./accountCache";
import {
  AccountNativeError,
  type AccountNative,
  type NativeAuthProvider,
  type SignInPoll,
  type SupabaseOAuthProvider,
} from "./accountNative";
import { ACCOUNT_CONTEXT, memoryStorage } from "./testFixtures";

const CACHE_KEY = "bycoda.account.cache.v1";
const LOCAL_DATA_KEY = "bycoda.sessions.draft"; // stands in for any local app data

function setup(
  options: {
    signedIn?: boolean;
    poll?: SignInPoll[];
    storage?: Record<string, string>;
    authProvider?: NativeAuthProvider;
    storageScope?: string | null;
  } = {},
) {
  const server = createMockAccountServer();
  const requests: { url: string; headers: Record<string, string> }[] = [];
  let online = true;
  // While set, requests are sent but their answers wait, like a slow service.
  let gate: Promise<void> | null = null;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!online) throw new TypeError("Failed to fetch");
    requests.push({
      url: String(input),
      headers: { ...(init?.headers as Record<string, string>) },
    });
    await gate;
    return server.fetch(input, init);
  }) as typeof fetch;
  let signedIn = options.signedIn ?? false;
  let tokenError: AccountNativeError | null = null;
  let token = "mock-test-token";
  const polls = [...(options.poll ?? [{ status: "done" } as SignInPoll])];
  const authProvider = options.authProvider ?? "clerk";
  const storageScope =
    options.storageScope !== undefined
      ? options.storageScope
      : authProvider === "supabase"
        ? "supabase:bycoda:staging:https://api.test:https://auth.test/auth/v1"
        : null;
  const native = {
    status: vi.fn<AccountNative["status"]>(async () => ({
      configured: true,
      signedIn,
      apiBaseUrl: "https://api.test",
      environment: "staging",
      authProvider,
      storageScope,
    })),
    signInStart: vi.fn(async (_provider?: SupabaseOAuthProvider) => ({
      handle: "h1",
      authorizeUrl: "https://login.test/auth",
      expiresIn: 300,
    })),
    signInPoll: vi.fn(async () => polls.shift() ?? ({ status: "pending" } as SignInPoll)),
    signInCancel: vi.fn(async () => undefined),
    signInPassword: vi.fn(async () => {
      signedIn = true;
    }),
    signInOtpStart: vi.fn(async () => undefined),
    signInOtpVerify: vi.fn(async () => {
      signedIn = true;
    }),
    accessToken: vi.fn(async () => {
      if (tokenError) throw tokenError;
      if (!signedIn) throw new AccountNativeError("signedOut", "Signed out.");
      return { accessToken: token, expiresAt: Date.now() + 3_600_000 };
    }),
    signOut: vi.fn(async () => {
      signedIn = false;
    }),
    deviceInfo: vi.fn(async () => ({
      name: "Ada laptop",
      platform: "windows" as const,
      osVersion: "Windows 11",
      appVersion: "0.7.5",
      channel: "stable" as const,
    })),
  } satisfies AccountNative;
  const storage = memoryStorage({ [LOCAL_DATA_KEY]: "unsent draft", ...options.storage });
  const openExternal = vi.fn(async () => undefined);
  let clock = 10 * 86_400_000;
  const controller = createAccountController({
    native,
    openExternal,
    fetchImpl,
    storage,
    now: () => clock,
    sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 1)),
  });
  return {
    controller,
    native,
    storage,
    openExternal,
    requests,
    server,
    /** Holds every answer until the returned function is called. */
    holdAnswers: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => (release = resolve));
      return () => {
        gate = null;
        release();
      };
    },
    goOffline: () => (online = false),
    goOnline: () => (online = true),
    failToken: (error: AccountNativeError) => (tokenError = error),
    useToken: (value: string) => (token = value),
    setSignedIn: (value: boolean) => (signedIn = value),
    advance: (ms: number) => (clock += ms),
  };
}

describe("account controller", () => {
  it("starts signed out and never needs the account", async () => {
    const { controller, native } = setup();
    await controller.start();
    expect(controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
    expect(native.accessToken).not.toHaveBeenCalled();
  });

  it("stays unavailable when the build has no account service", async () => {
    const { controller, native } = setup();
    native.status.mockResolvedValueOnce({
      configured: false,
      signedIn: false,
      apiBaseUrl: null,
      environment: null,
    });
    await controller.start();
    expect(controller.getState().phase).toBe("unavailable");
  });

  it("signs in through the browser, registers the device and caches the view", async () => {
    const t = setup();
    await t.controller.start();
    t.setSignedIn(true);
    await t.controller.signIn();
    expect(t.openExternal).toHaveBeenCalledWith("https://login.test/auth");
    const state = t.controller.getState();
    expect(state).toMatchObject({ phase: "signed-in", stale: false });
    if (state.phase !== "signed-in") throw new Error("expected signed in");
    expect(state.deviceId).toBeTruthy();
    expect(readDeviceId(state.context.user.id, t.storage)).toBe(state.deviceId);
    expect(state.context.organizations).toEqual([]);
    expect(t.storage.data.has(CACHE_KEY)).toBe(true);
    // The registration reached the service.
    const registered = [...t.server.state.devices.values()];
    expect(
      registered.some((device) => device.id === state.deviceId && device.name === "Ada laptop"),
    ).toBe(true);
  });

  it("sends the device header on requests after registration", async () => {
    const t = setup();
    await t.controller.start();
    t.setSignedIn(true);
    await t.controller.signIn();
    await t.controller.api().listDevices();
    const last = t.requests.at(-1)!;
    expect(last.url).toBe("https://api.test/v1/devices");
    expect(last.headers["X-Bycoda-Device"]).toBeTruthy();
    expect(last.headers.Authorization).toBe("Bearer mock-test-token");
  });

  it("reports a declined or failed sign-in and returns to signed out", async () => {
    const declined = setup({ poll: [{ status: "pending" }, { status: "denied" }] });
    await declined.controller.start();
    await declined.controller.signIn();
    expect(declined.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "declined",
    });

    const failed = setup({
      poll: [{ status: "failed", error: { kind: "failed", message: "Sign-in failed (x)." } }],
    });
    await failed.controller.start();
    await failed.controller.signIn();
    expect(failed.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "Sign-in failed (x).",
    });
  });

  it("releases the native sign-in flow when opening the browser fails", async () => {
    const t = setup();
    await t.controller.start();
    t.openExternal.mockRejectedValueOnce(new Error("Browser could not open"));
    await t.controller.signIn();
    expect(t.native.signInCancel).toHaveBeenCalledExactlyOnceWith("h1");
    expect(t.native.signInPoll).not.toHaveBeenCalled();
    expect(t.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "sign-in-failed",
    });
  });

  it("cancel frees the native flow and goes back to signed out", async () => {
    const t = setup({ poll: [] });
    await t.controller.start();
    const pending = t.controller.signIn();
    await vi.waitFor(() => expect(t.native.signInPoll).toHaveBeenCalled());
    await t.controller.cancelSignIn();
    await pending;
    expect(t.native.signInCancel).toHaveBeenCalledWith("h1");
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
  });

  it("restores the cached view at start and confirms it with the service", async () => {
    const first = setup();
    await first.controller.start();
    first.setSignedIn(true);
    await first.controller.signIn();

    const second = setup({ signedIn: true, storage: Object.fromEntries(first.storage.data) });
    const seen: string[] = [];
    second.controller.subscribe(() => {
      const state = second.controller.getState();
      seen.push(
        state.phase === "signed-in" ? `in:${state.stale ? "stale" : "fresh"}` : state.phase,
      );
    });
    await second.controller.start();
    expect(seen).toEqual(["in:stale", "in:fresh"]);
  });

  it("keeps the cached view, marked stale, when offline", async () => {
    const first = setup();
    await first.controller.start();
    first.setSignedIn(true);
    await first.controller.signIn();

    const second = setup({ signedIn: true, storage: Object.fromEntries(first.storage.data) });
    second.goOffline();
    await second.controller.start();
    expect(second.controller.getState()).toMatchObject({ phase: "signed-in", stale: true });
    second.goOnline();
    await second.controller.refresh();
    expect(second.controller.getState()).toMatchObject({ phase: "signed-in", stale: false });
  });

  it("keeps the cached view, marked stale, when the service accepts the call but never answers", async () => {
    const first = setup();
    await first.controller.start();
    first.setSignedIn(true);
    await first.controller.signIn();

    const second = setup({ signedIn: true, storage: Object.fromEntries(first.storage.data) });
    second.holdAnswers(); // never released: a stalled connection after the handshake
    vi.useFakeTimers();
    try {
      const started = second.controller.start();
      await vi.advanceTimersByTimeAsync(DEFAULT_ACCOUNT_TIMEOUT_MS);
      await started;
      expect(second.controller.getState()).toMatchObject({ phase: "signed-in", stale: true });
      expect(second.native.signOut).not.toHaveBeenCalled();
      expect(second.storage.data.has(CACHE_KEY)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("revalidates a stale view on its own, at most once a minute", async () => {
    const first = setup();
    await first.controller.start();
    first.setSignedIn(true);
    await first.controller.signIn();

    const second = setup({ signedIn: true, storage: Object.fromEntries(first.storage.data) });
    second.goOffline();
    await second.controller.start();
    await second.controller.revalidate();
    expect(second.controller.getState()).toMatchObject({ stale: true });
    second.goOnline();
    await second.controller.revalidate();
    expect(second.controller.getState()).toMatchObject({ stale: true });
    second.advance(60_000);
    await second.controller.revalidate();
    expect(second.controller.getState()).toMatchObject({ phase: "signed-in", stale: false });
    const calls = second.requests.length;
    await second.controller.revalidate();
    expect(second.requests.length).toBe(calls);
  });

  it("retries a stored session that start-up could not verify when the network returns", async () => {
    const t = setup({ signedIn: true });
    t.goOffline();
    await t.controller.start();
    expect(t.controller.getState().phase).toBe("signed-out");
    t.goOnline();
    t.advance(60_000);
    await t.controller.revalidate();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-in", stale: false });
    expect(t.native.status).toHaveBeenCalledTimes(1);
  });

  it("re-reads native status on revalidate after a startup status error and recovers a signed-in Supabase session", async () => {
    const scope = "supabase:bycoda:staging:https://api.test:https://auth.test/auth/v1";
    const t = setup({ signedIn: true, authProvider: "supabase", storageScope: scope });
    t.native.status.mockRejectedValueOnce(new AccountNativeError("keychain", "store busy"));
    await t.controller.start();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
    expect(t.controller.getAuthProvider()).toBe("clerk");

    t.advance(60_000);
    await t.controller.revalidate();
    expect(t.native.status).toHaveBeenCalledTimes(2);
    expect(t.controller.getAuthProvider()).toBe("supabase");
    const state = t.controller.getState();
    expect(state).toMatchObject({ phase: "signed-in", stale: false });
    if (state.phase !== "signed-in") throw new Error("expected signed in");
    expect(state.deviceId).toBeTruthy();
    expect(readDeviceId(state.context.user.id, t.storage, scope)).toBe(state.deviceId);
    expect(readDeviceId(state.context.user.id, t.storage, null)).toBeNull();
  });

  it("stops retrying after a startup status error recovers as signed-out or unconfigured", async () => {
    const signedOut = setup({ signedIn: false });
    signedOut.native.status.mockRejectedValueOnce(new AccountNativeError("keychain", "store busy"));
    await signedOut.controller.start();
    expect(signedOut.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });

    signedOut.advance(60_000);
    await signedOut.controller.revalidate();
    expect(signedOut.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
    expect(signedOut.native.status).toHaveBeenCalledTimes(2);

    signedOut.advance(60_000);
    await signedOut.controller.revalidate();
    expect(signedOut.native.status).toHaveBeenCalledTimes(2);
    expect(signedOut.requests).toHaveLength(0);

    const unconfigured = setup({ signedIn: false });
    unconfigured.native.status
      .mockRejectedValueOnce(new AccountNativeError("keychain", "store busy"))
      .mockResolvedValueOnce({
        configured: false,
        signedIn: false,
        apiBaseUrl: null,
        environment: null,
      });
    await unconfigured.controller.start();
    expect(unconfigured.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });

    unconfigured.advance(60_000);
    await unconfigured.controller.revalidate();
    expect(unconfigured.controller.getState().phase).toBe("unavailable");
    expect(unconfigured.native.status).toHaveBeenCalledTimes(2);

    unconfigured.advance(60_000);
    await unconfigured.controller.revalidate();
    expect(unconfigured.native.status).toHaveBeenCalledTimes(2);
  });

  it("re-reads status before starting sign-in when provider is unknown and recovers a stored Supabase session", async () => {
    const scope = "supabase:bycoda:staging:https://api.test:https://auth.test/auth/v1";
    const t = setup({ signedIn: true, authProvider: "supabase", storageScope: scope });
    t.native.status.mockRejectedValueOnce(new AccountNativeError("keychain", "store busy"));
    await t.controller.start();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
    expect(t.controller.getAuthProvider()).toBe("clerk");

    // Clicking sign-in while status is unknown must re-read status and recover the Supabase session instead of starting Clerk sign-in.
    await t.controller.signIn();
    expect(t.native.status).toHaveBeenCalledTimes(2);
    expect(t.native.signInStart).not.toHaveBeenCalled();
    expect(t.openExternal).not.toHaveBeenCalled();
    expect(t.controller.getAuthProvider()).toBe("supabase");
    const state = t.controller.getState();
    expect(state).toMatchObject({ phase: "signed-in", stale: false });
    if (state.phase !== "signed-in") throw new Error("expected signed in");
    expect(readDeviceId(state.context.user.id, t.storage, scope)).toBe(state.deviceId);
  });

  it("reports a retryable error and keeps unverifiedSession when status fails again on sign-in click", async () => {
    const scope = "supabase:bycoda:staging:https://api.test:https://auth.test/auth/v1";
    const t = setup({ signedIn: true, authProvider: "supabase", storageScope: scope });
    t.native.status
      .mockRejectedValueOnce(new AccountNativeError("keychain", "store busy"))
      .mockRejectedValueOnce(new AccountNativeError("keychain", "store still busy"));
    await t.controller.start();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });

    await t.controller.signIn();
    expect(t.native.status).toHaveBeenCalledTimes(2);
    expect(t.native.signInStart).not.toHaveBeenCalled();
    expect(t.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "store still busy",
    });

    // A later foreground/online revalidate can still recover the stored Supabase session.
    t.advance(60_000);
    await t.controller.revalidate();
    expect(t.native.status).toHaveBeenCalledTimes(3);
    expect(t.controller.getAuthProvider()).toBe("supabase");
    expect(t.controller.getState()).toMatchObject({ phase: "signed-in", stale: false });
  });

  it("preserves unverifiedSession when a browser sign-in start is refused", async () => {
    const t = setup({ signedIn: true });
    t.goOffline();
    await t.controller.start();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });

    t.native.signInStart.mockRejectedValueOnce(
      new AccountNativeError("failed", "provider refused"),
    );
    await t.controller.signIn();
    expect(t.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "sign-in-failed",
      message: "provider refused",
    });

    t.goOnline();
    t.advance(60_000);
    await t.controller.revalidate();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-in", stale: false });
  });

  it("ignores a cache older than seven days", async () => {
    const stale = {
      [CACHE_KEY]: JSON.stringify({
        verifiedAt: 1,
        deviceId: "dev_old",
        context: ACCOUNT_CONTEXT,
      }),
    };
    const t = setup({ signedIn: true, storage: stale });
    t.goOffline();
    await t.controller.start();
    expect(t.controller.getState().phase).toBe("signed-out");
    expect(t.storage.data.has(CACHE_KEY)).toBe(false);
  });

  it("a refresh failure signs out with a clear notice and keeps local data", async () => {
    const t = setup();
    await t.controller.start();
    t.setSignedIn(true);
    await t.controller.signIn();
    t.failToken(new AccountNativeError("sessionExpired", "Your bycoda session ended."));
    await t.controller.refresh();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: "session-ended" });
    expect(t.storage.data.has(CACHE_KEY)).toBe(false);
    expect(t.storage.data.get(LOCAL_DATA_KEY)).toBe("unsent draft");
  });

  it("a remote sign-out of this device ends the session and forgets the tokens", async () => {
    const t = setup();
    await t.controller.start();
    t.setSignedIn(true);
    await t.controller.signIn();
    // The service answers device_revoked for a device that was signed out remotely.
    t.useToken("mock-revoked");
    await t.controller.refresh();
    expect(t.native.signOut).toHaveBeenCalled();
    expect(t.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "device-revoked",
    });
  });

  it("signing out forgets the account but never touches local data", async () => {
    const t = setup();
    await t.controller.start();
    t.setSignedIn(true);
    await t.controller.signIn();
    const before = new Map(t.storage.data);
    await t.controller.signOut();
    expect(t.native.signOut).toHaveBeenCalled();
    expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
    expect(t.storage.data.has(CACHE_KEY)).toBe(false);
    expect(t.storage.data.get(LOCAL_DATA_KEY)).toBe(before.get(LOCAL_DATA_KEY));
    // Only the account cache went away; the device id survives for the next sign-in.
    const removed = [...before.keys()].filter((key) => !t.storage.data.has(key));
    expect(removed).toEqual([CACHE_KEY]);
  });

  it("a failed native sign-out keeps the signed-in state so it can be retried", async () => {
    const t = setup();
    await t.controller.start();
    t.setSignedIn(true);
    await t.controller.signIn();
    t.native.signOut.mockRejectedValueOnce(new AccountNativeError("keychain", "no store"));
    await expect(t.controller.signOut()).rejects.toThrow("no store");
    expect(t.controller.getState().phase).toBe("signed-in");
  });

  describe("a verification in flight when the session ends", () => {
    async function signedInWithSlowRefresh() {
      const t = setup();
      await t.controller.start();
      t.setSignedIn(true);
      await t.controller.signIn();
      const requestsBefore = t.requests.length;
      const release = t.holdAnswers();
      const refresh = t.controller.refresh();
      await vi.waitFor(() => expect(t.requests.length).toBeGreaterThan(requestsBefore));
      return { t, release, refresh };
    }

    it("cannot write the signed-out account back after sign-out", async () => {
      const { t, release, refresh } = await signedInWithSlowRefresh();
      await t.controller.signOut();
      const writes = vi.spyOn(t.storage, "setItem");
      release();
      await refresh;
      expect(writes).not.toHaveBeenCalled();
      expect(t.storage.data.has(CACHE_KEY)).toBe(false);
      expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
      // The module-level device id stayed cleared: later calls carry no device header.
      // A signed-out call never reaches the network, so a valid token must exist for a request
      // to be sent and its headers to be observed.
      t.setSignedIn(true);
      const sentBefore = t.requests.length;
      await t.controller
        .api()
        .listDevices()
        .catch(() => undefined); // -- the service may reject the call; only its headers matter.
      expect(t.requests).toHaveLength(sentBefore + 1);
      expect(t.requests.at(-1)!.headers["X-Bycoda-Device"]).toBeUndefined();
    });

    it("cannot write the account back after the session ended elsewhere", async () => {
      const { t, release, refresh } = await signedInWithSlowRefresh();
      await t.controller.handleFailure(
        new AccountNativeError("sessionExpired", "Your bycoda session ended."),
      );
      const writes = vi.spyOn(t.storage, "setItem");
      release();
      await refresh;
      expect(writes).not.toHaveBeenCalled();
      expect(t.storage.data.has(CACHE_KEY)).toBe(false);
      expect(t.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "session-ended",
      });
    });

    it("does not register a device or cache anything once the sign-in is cancelled", async () => {
      const t = setup();
      await t.controller.start();
      t.setSignedIn(true);
      const devicesBefore = t.server.state.devices.size;
      const release = t.holdAnswers();
      const signIn = t.controller.signIn();
      await vi.waitFor(() => expect(t.requests.length).toBeGreaterThan(0)); // verify(true) is running
      await t.controller.cancelSignIn();
      const writes = vi.spyOn(t.storage, "setItem");
      release();
      await signIn;
      expect(writes).not.toHaveBeenCalled();
      expect(t.storage.data.has(CACHE_KEY)).toBe(false);
      // The mock service starts with a sample device; this computer must not be added to it.
      expect(t.server.state.devices.size).toBe(devicesBefore);
      expect([...t.server.state.devices.values()].map((device) => device.name)).not.toContain(
        "Ada laptop",
      );
      expect(t.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });
    });
  });

  describe("deactivation", () => {
    async function signedIn() {
      const t = setup({ signedIn: true });
      await t.controller.start();
      return t;
    }
    const user = (c: { getState: () => unknown }) =>
      (c.getState() as { context: { user: { status?: string } } }).context.user;

    it("stays signed in without a device after deactivating, and restores on reactivate", async () => {
      const t = await signedIn();
      expect(t.controller.getState()).toMatchObject({ phase: "signed-in" });
      await t.controller.deactivate("taking a break");
      expect(t.controller.getState()).toMatchObject({ phase: "signed-in", deviceId: null });
      expect(user(t.controller).status).toBe("deactivated");
      await t.controller.reactivate();
      expect(user(t.controller).status).toBe("active");
      expect((t.controller.getState() as { deviceId: string | null }).deviceId).not.toBeNull();
    });

    it("treats a revoked device of a deactivated account as deactivated, not signed out", async () => {
      const t = await signedIn();
      await t.controller.api().deactivateAccount({ body: {} });
      await t.controller.refresh();
      expect(t.controller.getState()).toMatchObject({ phase: "signed-in", deviceId: null });
      expect(user(t.controller).status).toBe("deactivated");
      expect(t.native.signOut).not.toHaveBeenCalled();
    });

    it("answers account_deactivated by showing the deactivated account", async () => {
      const t = await signedIn();
      await t.controller.api().deactivateAccount({ body: {} });
      await t.controller.handleFailure(
        new AccountApiError(403, "account_deactivated", "This account is deactivated"),
      );
      expect(user(t.controller).status).toBe("deactivated");
    });
  });

  describe("opt-in supabase provider", () => {
    const SB_SCOPE = "supabase:bycoda:staging:https://api.test:https://auth.test/auth/v1";

    it("signs in via email OTP, registers the device, sends X-Bycoda-Device and isolates storage from Clerk", async () => {
      const clerkCache = JSON.stringify({
        verifiedAt: 10 * 86_400_000,
        deviceId: "dev_clerk_kept",
        context: ACCOUNT_CONTEXT,
      });
      const t = setup({
        authProvider: "supabase",
        storageScope: SB_SCOPE,
        storage: {
          [CACHE_KEY]: clerkCache,
        },
      });
      t.storage.setItem(
        "bycoda.account.devices.v1",
        JSON.stringify({ [t.server.state.user.id]: "dev_clerk_kept" }),
      );
      await t.controller.start();
      expect(t.controller.getAuthProvider()).toBe("supabase");
      expect(t.controller.getState()).toMatchObject({ phase: "signed-out" });
      // Starting signed out on Supabase must not wipe Clerk's cache.
      expect(t.storage.data.get(CACHE_KEY)).toBe(clerkCache);

      await t.controller.requestEmailCode("ada@example.com");
      expect(t.native.signInOtpStart).toHaveBeenCalledWith("ada@example.com");

      await t.controller.verifyEmailCode("ada@example.com", "123456");
      expect(t.native.signInOtpVerify).toHaveBeenCalledWith("ada@example.com", "123456");
      expect(t.openExternal).not.toHaveBeenCalled();

      const state = t.controller.getState();
      expect(state).toMatchObject({ phase: "signed-in", stale: false });
      if (state.phase !== "signed-in") throw new Error("expected signed in");
      expect(state.deviceId).toBeTruthy();
      expect(state.deviceId).not.toBe("dev_clerk_kept");
      expect(readDeviceId(state.context.user.id, t.storage, SB_SCOPE)).toBe(state.deviceId);
      expect(readDeviceId(state.context.user.id, t.storage, null)).toBe("dev_clerk_kept");
      expect(t.storage.data.has(`${CACHE_KEY}:${SB_SCOPE}`)).toBe(true);

      await t.controller.api().listDevices();
      expect(t.requests.at(-1)!.headers["X-Bycoda-Device"]).toBe(state.deviceId);

      await t.controller.signOut();
      expect(t.native.signOut).toHaveBeenCalledOnce();
      expect(t.storage.data.has(`${CACHE_KEY}:${SB_SCOPE}`)).toBe(false);
      // Clerk cache and local data remain untouched.
      expect(t.storage.data.get(CACHE_KEY)).toBe(clerkCache);
      expect(t.storage.data.get(LOCAL_DATA_KEY)).toBe("unsent draft");
    });

    it("signs in via password and clears the native session if the account API rejects the identity", async () => {
      const t = setup({ authProvider: "supabase", storageScope: SB_SCOPE });
      await t.controller.start();
      // Simulate an unmapped Supabase subject rejected by cloud-api with 401.
      t.useToken("invalid-token");
      await t.controller.signInWithPassword("ada@example.com", "fixture-password");
      expect(t.native.signInPassword).toHaveBeenCalledWith("ada@example.com", "fixture-password");
      expect(t.native.signOut).toHaveBeenCalledOnce();
      expect(t.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "sign-in-failed",
      });
    });

    it("signs in via Supabase browser OAuth PKCE (Google, Apple, GitHub), registers device and isolates storage", async () => {
      const clerkCache = JSON.stringify({
        verifiedAt: 10 * 86_400_000,
        deviceId: "dev_clerk_kept",
        context: ACCOUNT_CONTEXT,
      });
      const t = setup({
        authProvider: "supabase",
        storageScope: SB_SCOPE,
        storage: { [CACHE_KEY]: clerkCache },
      });
      await t.controller.start();
      t.native.signInStart.mockImplementationOnce(async (provider) => {
        t.setSignedIn(true);
        return {
          handle: "sb-oauth-1",
          authorizeUrl: `https://auth.test/auth/v1/authorize?provider=${provider}`,
          expiresIn: 300,
        };
      });
      await t.controller.signInWithProvider("google");
      expect(t.native.signInStart).toHaveBeenCalledWith("google");
      expect(t.openExternal).toHaveBeenCalledWith(
        "https://auth.test/auth/v1/authorize?provider=google",
      );
      const state = t.controller.getState();
      expect(state).toMatchObject({ phase: "signed-in", stale: false });
      if (state.phase !== "signed-in") throw new Error("expected signed in");
      expect(state.deviceId).toBeTruthy();
      expect(t.storage.data.get(CACHE_KEY)).toBe(clerkCache);
      expect(t.storage.data.has(`${CACHE_KEY}:${SB_SCOPE}`)).toBe(true);
      await t.controller.api().listDevices();
      expect(t.requests.at(-1)!.headers["X-Bycoda-Device"]).toBe(state.deviceId);
    });

    it("handles Supabase browser OAuth cancel, denial, failure and unmapped-identity 401 cleanup", async () => {
      const denied = setup({
        authProvider: "supabase",
        storageScope: SB_SCOPE,
        poll: [{ status: "denied" }],
      });
      await denied.controller.start();
      await denied.controller.signInWithProvider("apple");
      expect(denied.native.signInStart).toHaveBeenCalledWith("apple");
      expect(denied.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "declined",
      });

      const cancelled = setup({ authProvider: "supabase", storageScope: SB_SCOPE, poll: [] });
      await cancelled.controller.start();
      const pending = cancelled.controller.signInWithProvider("github");
      await vi.waitFor(() => expect(cancelled.native.signInPoll).toHaveBeenCalled());
      await cancelled.controller.cancelSignIn();
      await pending;
      expect(cancelled.native.signInCancel).toHaveBeenCalledWith("h1");
      expect(cancelled.controller.getState()).toMatchObject({ phase: "signed-out", notice: null });

      const unmapped = setup({ authProvider: "supabase", storageScope: SB_SCOPE });
      await unmapped.controller.start();
      unmapped.setSignedIn(true);
      unmapped.useToken("invalid-token");
      await unmapped.controller.signInWithProvider("google");
      expect(unmapped.native.signOut).toHaveBeenCalledOnce();
      expect(unmapped.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "sign-in-failed",
      });
    });

    it("rejects mismatched provider sign-in methods without invoking native flows", async () => {
      const sb = setup({ authProvider: "supabase", storageScope: SB_SCOPE });
      await sb.controller.start();
      await sb.controller.signIn();
      expect(sb.native.signInStart).not.toHaveBeenCalled();
      expect(sb.openExternal).not.toHaveBeenCalled();
      expect(sb.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "sign-in-failed",
      });

      const clerk = setup({ authProvider: "clerk" });
      await clerk.controller.start();
      await clerk.controller.signInWithProvider("google");
      expect(clerk.native.signInStart).not.toHaveBeenCalled();
      expect(clerk.openExternal).not.toHaveBeenCalled();
      expect(clerk.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "sign-in-failed",
      });
      await expect(clerk.controller.requestEmailCode("ada@example.com")).rejects.toThrow(
        "not enabled for this build's account provider",
      );
      await clerk.controller.signInWithPassword("ada@example.com", "fixture-password");
      expect(clerk.native.signInPassword).not.toHaveBeenCalled();
      expect(clerk.controller.getState()).toMatchObject({
        phase: "signed-out",
        notice: "sign-in-failed",
      });
    });
  });
});

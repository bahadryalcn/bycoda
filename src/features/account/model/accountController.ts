import { AccountApiError, type AccountClient } from "@bycoda/account-contracts";
import {
  clearAccountCache,
  clearDeviceId,
  readAccountCache,
  readDeviceId,
  writeAccountCache,
  writeDeviceId,
} from "./accountCache";
import { createAccountApi } from "./accountClient";
import {
  AccountNativeError,
  SUPABASE_OAUTH_PROVIDERS,
  toNativeError,
  type AccountNative,
  type NativeAuthProvider,
  type SupabaseOAuthProvider,
} from "./accountNative";
import {
  INITIAL_ACCOUNT_STATE,
  accountReducer,
  isSignedIn,
  type AccountEvent,
  type AccountState,
} from "./accountState";
import { buildDeviceRegistration } from "./deviceRegistration";

export type AccountControllerDeps = {
  native: AccountNative;
  openExternal: (url: string) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  /** Poll interval of the browser sign-in; default 1 s. */
  pollMs?: number;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
};

const REVALIDATE_MS = 60_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isNetworkFailure(error: unknown): boolean {
  return (
    (error instanceof AccountNativeError && error.kind === "offline") ||
    // fetch rejects with a TypeError when there is no response at all.
    (error instanceof TypeError && !(error instanceof AccountApiError))
  );
}

/**
 * Owns the account state of this window: start-up from the cache and the native session,
 * browser sign-in, device registration, sign-out and failure handling. Signed out is the
 * resting state; nothing here touches local sessions, projects or settings.
 */
export function createAccountController(deps: AccountControllerDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const pollMs = deps.pollMs ?? 1000;
  const storage = deps.storage;
  const listeners = new Set<() => void>();
  let state: AccountState = INITIAL_ACCOUNT_STATE;
  let authProvider: NativeAuthProvider = "clerk";
  let statusKnown = false;
  let storageScope: string | null = null;
  let baseUrl: string | null = null;
  let deviceId: string | null = null;
  let api: AccountClient | null = null;
  let activeSignIn: { handle: string | null; cancelled: boolean } | null = null;
  // Bumped whenever the session ends or a sign-in is given up. A verification that started
  // under an older value must not assign the device id, write the cache or change the state.
  let sessionEpoch = 0;
  // The start-up verification counts as the first attempt.
  let lastRevalidate = now();
  // True when the credential store holds a session that start-up could not confirm (offline,
  // service error, no usable cache). `revalidate` retries it instead of staying signed out.
  let unverifiedSession = false;
  /** Reads the phase after an await without TypeScript's stale narrowing of `state`. */
  const getPhase = (): AccountState["phase"] => state.phase;

  const dispatch = (event: AccountEvent) => {
    const next = accountReducer(state, event);
    if (next === state) return;
    state = next;
    for (const listener of Array.from(listeners)) listener();
  };

  const getAccessToken = async (): Promise<string | null> => {
    try {
      return (await deps.native.accessToken()).accessToken;
    } catch (error) {
      await handleFailure(error);
      return null;
    }
  };

  /** The contract client; null until the native status gave the API address. */
  function client(): AccountClient {
    if (!baseUrl) throw new AccountNativeError("notConfigured", "Account is not set up.");
    api ??= createAccountApi({
      baseUrl,
      getAccessToken,
      getDeviceId: () => deviceId,
      fetchImpl: deps.fetchImpl,
    });
    return api;
  }

  async function endSession(reason: "session-ended" | "device-revoked") {
    sessionEpoch += 1;
    unverifiedSession = false;
    deviceId = null;
    clearAccountCache(storage, storageScope);
    dispatch({ type: "session-ended", reason });
  }

  /** Classifies a failure. Returns after updating state; callers rethrow what is theirs. */
  async function handleFailure(error: unknown): Promise<void> {
    if (error instanceof AccountNativeError) {
      if (error.kind === "sessionExpired" || error.kind === "signedOut") {
        await endSession("session-ended");
      } else if (error.kind === "offline") {
        dispatch({ type: "offline" });
      }
    } else if (error instanceof AccountApiError && error.code === "account_deactivated") {
      await probeDeactivated(); // -- the account page shows the deactivated state.
    } else if (error instanceof AccountApiError && error.code === "device_revoked") {
      // Deactivation revokes every device; the account then answers without a device header.
      if (await probeDeactivated()) return;
      // Signed out remotely: forget the tokens too, local data stays.
      await deps.native.signOut().catch(() => undefined); // -- the session ends locally either way.
      await endSession("device-revoked");
    } else if (isNetworkFailure(error)) {
      dispatch({ type: "offline" });
    }
  }

  /** True when the account is deactivated: the view then stays signed in without a device. */
  async function probeDeactivated(): Promise<boolean> {
    const known = deviceId;
    const epoch = sessionEpoch;
    deviceId = null;
    try {
      const context = await client().getMe();
      if (epoch !== sessionEpoch) return false; // -- the session ended meanwhile; write nothing.
      if (context.user.status === "deactivated") {
        const verifiedAt = now();
        writeAccountCache({ context, deviceId: null, verifiedAt }, storage, storageScope);
        dispatch({ type: "verified", context, deviceId: null, now: verifiedAt });
        return true;
      }
    } catch {
      // -- the probe failing means the session is really gone; the caller signs out.
    }
    if (epoch === sessionEpoch) deviceId = known;
    return false;
  }

  /** Registers this computer; a stale `epoch` registers nothing and stores nothing. */
  async function registerDevice(
    userId: string,
    fresh: boolean,
    epoch: number,
  ): Promise<string | null> {
    const isSupabase = authProvider === "supabase";
    // Each Supabase device row is bound to one session; a fresh sign-in never replays a prior session's id.
    const known = isSupabase && fresh ? null : readDeviceId(userId, storage, storageScope);
    const info = await deps.native.deviceInfo();
    if (epoch !== sessionEpoch) return isSupabase ? null : known;
    const attempt = (id: string | null) =>
      client().registerDevice({ body: buildDeviceRegistration(info, id) });
    const remember = (id: string): string => {
      if (epoch === sessionEpoch) writeDeviceId(userId, id, storage, storageScope);
      return id;
    };
    try {
      return remember((await attempt(known)).id);
    } catch (error) {
      // After a fresh Clerk sign-in a revoked id is simply replaced by a new device.
      if (
        !isSupabase &&
        epoch === sessionEpoch &&
        fresh &&
        known &&
        error instanceof AccountApiError &&
        error.code === "device_revoked"
      ) {
        return remember((await attempt(null)).id);
      }
      throw error;
    }
  }

  /**
   * Confirms the session with the service, registers this device and caches the result.
   * When the session ended or the sign-in was cancelled meanwhile it resolves quietly without
   * touching the device id, the cache or the state, and its failures are not reported.
   */
  async function verify(fresh: boolean): Promise<void> {
    const epoch = sessionEpoch;
    try {
      await verifyUnder(epoch, fresh);
    } catch (error) {
      if (epoch === sessionEpoch) throw error;
    }
  }

  async function verifyUnder(epoch: number, fresh: boolean): Promise<void> {
    const isSupabase = authProvider === "supabase";
    if (isSupabase && fresh) deviceId = null;
    let context: Awaited<ReturnType<AccountClient["getMe"]>>;
    try {
      context = await client().getMe();
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      if (
        isSupabase &&
        error instanceof AccountApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        const previousUserId = state.phase === "signed-in" ? state.context.user.id : null;
        if (error.code === "device_revoked") {
          deviceId = null;
          if (previousUserId) clearDeviceId(previousUserId, storage, storageScope);
          throw error;
        }
        if (error.code !== "account_deactivated") {
          deviceId = null;
          if (previousUserId) clearDeviceId(previousUserId, storage, storageScope);
          if (!fresh && state.phase === "signed-in") {
            await endSession("session-ended");
            return;
          }
        }
      }
      throw error;
    }
    if (epoch !== sessionEpoch) return;
    if (!isSupabase) {
      deviceId = readDeviceId(context.user.id, storage, storageScope);
    }
    // A deactivated account has no live device; it registers a new one when it is reactivated.
    if (context.user.status === "deactivated") {
      deviceId = null;
      if (isSupabase) clearDeviceId(context.user.id, storage, storageScope);
      const verifiedAt = now();
      writeAccountCache({ context, deviceId, verifiedAt }, storage, storageScope);
      dispatch({ type: "verified", context, deviceId, now: verifiedAt });
      return;
    }
    if (isSupabase && fresh) {
      clearDeviceId(context.user.id, storage, storageScope);
    }
    let registered: string | null = isSupabase ? null : deviceId;
    try {
      registered = await registerDevice(context.user.id, fresh, epoch);
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      if (isSupabase) {
        deviceId = null;
        if (
          error instanceof AccountApiError &&
          (error.status === 401 || error.status === 403 || error.status === 409)
        ) {
          clearDeviceId(context.user.id, storage, storageScope);
        }
      }
      if (error instanceof AccountApiError && error.code === "device_revoked") throw error;
      if (isSupabase && error instanceof AccountApiError && error.status === 401) {
        if (!fresh && state.phase === "signed-in") {
          await endSession("session-ended");
          return;
        }
        throw error;
      }
      // Registration is retried at the next start; the account view itself is verified.
    }
    if (epoch !== sessionEpoch) return;
    deviceId = registered;
    const verifiedAt = now();
    writeAccountCache({ context, deviceId, verifiedAt }, storage, storageScope);
    dispatch({ type: "verified", context, deviceId, now: verifiedAt });
  }

  const WRONG_PROVIDER_MESSAGE =
    "This sign-in method is not enabled for this build's account provider.";

  async function finishDirectSignIn(authenticate: () => Promise<void>): Promise<void> {
    if (state.phase !== "signed-out") return;
    if ((await ensureStatusBeforeSignIn()) === "handled") return;
    if (authProvider !== "supabase") {
      dispatch({ type: "sign-in-requested" });
      dispatch({ type: "sign-in-failed", message: WRONG_PROVIDER_MESSAGE });
      return;
    }
    dispatch({ type: "sign-in-requested" });
    const flow = { handle: null as string | null, cancelled: false };
    activeSignIn = flow;
    let authenticated = false;
    try {
      await authenticate();
      authenticated = true;
      unverifiedSession = false;
      if (flow.cancelled) {
        await deps.native.signOut().catch(() => undefined);
        return;
      }
      baseUrl ??= (await deps.native.status()).apiBaseUrl;
      if (flow.cancelled) return;
      await verify(true);
    } catch (error) {
      if (
        authenticated &&
        error instanceof AccountApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        await deps.native.signOut().catch(() => undefined);
      }
      if (flow.cancelled) return;
      const native = toNativeError(error);
      dispatch({
        type: "sign-in-failed",
        message: error instanceof AccountApiError ? error.message : native.message,
      });
    } finally {
      if (activeSignIn === flow) activeSignIn = null;
    }
  }

  async function runBrowserSignIn(
    start: () => Promise<{ handle: string; authorizeUrl: string }>,
    cleanupOnReject: boolean,
  ): Promise<void> {
    dispatch({ type: "sign-in-requested" });
    const flow = { handle: null as string | null, cancelled: false };
    activeSignIn = flow;
    let authenticated = false;
    try {
      const started = await start();
      flow.handle = started.handle;
      if (flow.cancelled) {
        await deps.native.signInCancel(started.handle);
        return;
      }
      await deps.openExternal(started.authorizeUrl);
      for (;;) {
        await sleep(pollMs);
        if (flow.cancelled) return;
        const poll = await deps.native.signInPoll(started.handle);
        if (poll.status === "pending") continue;
        if (poll.status === "done") {
          flow.handle = null;
          authenticated = true;
          unverifiedSession = false;
          break;
        }
        if (poll.status === "denied") dispatch({ type: "sign-in-declined" });
        else if (poll.status === "cancelled") dispatch({ type: "sign-in-cancelled" });
        else dispatch({ type: "sign-in-failed", message: poll.error?.message ?? null });
        return;
      }
      // A cancel that arrived while the last poll was in flight must not register a device.
      if (flow.cancelled) {
        if (cleanupOnReject) await deps.native.signOut().catch(() => undefined);
        return;
      }
      baseUrl ??= (await deps.native.status()).apiBaseUrl;
      if (flow.cancelled) {
        if (cleanupOnReject) await deps.native.signOut().catch(() => undefined);
        return;
      }
      await verify(true);
    } catch (error) {
      if (flow.handle && !flow.cancelled) {
        await deps.native.signInCancel(flow.handle).catch(() => undefined); // -- keep the original sign-in error.
      }
      if (
        cleanupOnReject &&
        authenticated &&
        error instanceof AccountApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        await deps.native.signOut().catch(() => undefined);
      }
      if (flow.cancelled) return;
      const native = toNativeError(error);
      dispatch({
        type: "sign-in-failed",
        message: error instanceof AccountApiError ? error.message : native.message,
      });
    } finally {
      if (activeSignIn === flow) activeSignIn = null;
    }
  }

  /**
   * Reads native configuration and session state, updates provider/scope/API URL and hydrates any
   * scoped cache. Returns true when a stored session should be verified with the service.
   */
  async function initializeFromStatus(epoch: number): Promise<boolean> {
    const status = await deps.native.status();
    if (epoch !== sessionEpoch) return false;
    statusKnown = true;
    if (!status.configured) {
      unverifiedSession = false;
      dispatch({ type: "unavailable" });
      return false;
    }
    authProvider = status.authProvider ?? "clerk";
    storageScope = status.storageScope ?? null;
    if (baseUrl !== status.apiBaseUrl) {
      baseUrl = status.apiBaseUrl;
      api = null;
    }
    if (!status.signedIn) {
      unverifiedSession = false;
      clearAccountCache(storage, storageScope);
      dispatch({ type: "no-session" });
      return false;
    }
    const cached = readAccountCache(now(), storage, storageScope);
    if (cached) {
      deviceId = cached.deviceId;
      dispatch({ type: "cached", ...cached });
    }
    return true;
  }

  /**
   * When startup status failed, the build's auth provider and stored session are still unknown.
   * Re-read status before starting a sign-in so an existing session is recovered instead of
   * launching the default Clerk flow against a Supabase build.
   */
  async function ensureStatusBeforeSignIn(): Promise<"proceed" | "handled"> {
    if (statusKnown) return "proceed";
    const epoch = sessionEpoch;
    dispatch({ type: "sign-in-requested" });
    const flow = { handle: null as string | null, cancelled: false };
    activeSignIn = flow;
    try {
      const shouldVerify = await initializeFromStatus(epoch);
      if (epoch !== sessionEpoch || flow.cancelled) return "handled";
      if (!shouldVerify) {
        return getPhase() === "signed-out" ? "proceed" : "handled";
      }
      await verify(false);
      if (epoch === sessionEpoch) unverifiedSession = false;
      return "handled";
    } catch (error) {
      await handleFailure(error);
      if (epoch !== sessionEpoch || flow.cancelled) return "handled";
      if (getPhase() === "signed-in") {
        unverifiedSession = false;
      } else {
        unverifiedSession = true;
        const native = toNativeError(error);
        if (getPhase() === "signing-in") {
          dispatch({
            type: "sign-in-failed",
            message: error instanceof AccountApiError ? error.message : native.message,
          });
        } else if (getPhase() === "starting") {
          dispatch({ type: "no-session" });
        }
      }
      return "handled";
    } finally {
      if (activeSignIn === flow) activeSignIn = null;
    }
  }

  return {
    getState: (): AccountState => state,
    getAuthProvider: (): NativeAuthProvider => authProvider,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The contract client for screens; throws `notConfigured` before `start`. */
    api: client,

    /** Reads the native session and the cache, then confirms with the service when it can. */
    async start(): Promise<void> {
      const epoch = sessionEpoch;
      try {
        const shouldVerify = await initializeFromStatus(epoch);
        if (!shouldVerify || epoch !== sessionEpoch) return;
        await verify(false);
        if (epoch === sessionEpoch) unverifiedSession = false;
      } catch (error) {
        await handleFailure(error);
        if (epoch !== sessionEpoch) return;
        // Offline with no cached view: stay usable signed out; `revalidate` retries the
        // stored session when the window is focused or the network returns.
        if (getPhase() === "starting") {
          unverifiedSession = true;
          dispatch({ type: "no-session" });
        }
      }
    },

    /** Runs the browser sign-in (Clerk OIDC) and resolves when it ends, successfully or not. */
    async signIn(): Promise<void> {
      if (state.phase !== "signed-out") return;
      if ((await ensureStatusBeforeSignIn()) === "handled") return;
      if (authProvider !== "clerk") {
        dispatch({ type: "sign-in-requested" });
        dispatch({ type: "sign-in-failed", message: WRONG_PROVIDER_MESSAGE });
        return;
      }
      await runBrowserSignIn(() => deps.native.signInStart(), false);
    },

    /** Runs opt-in Supabase PKCE browser OAuth for an allowlisted provider (Google, Apple, GitHub). */
    async signInWithProvider(provider: SupabaseOAuthProvider): Promise<void> {
      if (state.phase !== "signed-out") return;
      if ((await ensureStatusBeforeSignIn()) === "handled") return;
      if (authProvider !== "supabase" || !SUPABASE_OAUTH_PROVIDERS.includes(provider)) {
        dispatch({ type: "sign-in-requested" });
        dispatch({ type: "sign-in-failed", message: WRONG_PROVIDER_MESSAGE });
        return;
      }
      await runBrowserSignIn(() => deps.native.signInStart(provider), true);
    },

    /** Sends an email OTP code via opt-in Supabase GoTrue `/auth/v1/otp`. */
    async requestEmailCode(email: string): Promise<void> {
      if (authProvider !== "supabase" || !deps.native.signInOtpStart) {
        throw new AccountNativeError("failed", WRONG_PROVIDER_MESSAGE);
      }
      await deps.native.signInOtpStart(email);
    },

    /** Verifies an email OTP code via opt-in Supabase GoTrue `/auth/v1/verify`. */
    async verifyEmailCode(email: string, code: string): Promise<void> {
      await finishDirectSignIn(async () => {
        if (!deps.native.signInOtpVerify) {
          throw new AccountNativeError("failed", WRONG_PROVIDER_MESSAGE);
        }
        await deps.native.signInOtpVerify(email, code);
      });
    },

    /** Signs in with email and password via opt-in Supabase GoTrue `/auth/v1/token?grant_type=password`. */
    async signInWithPassword(email: string, password: string): Promise<void> {
      await finishDirectSignIn(async () => {
        if (!deps.native.signInPassword) {
          throw new AccountNativeError("failed", WRONG_PROVIDER_MESSAGE);
        }
        await deps.native.signInPassword(email, password);
      });
    },

    /** Gives up a running sign-in and frees any local loopback port. */
    async cancelSignIn(): Promise<void> {
      const flow = activeSignIn;
      if (!flow) return;
      flow.cancelled = true;
      sessionEpoch += 1;
      dispatch({ type: "sign-in-cancelled" });
      if (flow.handle) await deps.native.signInCancel(flow.handle).catch(() => undefined); // -- already gone is fine.
    },

    /** Forgets the tokens and the cached view. Sessions, projects and settings are untouched. */
    async signOut(): Promise<void> {
      await deps.native.signOut();
      // No await between the bump and the clearing: a verification still in flight is stale
      // from here on and cannot write the account back.
      sessionEpoch += 1;
      deviceId = null;
      clearAccountCache(storage, storageScope);
      dispatch({ type: "signed-out" });
    },

    /** Deactivates the account (data kept, devices signed out) and keeps the view signed in. */
    async deactivate(reason?: string): Promise<void> {
      await client().deactivateAccount({ body: reason ? { reason } : {} });
      deviceId = null;
      await verify(false);
    },

    /** Restores a deactivated account and registers this computer again. */
    async reactivate(): Promise<void> {
      await client().reactivateAccount();
      await verify(true);
    },

    /** Re-confirms an open account view, for example when the window regains focus. */
    async refresh(): Promise<void> {
      if (!isSignedIn(state)) return;
      try {
        await verify(false);
      } catch (error) {
        await handleFailure(error);
      }
    },

    /**
     * Re-confirms a view shown from the cache or marked stale after a failure, at most once a
     * minute. The service calls it on window focus and when the network returns, so the view
     * does not stay "saved hours ago" while the computer is online.
     */
    async revalidate(): Promise<void> {
      if (unverifiedSession && state.phase === "signed-out" && !activeSignIn) {
        if (now() - lastRevalidate < REVALIDATE_MS) return;
        lastRevalidate = now();
        const epoch = sessionEpoch;
        dispatch({ type: "restore-requested" });
        try {
          const shouldVerify = statusKnown ? true : await initializeFromStatus(epoch);
          if (!shouldVerify || epoch !== sessionEpoch) return;
          await verify(false);
        } catch (error) {
          await handleFailure(error);
        }
        if (epoch !== sessionEpoch) return;
        // `dispatch` and `verify` replaced `state`; the narrowing to "signed-out" above is stale.
        if (getPhase() === "starting") dispatch({ type: "no-session" });
        else unverifiedSession = false;
        return;
      }
      if (!isSignedIn(state) || !state.stale || now() - lastRevalidate < REVALIDATE_MS) return;
      lastRevalidate = now();
      try {
        await verify(false);
      } catch (error) {
        await handleFailure(error);
      }
    },

    /** Reports failures of screen-level calls (revoked device, expired session, offline). */
    handleFailure,
  };
}

export type AccountController = ReturnType<typeof createAccountController>;

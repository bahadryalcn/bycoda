import { describe, expect, it, vi } from "vitest";
import {
  clearDeviceId,
  readAccountCache,
  readDeviceId,
  writeAccountCache,
  writeDeviceId,
} from "./accountCache";
import { createAccountController } from "./accountController";
import {
  AccountNativeError,
  type AccountNative,
  type NativeAuthProvider,
  type SignInPoll,
  type SupabaseOAuthProvider,
} from "./accountNative";
import { ACCOUNT_CONTEXT, memoryStorage } from "./testFixtures";

const SB_SCOPE = "supabase:bycoda:staging:https://api.test:https://auth.test/auth/v1";
const USER_ID = ACCOUNT_CONTEXT.user.id;

type RecordedRequest = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
};

type ServerDevice = {
  id: string;
  userId: string;
  sessionId: string | null;
  kind: "desktop" | "mobile";
  name: string;
  platform: string;
  osVersion: string;
  appVersion: string;
  channel: string;
  revokedAt: string | null;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse(status, { error: { code, message, requestId: "req_test" } });
}

/**
 * In-memory server enforcing the B2 cloud-api Supabase device-binding contract
 * (middleware.ts + devices/routes.ts + devices/service.ts) and Clerk parity.
 */
function createB2Harness(
  options: {
    authProvider?: NativeAuthProvider;
    storageScope?: string | null;
    signedIn?: boolean;
    sessionId?: string;
    storage?: Record<string, string>;
    devices?: ServerDevice[];
    revokedSessions?: string[];
    devicesEnabled?: boolean;
    deviceLimit?: number;
  } = {},
) {
  const authProvider = options.authProvider ?? "supabase";
  const storageScope =
    options.storageScope !== undefined
      ? options.storageScope
      : authProvider === "supabase"
        ? SB_SCOPE
        : null;

  const devices = new Map<string, ServerDevice>(
    (options.devices ?? []).map((device) => [device.id, { ...device }]),
  );
  const revokedSessions = new Set<string>(options.revokedSessions ?? []);
  const requests: RecordedRequest[] = [];
  let nextDeviceNum = devices.size + 1;
  let signedIn = options.signedIn ?? false;
  let sessionId = options.sessionId ?? "session-1";
  let devicesEnabled = options.devicesEnabled ?? true;
  let deviceLimit = options.deviceLimit ?? 10;

  const toDto = (device: ServerDevice, currentId: string | null) => ({
    id: device.id,
    name: device.name,
    platform: device.platform,
    osVersion: device.osVersion,
    appVersion: device.appVersion,
    channel: device.channel,
    kind: device.kind,
    createdAt: "2026-11-08T10:00:00.000Z",
    lastSeenAt: "2026-11-08T10:00:00.000Z",
    revokedAt: device.revokedAt,
    ...(currentId !== undefined ? { current: device.id === currentId } : {}),
  });

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k] = v;
      }
    }
    const body =
      typeof init?.body === "string" && init.body.length > 0
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : null;
    requests.push({ method, path: url.pathname, headers, body });

    const auth = headers.Authorization ?? headers.authorization ?? "";
    const tokenSession = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!tokenSession) return errorResponse(401, "unauthorized", "Unauthorized");

    const rawDeviceHeader = headers["X-Bycoda-Device"] ?? headers["x-bycoda-device"];
    const isDeviceRegistration = method === "POST" && url.pathname === "/v1/devices";
    const deviceOptional = isDeviceRegistration || (method === "GET" && url.pathname === "/v1/me");

    if (authProvider === "supabase") {
      if (revokedSessions.has(tokenSession)) {
        return errorResponse(401, "device_revoked", "This device was signed out");
      }
      const bound = [...devices.values()].find((d) => d.sessionId === tokenSession) ?? null;
      if (bound?.revokedAt) {
        return errorResponse(401, "device_revoked", "This device was signed out");
      }
      if (bound) {
        if (rawDeviceHeader !== undefined) {
          const trimmed = rawDeviceHeader.trim();
          if (!trimmed || trimmed !== bound.id) {
            const owned = devices.get(trimmed);
            if (owned?.revokedAt) {
              return errorResponse(401, "device_revoked", "This device was signed out");
            }
            return errorResponse(403, "forbidden", "Device header does not match this session");
          }
        } else if (!deviceOptional) {
          return errorResponse(400, "validation_failed", "X-Bycoda-Device header is required");
        }
      } else if (rawDeviceHeader !== undefined && !isDeviceRegistration) {
        const trimmed = rawDeviceHeader.trim();
        const owned = devices.get(trimmed);
        if (owned?.revokedAt) {
          return errorResponse(401, "device_revoked", "This device was signed out");
        }
        return errorResponse(403, "forbidden", "Device header is not bound to this session");
      }

      if (method === "GET" && url.pathname === "/v1/me") {
        return jsonResponse(200, ACCOUNT_CONTEXT);
      }

      if (isDeviceRegistration) {
        const reqDeviceId = typeof body?.deviceId === "string" ? body.deviceId : undefined;
        if (
          rawDeviceHeader !== undefined &&
          reqDeviceId &&
          rawDeviceHeader.trim() !== reqDeviceId
        ) {
          return errorResponse(
            403,
            "forbidden",
            "Device header does not match registration deviceId",
          );
        }
        const kind = (body?.kind === "mobile" ? "mobile" : "desktop") as "desktop" | "mobile";
        if (bound) {
          if (bound.kind !== kind) {
            return errorResponse(403, "forbidden", "Session device kind cannot be changed");
          }
          if (reqDeviceId && reqDeviceId !== bound.id) {
            const requested = devices.get(reqDeviceId);
            if (requested?.revokedAt) {
              return errorResponse(401, "device_revoked", "This device was signed out");
            }
            return errorResponse(403, "forbidden", "Session is already bound to another device");
          }
          bound.name = String(body?.name ?? bound.name);
          return jsonResponse(200, toDto(bound, bound.id));
        }

        const existing = reqDeviceId ? devices.get(reqDeviceId) : undefined;
        if (existing?.revokedAt) {
          return errorResponse(401, "device_revoked", "This device was signed out");
        }
        if (existing) {
          if (existing.kind !== kind) {
            return errorResponse(403, "forbidden", "Device kind cannot be changed");
          }
          if (existing.sessionId !== null) {
            return errorResponse(403, "forbidden", "Device is bound to another session");
          }
          existing.sessionId = tokenSession;
          existing.name = String(body?.name ?? existing.name);
          return jsonResponse(200, toDto(existing, existing.id));
        }

        if (!devicesEnabled) {
          return errorResponse(403, "forbidden", "Devices are not enabled for this account");
        }
        const activeCount = [...devices.values()].filter((d) => !d.revokedAt).length;
        if (activeCount >= deviceLimit) {
          return errorResponse(
            409,
            "conflict",
            `Device limit reached (${deviceLimit}). Sign out another device first.`,
          );
        }
        const created: ServerDevice = {
          id: `dev_${nextDeviceNum++}`,
          userId: USER_ID,
          sessionId: tokenSession,
          kind,
          name: String(body?.name ?? "Ada laptop"),
          platform: String(body?.platform ?? "windows"),
          osVersion: String(body?.osVersion ?? "Windows 11"),
          appVersion: String(body?.appVersion ?? "0.7.5"),
          channel: String(body?.channel ?? "stable"),
          revokedAt: null,
        };
        devices.set(created.id, created);
        return jsonResponse(200, toDto(created, created.id));
      }

      if (method === "GET" && url.pathname === "/v1/devices") {
        const currentId = bound?.id ?? null;
        return jsonResponse(200, {
          items: [...devices.values()].map((d) => toDto(d, currentId)),
        });
      }

      return errorResponse(404, "not_found", "Not found");
    }

    // Clerk contract
    if (rawDeviceHeader) {
      const owned = devices.get(rawDeviceHeader);
      if (owned?.revokedAt && !isDeviceRegistration) {
        return errorResponse(401, "device_revoked", "This device was signed out");
      }
    }
    if (method === "GET" && url.pathname === "/v1/me") {
      return jsonResponse(200, ACCOUNT_CONTEXT);
    }
    if (isDeviceRegistration) {
      const reqDeviceId = typeof body?.deviceId === "string" ? body.deviceId : undefined;
      const existing = reqDeviceId ? devices.get(reqDeviceId) : undefined;
      if (existing?.revokedAt) {
        return errorResponse(401, "device_revoked", "This device was signed out");
      }
      if (existing) {
        existing.name = String(body?.name ?? existing.name);
        return jsonResponse(200, toDto(existing, existing.id));
      }
      const created: ServerDevice = {
        id: `dev_${nextDeviceNum++}`,
        userId: USER_ID,
        sessionId: null,
        kind: "desktop",
        name: String(body?.name ?? "Ada laptop"),
        platform: String(body?.platform ?? "windows"),
        osVersion: String(body?.osVersion ?? "Windows 11"),
        appVersion: String(body?.appVersion ?? "0.7.5"),
        channel: String(body?.channel ?? "stable"),
        revokedAt: null,
      };
      devices.set(created.id, created);
      return jsonResponse(200, toDto(created, created.id));
    }
    if (method === "GET" && url.pathname === "/v1/devices") {
      return jsonResponse(200, {
        items: [...devices.values()].map((d) => toDto(d, rawDeviceHeader ?? null)),
      });
    }
    return errorResponse(404, "not_found", "Not found");
  }) as typeof fetch;

  const native = {
    status: vi.fn(async () => ({
      configured: true,
      signedIn,
      apiBaseUrl: "https://api.test",
      environment: "staging" as const,
      authProvider,
      storageScope,
    })),
    signInStart: vi.fn(async (_provider?: SupabaseOAuthProvider) => {
      signedIn = true;
      return { handle: "h1", authorizeUrl: "https://auth.test/authorize", expiresIn: 300 };
    }),
    signInPoll: vi.fn(async (): Promise<SignInPoll> => ({ status: "done" })),
    signInCancel: vi.fn(async () => undefined),
    signInPassword: vi.fn(async () => {
      signedIn = true;
    }),
    signInOtpStart: vi.fn(async () => undefined),
    signInOtpVerify: vi.fn(async () => {
      signedIn = true;
    }),
    accessToken: vi.fn(async () => {
      if (!signedIn) throw new AccountNativeError("signedOut", "Signed out.");
      return { accessToken: sessionId, expiresAt: Date.now() + 3_600_000 };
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

  const storage = memoryStorage(options.storage);
  const clock = 10 * 86_400_000;
  const makeController = () =>
    createAccountController({
      native,
      openExternal: vi.fn(async () => undefined),
      fetchImpl,
      storage,
      now: () => clock,
      sleep: async () => undefined,
    });

  return {
    controller: makeController(),
    makeController,
    native,
    storage,
    requests,
    devices,
    revokedSessions,
    storageScope,
    clock,
    setSessionId: (next: string) => {
      sessionId = next;
    },
    setSignedIn: (next: boolean) => {
      signedIn = next;
    },
    setDevicesEnabled: (next: boolean) => {
      devicesEnabled = next;
    },
    setDeviceLimit: (next: number) => {
      deviceLimit = next;
    },
    revokeDevice: (id: string) => {
      const target = devices.get(id);
      if (!target) return;
      target.revokedAt = "2026-11-08T10:05:00.000Z";
      if (target.sessionId) revokedSessions.add(target.sessionId);
    },
  };
}

describe("clearDeviceId storage helper", () => {
  it("clears only the targeted user within its scope and preserves other users and scopes", () => {
    const storage = memoryStorage();
    writeDeviceId("usr_1", "dev_clerk", storage, null);
    writeDeviceId("usr_1", "dev_sb_1", storage, SB_SCOPE);
    writeDeviceId("usr_2", "dev_sb_2", storage, SB_SCOPE);

    clearDeviceId("usr_1", storage, SB_SCOPE);
    expect(readDeviceId("usr_1", storage, SB_SCOPE)).toBeNull();
    expect(readDeviceId("usr_2", storage, SB_SCOPE)).toBe("dev_sb_2");
    expect(readDeviceId("usr_1", storage, null)).toBe("dev_clerk");

    clearDeviceId("usr_2", storage, SB_SCOPE);
    expect(readDeviceId("usr_2", storage, SB_SCOPE)).toBeNull();
    expect(storage.data.has(`bycoda.account.devices.v1:${SB_SCOPE}`)).toBe(false);
    expect(readDeviceId("usr_1", storage, null)).toBe("dev_clerk");
  });
});

describe("B2 Supabase session-bound device registration and verification", () => {
  it("never replays previous session X-Bycoda-Device or body.deviceId on fresh same-user re-login", async () => {
    const h = createB2Harness({ sessionId: "sb-session-1" });
    await h.controller.start();
    await h.controller.signInWithPassword("ada@example.com", "pw");

    const firstState = h.controller.getState();
    expect(firstState).toMatchObject({ phase: "signed-in", stale: false });
    if (firstState.phase !== "signed-in") throw new Error("expected signed-in");
    const firstDeviceId = firstState.deviceId;
    expect(firstDeviceId).toBe("dev_1");
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBe("dev_1");

    // Local sign-out leaves dev_1 still live and bound to sb-session-1 on the server.
    await h.controller.signOut();
    expect(h.devices.get("dev_1")?.revokedAt).toBeNull();
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBe("dev_1");

    // Fresh same-user re-login with a brand-new Supabase session (password + OAuth paths).
    h.requests.length = 0;
    h.setSessionId("sb-session-2");
    await h.controller.signInWithProvider("google");

    const getMeReq = h.requests.find((r) => r.method === "GET" && r.path === "/v1/me");
    const registerReq = h.requests.find((r) => r.method === "POST" && r.path === "/v1/devices");
    expect(getMeReq?.headers["X-Bycoda-Device"]).toBeUndefined();
    expect(registerReq?.headers["X-Bycoda-Device"]).toBeUndefined();
    expect(registerReq?.body?.deviceId).toBeUndefined();

    const secondState = h.controller.getState();
    expect(secondState).toMatchObject({ phase: "signed-in", deviceId: "dev_2", stale: false });
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBe("dev_2");
    expect(readAccountCache(h.clock, h.storage, SB_SCOPE)?.deviceId).toBe("dev_2");

    await h.controller.api().listDevices();
    expect(h.requests.at(-1)?.headers["X-Bycoda-Device"]).toBe("dev_2");
  });

  it("restores and refreshes the same device when restarting with the same Supabase session", async () => {
    const h = createB2Harness({ sessionId: "sb-session-1" });
    await h.controller.start();
    await h.controller.signInWithPassword("ada@example.com", "pw");
    expect(h.devices.size).toBe(1);

    // Restart with cache intact and same session.
    h.requests.length = 0;
    const restoredWithCache = h.makeController();
    await restoredWithCache.start();
    expect(restoredWithCache.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: "dev_1",
      stale: false,
    });
    expect(h.devices.size).toBe(1);
    const cachedMe = h.requests.find((r) => r.method === "GET" && r.path === "/v1/me");
    const cachedReg = h.requests.find((r) => r.method === "POST" && r.path === "/v1/devices");
    expect(cachedMe?.headers["X-Bycoda-Device"]).toBe("dev_1");
    expect(cachedReg?.headers["X-Bycoda-Device"]).toBe("dev_1");
    expect(cachedReg?.body?.deviceId).toBe("dev_1");

    // Restart with cache missing (expired/cleared) but stored deviceId still present for same session.
    h.storage.removeItem(`bycoda.account.cache.v1:${SB_SCOPE}`);
    h.requests.length = 0;
    const restoredNoCache = h.makeController();
    await restoredNoCache.start();
    expect(restoredNoCache.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: "dev_1",
      stale: false,
    });
    expect(h.devices.size).toBe(1);
    await restoredNoCache.api().listDevices();
    expect(h.requests.at(-1)?.headers["X-Bycoda-Device"]).toBe("dev_1");

    // Restart with both cache and stored deviceId missing: server re-resolves the session's bound device.
    h.storage.removeItem(`bycoda.account.cache.v1:${SB_SCOPE}`);
    clearDeviceId(USER_ID, h.storage, SB_SCOPE);
    const restoredCleanStorage = h.makeController();
    await restoredCleanStorage.start();
    expect(restoredCleanStorage.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: "dev_1",
      stale: false,
    });
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBe("dev_1");
    expect(h.devices.size).toBe(1);
  });

  it("handles revoked device id on restore without retrying and allows clean re-login under a new session", async () => {
    const h = createB2Harness({
      signedIn: true,
      sessionId: "sb-session-unbound",
      devices: [
        {
          id: "dev_revoked",
          userId: USER_ID,
          sessionId: "sb-session-old",
          kind: "desktop",
          name: "Old PC",
          platform: "windows",
          osVersion: "Windows 11",
          appVersion: "0.7.5",
          channel: "stable",
          revokedAt: "2026-11-08T09:00:00.000Z",
        },
      ],
    });
    writeDeviceId(USER_ID, "dev_revoked", h.storage, SB_SCOPE);

    await h.controller.start();

    // POST /v1/devices returned 401 device_revoked and was NOT retried without deviceId.
    const regCalls = h.requests.filter((r) => r.method === "POST" && r.path === "/v1/devices");
    expect(regCalls).toHaveLength(1);
    expect(regCalls[0]?.body?.deviceId).toBe("dev_revoked");
    expect(h.native.signOut).toHaveBeenCalledOnce();
    expect(h.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "device-revoked",
    });
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBeNull();

    // Even if a revoked id is still present in storage before a fresh sign-in, fresh sign-in ignores it.
    writeDeviceId(USER_ID, "dev_revoked", h.storage, SB_SCOPE);
    h.requests.length = 0;
    h.setSessionId("sb-session-fresh");
    await h.controller.signInWithPassword("ada@example.com", "pw");

    const freshMe = h.requests.find((r) => r.method === "GET" && r.path === "/v1/me");
    const freshReg = h.requests.find((r) => r.method === "POST" && r.path === "/v1/devices");
    expect(freshMe?.headers["X-Bycoda-Device"]).toBeUndefined();
    expect(freshReg?.headers["X-Bycoda-Device"]).toBeUndefined();
    expect(freshReg?.body?.deviceId).toBeUndefined();
    expect(h.controller.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: "dev_2",
      stale: false,
    });

    // If a fresh sign-in's own Supabase session is already revoked on POST /v1/devices, it fails closed without retry.
    const revokedFresh = createB2Harness({
      sessionId: "sb-session-revoked",
      revokedSessions: ["sb-session-revoked"],
    });
    await revokedFresh.controller.start();
    await revokedFresh.controller.signInWithPassword("ada@example.com", "pw");
    expect(revokedFresh.requests.filter((r) => r.path === "/v1/devices")).toHaveLength(0);
    expect(revokedFresh.native.signOut).toHaveBeenCalledOnce();
    expect(revokedFresh.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "sign-in-failed",
    });
  });

  it("does not bypass 403 or silently retain working device privileges when registration is rejected on restore", async () => {
    const h = createB2Harness({
      signedIn: true,
      sessionId: "sb-session-2",
      devices: [
        {
          id: "dev_other_session",
          userId: USER_ID,
          sessionId: "sb-session-1",
          kind: "desktop",
          name: "Other PC",
          platform: "windows",
          osVersion: "Windows 11",
          appVersion: "0.7.5",
          channel: "stable",
          revokedAt: null,
        },
      ],
    });
    // Stored deviceId belongs to sb-session-1; sb-session-2 is unbound, so POST /v1/devices returns 403.
    writeDeviceId(USER_ID, "dev_other_session", h.storage, SB_SCOPE);

    await h.controller.start();

    const regCalls = h.requests.filter((r) => r.method === "POST" && r.path === "/v1/devices");
    expect(regCalls).toHaveLength(1);
    expect(h.controller.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: null,
      stale: false,
    });
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBeNull();
    expect(readAccountCache(h.clock, h.storage, SB_SCOPE)?.deviceId).toBeNull();

    // Subsequent requests do NOT send the rejected device header.
    await h.controller.api().listDevices();
    expect(h.requests.at(-1)?.headers["X-Bycoda-Device"]).toBeUndefined();
  });

  it("does not bypass 403 or retain stale cached device privileges when getMe rejects cached X-Bycoda-Device", async () => {
    const h = createB2Harness({
      signedIn: true,
      sessionId: "sb-session-2",
      devices: [
        {
          id: "dev_other_session",
          userId: USER_ID,
          sessionId: "sb-session-1",
          kind: "desktop",
          name: "Other PC",
          platform: "windows",
          osVersion: "Windows 11",
          appVersion: "0.7.5",
          channel: "stable",
          revokedAt: null,
        },
      ],
    });
    writeAccountCache(
      { context: ACCOUNT_CONTEXT, deviceId: "dev_other_session", verifiedAt: h.clock },
      h.storage,
      SB_SCOPE,
    );
    writeDeviceId(USER_ID, "dev_other_session", h.storage, SB_SCOPE);

    await h.controller.start();

    // Single GET /v1/me failed with 403; no retry without X-Bycoda-Device and no registration attempt.
    expect(h.requests.filter((r) => r.path === "/v1/me")).toHaveLength(1);
    expect(h.requests.filter((r) => r.path === "/v1/devices")).toHaveLength(0);
    expect(h.controller.getState()).toMatchObject({
      phase: "signed-out",
      notice: "session-ended",
    });
    expect(readAccountCache(h.clock, h.storage, SB_SCOPE)).toBeNull();
    expect(readDeviceId(USER_ID, h.storage, SB_SCOPE)).toBeNull();
  });

  it("clears prior device privileges when fresh Supabase registration is rejected with 403 or 409", async () => {
    const forbidden = createB2Harness({
      sessionId: "sb-session-2",
      devicesEnabled: false,
    });
    writeDeviceId(USER_ID, "dev_prev", forbidden.storage, SB_SCOPE);
    await forbidden.controller.start();
    await forbidden.controller.signInWithPassword("ada@example.com", "pw");

    expect(forbidden.requests.filter((r) => r.path === "/v1/devices")).toHaveLength(1);
    expect(
      forbidden.requests.find((r) => r.path === "/v1/devices")?.body?.deviceId,
    ).toBeUndefined();
    expect(forbidden.controller.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: null,
      stale: false,
    });
    expect(readDeviceId(USER_ID, forbidden.storage, SB_SCOPE)).toBeNull();
    expect(readAccountCache(forbidden.clock, forbidden.storage, SB_SCOPE)?.deviceId).toBeNull();

    const limitHit = createB2Harness({
      sessionId: "sb-session-3",
      deviceLimit: 1,
      devices: [
        {
          id: "dev_existing",
          userId: USER_ID,
          sessionId: "sb-session-1",
          kind: "desktop",
          name: "Existing PC",
          platform: "windows",
          osVersion: "Windows 11",
          appVersion: "0.7.5",
          channel: "stable",
          revokedAt: null,
        },
      ],
    });
    writeDeviceId(USER_ID, "dev_existing", limitHit.storage, SB_SCOPE);
    await limitHit.controller.start();
    await limitHit.controller.verifyEmailCode("ada@example.com", "123456");

    expect(limitHit.controller.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: null,
      stale: false,
    });
    expect(readDeviceId(USER_ID, limitHit.storage, SB_SCOPE)).toBeNull();
    await limitHit.controller.api().listDevices();
    expect(limitHit.requests.at(-1)?.headers["X-Bycoda-Device"]).toBeUndefined();
  });

  it("preserves Clerk fresh sign-in device reuse and revoked-id replacement behavior", async () => {
    // Live Clerk device id is reused across fresh re-login.
    const liveClerk = createB2Harness({
      authProvider: "clerk",
      sessionId: "clerk-token-1",
      devices: [
        {
          id: "dev_clerk_1",
          userId: USER_ID,
          sessionId: null,
          kind: "desktop",
          name: "Ada laptop",
          platform: "windows",
          osVersion: "Windows 11",
          appVersion: "0.7.5",
          channel: "stable",
          revokedAt: null,
        },
      ],
    });
    writeDeviceId(USER_ID, "dev_clerk_1", liveClerk.storage, null);
    await liveClerk.controller.start();
    await liveClerk.controller.signIn();

    const clerkReg = liveClerk.requests.find(
      (r) => r.method === "POST" && r.path === "/v1/devices",
    );
    expect(clerkReg?.body?.deviceId).toBe("dev_clerk_1");
    expect(liveClerk.controller.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: "dev_clerk_1",
      stale: false,
    });

    // Revoked Clerk device id is replaced on fresh sign-in by retrying without deviceId.
    const revokedClerk = createB2Harness({
      authProvider: "clerk",
      sessionId: "clerk-token-2",
      devices: [
        {
          id: "dev_clerk_revoked",
          userId: USER_ID,
          sessionId: null,
          kind: "desktop",
          name: "Old laptop",
          platform: "windows",
          osVersion: "Windows 11",
          appVersion: "0.7.5",
          channel: "stable",
          revokedAt: "2026-11-08T09:00:00.000Z",
        },
      ],
    });
    writeDeviceId(USER_ID, "dev_clerk_revoked", revokedClerk.storage, null);
    await revokedClerk.controller.start();
    await revokedClerk.controller.signIn();

    const regCalls = revokedClerk.requests.filter(
      (r) => r.method === "POST" && r.path === "/v1/devices",
    );
    expect(regCalls).toHaveLength(2);
    expect(regCalls[0]?.body?.deviceId).toBe("dev_clerk_revoked");
    expect(regCalls[1]?.body?.deviceId).toBeUndefined();
    expect(revokedClerk.controller.getState()).toMatchObject({
      phase: "signed-in",
      deviceId: "dev_2",
      stale: false,
    });
    expect(readDeviceId(USER_ID, revokedClerk.storage, null)).toBe("dev_2");
  });
});

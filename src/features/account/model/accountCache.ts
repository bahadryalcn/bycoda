import { AccountContext } from "@bycoda/account-contracts";

/** The cached account is trusted this long while the service is unreachable. */
export const ACCOUNT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const CACHE_KEY = "bycoda.account.cache.v1";
const DEVICES_KEY = "bycoda.account.devices.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function scopedKey(base: string, scope?: string | null): string {
  const trimmed = scope?.trim();
  return trimmed ? `${base}:${trimmed}` : base;
}

export type AccountCache = {
  context: AccountContext;
  deviceId: string | null;
  verifiedAt: number;
};

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The last server-confirmed account view. Non-secret: profile, entitlement summary and the
 * device id. Tokens never come here; they live in the OS credential store.
 */
export function readAccountCache(
  now: number,
  storage: StorageLike | null = defaultStorage(),
  scope: string | null = null,
): AccountCache | null {
  try {
    const raw = storage?.getItem(scopedKey(CACHE_KEY, scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      verifiedAt?: unknown;
      deviceId?: unknown;
      context?: unknown;
    };
    const context = AccountContext.safeParse(parsed.context);
    const verifiedAt = typeof parsed.verifiedAt === "number" ? parsed.verifiedAt : NaN;
    if (!context.success || !Number.isFinite(verifiedAt)) {
      clearAccountCache(storage, scope);
      return null;
    }
    // A clock set back does not extend trust: a future timestamp counts as expired.
    if (verifiedAt > now || now - verifiedAt > ACCOUNT_CACHE_TTL_MS) {
      clearAccountCache(storage, scope);
      return null;
    }
    return {
      context: context.data,
      verifiedAt,
      deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : null,
    };
  } catch {
    return null;
  }
}

export function writeAccountCache(
  cache: AccountCache,
  storage: StorageLike | null = defaultStorage(),
  scope: string | null = null,
): void {
  try {
    storage?.setItem(scopedKey(CACHE_KEY, scope), JSON.stringify(cache));
  } catch {
    // A full or blocked store only costs the offline view.
  }
}

export function clearAccountCache(
  storage: StorageLike | null = defaultStorage(),
  scope: string | null = null,
): void {
  try {
    storage?.removeItem(scopedKey(CACHE_KEY, scope));
  } catch {
    // Nothing else to clear.
  }
}

function readDevices(storage: StorageLike | null, scope: string | null): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(scopedKey(DEVICES_KEY, scope)) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/**
 * The device id the service issued to this computer for one account. Kept per user so a
 * second account on the same computer never reuses another account's id, and kept across
 * sign-out so signing back in refreshes the same device row.
 */
export function readDeviceId(
  userId: string,
  storage: StorageLike | null = defaultStorage(),
  scope: string | null = null,
): string | null {
  return readDevices(storage, scope)[userId] ?? null;
}

export function writeDeviceId(
  userId: string,
  deviceId: string,
  storage: StorageLike | null = defaultStorage(),
  scope: string | null = null,
): void {
  try {
    storage?.setItem(
      scopedKey(DEVICES_KEY, scope),
      JSON.stringify({ ...readDevices(storage, scope), [userId]: deviceId }),
    );
  } catch {
    // The service will issue a new id next time.
  }
}

export function clearDeviceId(
  userId: string,
  storage: StorageLike | null = defaultStorage(),
  scope: string | null = null,
): void {
  try {
    const devices = readDevices(storage, scope);
    if (!(userId in devices)) return;
    const { [userId]: _, ...rest } = devices;
    if (Object.keys(rest).length === 0) {
      storage?.removeItem(scopedKey(DEVICES_KEY, scope));
    } else {
      storage?.setItem(scopedKey(DEVICES_KEY, scope), JSON.stringify(rest));
    }
  } catch {
    // Nothing else to clear.
  }
}

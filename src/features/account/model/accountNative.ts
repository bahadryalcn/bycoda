import { invoke } from "@tauri-apps/api/core";

/** Error kinds the native account module reports; the message never carries token material. */
export type NativeErrorKind =
  | "notConfigured"
  | "signedOut"
  | "sessionExpired"
  | "offline"
  | "unavailable"
  | "keychain"
  | "failed";

export class AccountNativeError extends Error {
  constructor(
    public readonly kind: NativeErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "AccountNativeError";
  }
}

export type NativeAuthProvider = "clerk" | "supabase";
export type SupabaseOAuthProvider = "google" | "apple" | "github";
export const SUPABASE_OAUTH_PROVIDERS: readonly SupabaseOAuthProvider[] = [
  "google",
  "apple",
  "github",
];

export type NativeAccountStatus = {
  /** False when this build has no auth provider configured; sign-in is hidden. */
  configured: boolean;
  signedIn: boolean;
  apiBaseUrl: string | null;
  environment: "production" | "staging" | null;
  /** Configured auth provider; omitted in legacy mocks and treated as `"clerk"`. */
  authProvider?: NativeAuthProvider | null;
  /** Non-secret scope for isolating local cache and device ids; null for legacy Clerk default. */
  storageScope?: string | null;
};

export type SignInStart = { handle: string; authorizeUrl: string; expiresIn: number };
export type SignInPollStatus = "pending" | "done" | "denied" | "expired" | "cancelled" | "failed";
export type SignInPoll = {
  status: SignInPollStatus;
  error?: { kind: NativeErrorKind; message: string };
};
export type NativeAccessToken = { accessToken: string; expiresAt: number };
export type NativeDeviceInfo = {
  name: string;
  platform: "windows" | "macos" | "linux";
  osVersion: string;
  appVersion: string;
  channel: "stable" | "preview" | "dev";
};

/** The native commands the controller needs; tests and mock mode replace them. */
export type AccountNative = {
  status(): Promise<NativeAccountStatus>;
  signInStart(provider?: SupabaseOAuthProvider): Promise<SignInStart>;
  signInPoll(handle: string): Promise<SignInPoll>;
  signInCancel(handle: string): Promise<void>;
  signInPassword?(email: string, password: string): Promise<void>;
  signInOtpStart?(email: string): Promise<void>;
  signInOtpVerify?(email: string, code: string): Promise<void>;
  accessToken(): Promise<NativeAccessToken>;
  signOut(): Promise<void>;
  deviceInfo(): Promise<NativeDeviceInfo>;
};

const KINDS: readonly NativeErrorKind[] = [
  "notConfigured",
  "signedOut",
  "sessionExpired",
  "offline",
  "unavailable",
  "keychain",
  "failed",
];

/** Turns a rejected invoke (`{ kind, message }`) into a typed error. */
export function toNativeError(error: unknown): AccountNativeError {
  if (error instanceof AccountNativeError) return error;
  if (typeof error === "object" && error !== null) {
    const { kind, message } = error as { kind?: unknown; message?: unknown };
    if (typeof kind === "string" && (KINDS as readonly string[]).includes(kind)) {
      return new AccountNativeError(kind as NativeErrorKind, String(message ?? ""));
    }
  }
  return new AccountNativeError("failed", typeof error === "string" ? error : "Account failed.");
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toNativeError(error);
  }
}

export const tauriAccountNative: AccountNative = {
  status: () => call("account_status"),
  signInStart: (provider) => call("account_sign_in_start", provider ? { provider } : undefined),
  signInPoll: (handle) => call("account_sign_in_poll", { handle }),
  signInCancel: (handle) => call("account_sign_in_cancel", { handle }),
  signInPassword: (email, password) => call("account_sign_in_password", { email, password }),
  signInOtpStart: (email) => call("account_sign_in_otp_start", { email }),
  signInOtpVerify: (email, code) => call("account_sign_in_otp_verify", { email, code }),
  accessToken: () => call("account_access_token"),
  signOut: () => call("account_sign_out"),
  deviceInfo: () => call("account_device_info"),
};

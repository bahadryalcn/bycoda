import { createMockAccountServer } from "@bycoda/account-contracts/mock";

/** Host name the account controller calls; only this host is answered by the in-memory server. */
const FIXTURE_API = "https://mock.bycoda.invalid";

/** `&accountName=empty`: an account that never set a display name. */
const NAMELESS_USER = {
  id: "usr_mock",
  email: "mock@example.com",
  displayName: "",
  avatarUrl: null,
  locale: "en" as const,
  timeZone: "Europe/Istanbul",
  createdAt: "2026-01-02T00:00:00.000Z",
  signInMethods: ["google" as const],
  deletion: null,
  status: "active" as const,
  deactivatedAt: null,
};

/**
 * `?account=signedIn`: the Account section as a signed-in person sees it. The native commands report a
 * signed-in session and the contract package's in-memory server answers every account API call, so no
 * network, keychain or real account is reached. Call before the first account read.
 */
export function installSignedInAccountFixture(): void {
  const nameless = new URLSearchParams(location.search).get("accountName") === "empty";
  const server = createMockAccountServer(nameless ? { user: NAMELESS_USER } : {});
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(FIXTURE_API)
      ? (server.fetch as typeof fetch)(request)
      : realFetch(input, init);
  }) as typeof fetch;
}

/** Native account commands for the signed-in fixture; undefined for every other command. */
export function signedInAccountCommand(command: string): unknown {
  switch (command) {
    case "account_status":
      return { configured: true, signedIn: true, apiBaseUrl: FIXTURE_API, environment: "staging" };
    case "account_access_token":
      return { accessToken: "mock-desktop-fixture", expiresAt: Date.now() + 3_600_000 };
    case "account_device_info":
      return {
        name: "Fixture computer",
        platform: "windows",
        osVersion: "Windows 11",
        appVersion: "0.0.0-fixture",
        channel: "dev",
      };
    case "account_sign_out":
      return null;
    default:
      return undefined;
  }
}

/**
 * `?account=signedOut`: a configured build with no session. Sign-in starts and stays pending in the
 * "browser" until the person stops it, so the signed-out and signing-in views both render.
 * `?account=unavailable`: a build without account configuration.
 */
export function signedOutAccountCommand(command: string, configured = true): unknown {
  switch (command) {
    case "account_status":
      return { configured, signedIn: false, apiBaseUrl: FIXTURE_API, environment: "staging" };
    case "account_sign_in_start":
      return { handle: "fixture-flow", authorizeUrl: `${FIXTURE_API}/authorize`, expiresIn: 600 };
    case "plugin:opener|open_url":
      return null;
    case "account_sign_in_poll":
      return { status: "pending" };
    case "account_sign_in_cancel":
      return null;
    default:
      return undefined;
  }
}

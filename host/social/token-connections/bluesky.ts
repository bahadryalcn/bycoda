import {
  SocialHttp,
  SocialPlatformError,
  type SocialAccount,
} from "../../../src/integrations/social/adapter";
import {
  BLUESKY_SERVICE,
  blueskyServiceOrigin,
} from "../../../src/integrations/social/bluesky-service";
import { BLUESKY_SCOPES } from "../../../src/integrations/social/capabilities/bluesky";
import { publicFetch } from "../../security/public-fetch";
import { exact } from "../core/social-helpers";
import { SocialRefreshError } from "../oauth/refresh-error";
import type { SocialCredential } from "../social-credentials";
import type { TokenAvailability } from "./types";

const HANDLE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Bluesky shows every app password in this form, so an account password is refused before sending. */
const APP_PASSWORD = /^[a-z0-9]{4}(?:-[a-z0-9]{4}){3}$/;
/** Used only when a server issues a session without a readable expiry. */
const FALLBACK_LIFETIME = 30 * 60_000;

/** The owner names the server, so its address is checked before every connection. */
export const hostSocialHttp = (fetcher: typeof fetch = fetch, now = Date.now): SocialHttp =>
  new SocialHttp(fetcher, now, fetcher === fetch ? publicFetch : fetcher);

export const blueskyAvailability = (): TokenAvailability => ({
  configured: true,
  reason: "Enter the account's handle and an app password from Bluesky settings.",
});

export type BlueskySignIn = { handle: string; appPassword: string; service: string };

export function parseBlueskySignIn(raw: unknown): BlueskySignIn {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Enter the Bluesky handle and an app password.");
  const input = raw as Record<string, unknown>;
  exact(input, ["handle", "appPassword", "service"]);
  const handle =
    typeof input.handle === "string" ? input.handle.trim().replace(/^@/, "").toLowerCase() : "";
  if (handle.length > 253 || !HANDLE.test(handle))
    throw new Error("Enter the full Bluesky handle, for example name.bsky.social.");
  const appPassword =
    typeof input.appPassword === "string" ? input.appPassword.trim().toLowerCase() : "";
  if (!APP_PASSWORD.test(appPassword))
    throw new Error("Use an app password from Bluesky settings, not the account password.");
  const address = typeof input.service === "string" ? input.service.trim() : "";
  const service = address
    ? blueskyServiceOrigin(address.includes("://") ? address : `https://${address}`)
    : BLUESKY_SERVICE;
  if (!service) throw new Error("Enter the public HTTPS address of the account's server.");
  return { handle, appPassword, service };
}

/** Server tokens say themselves when they end; the value only decides when to renew. */
function tokenExpiry(token: string, now: number): number {
  try {
    const { exp } = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { exp?: unknown };
    const at = Number(exp) * 1000;
    if (Number.isSafeInteger(at) && at > now) return at;
  } catch {
    // An opaque token has no readable expiry.
  }
  return now + FALLBACK_LIFETIME;
}

function readSession(value: Record<string, any>, now: number) {
  const { accessJwt, refreshJwt, did, handle } = value;
  if (
    typeof accessJwt !== "string" ||
    typeof refreshJwt !== "string" ||
    !accessJwt ||
    !refreshJwt ||
    typeof did !== "string" ||
    !/^did:(?:plc|web):[a-z0-9.:%-]{1,250}$/i.test(did)
  )
    throw new SocialPlatformError("unknown");
  if (value.active === false)
    throw new SocialPlatformError("denied", undefined, { reasonCode: "bluesky.account_blocked" });
  const services: unknown[] = Array.isArray(value.didDoc?.service) ? value.didDoc.service : [];
  const home = services.find(
    (item): item is { serviceEndpoint: unknown } =>
      !!item &&
      typeof item === "object" &&
      String((item as { id?: unknown }).id).endsWith("#atproto_pds"),
  );
  return {
    did,
    handle: typeof handle === "string" && HANDLE.test(handle) ? handle : did,
    /** The server that really holds the account; the shared sign-in address only forwards to it. */
    home: blueskyServiceOrigin(home?.serviceEndpoint),
    credential: {
      accessToken: accessJwt,
      refreshToken: refreshJwt,
      expiresAt: tokenExpiry(accessJwt, now),
    } satisfies SocialCredential,
  };
}

const signIn = async (http: SocialHttp, service: string, identifier: string, password: string) =>
  await http.atproto(service, "com.atproto.server.createSession", undefined, {
    json: { identifier, password },
  });

/** Fixed texts only; the server's own message is never shown. */
function signInProblem(error: unknown): Error {
  if (error instanceof SocialPlatformError)
    switch (error.detail?.reasonCode ?? error.code) {
      case "bluesky.password_refused":
        return new Error("Bluesky did not accept this handle and app password.");
      case "bluesky.sign_in_code_required":
        return new Error(
          "Bluesky asked for a sign-in code. Create an app password and use it here.",
        );
      case "bluesky.account_blocked":
        return new Error("This Bluesky account is suspended or deactivated.");
      case "rate_limit":
        return new Error("Bluesky limits sign-ins. Try again in a few minutes.");
    }
  return new Error("The account's server did not answer. Check its address and try again.");
}

export async function openBlueskySession(
  http: SocialHttp,
  { handle, appPassword, service }: BlueskySignIn,
  now: number,
) {
  try {
    const session = readSession(await signIn(http, service, handle, appPassword), now);
    return {
      identity: {
        platformId: session.did,
        name: `@${session.handle}`,
        scopes: [...BLUESKY_SCOPES],
        serviceUrl: session.home ?? service,
      },
      credential: { ...session.credential, appPassword },
    };
  } catch (error) {
    throw signInProblem(error);
  }
}

/**
 * Renews the two-hour access token. A refresh token that was lost or ended is replaced by signing
 * in again with the stored app password, which the owner can revoke in Bluesky at any time.
 */
export async function refreshBlueskySession(
  http: SocialHttp,
  account: SocialAccount,
  credential: SocialCredential,
  now: number,
): Promise<SocialCredential> {
  const service = blueskyServiceOrigin(account.serviceUrl ?? BLUESKY_SERVICE);
  const permanent = () =>
    new SocialRefreshError("permanent", "Bluesky ended this session. Reconnect the account.");
  if (!service) throw permanent();
  const renew = async (request: () => Promise<Record<string, any>>) => {
    const session = readSession(await request(), now);
    if (session.did !== account.platformId) throw permanent();
    return {
      ...session.credential,
      ...(credential.appPassword ? { appPassword: credential.appPassword } : {}),
    };
  };
  try {
    if (credential.refreshToken)
      try {
        return await renew(() =>
          http.atproto(service, "com.atproto.server.refreshSession", credential.refreshToken, {
            post: true,
          }),
        );
      } catch (error) {
        if (!(error instanceof SocialPlatformError) || error.code !== "expired") throw error;
      }
    if (!credential.appPassword) throw permanent();
    return await renew(() => signIn(http, service, account.platformId, credential.appPassword!));
  } catch (error) {
    if (error instanceof SocialRefreshError) throw error;
    const refused =
      error instanceof SocialPlatformError &&
      (error.code === "rejected" || error.code === "denied" || error.code === "expired");
    throw refused
      ? permanent()
      : new SocialRefreshError("transient", "Bluesky did not renew the session.");
  }
}

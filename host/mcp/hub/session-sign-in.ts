import { isoTimestamp } from "../../../src/shared/lib/time/timestamps";
import type { McpHub } from "./hub";
import type { OAuthServerRef } from "./oauth/manager";
import {
  hubSignInRequests,
  type McpSignInRequests,
  type SignInOrigin,
} from "./oauth/sign-in-requests";

/**
 * `opened`: the request went to the owner's devices. `opened` and `waiting` mean the owner still
 * has to finish the sign-in on one of them.
 */
export type SignInResult = {
  server: string;
  signIn: "signed-in" | "opened" | "waiting";
  /** The ID to index with the Hub describe tool once the owner has signed in. */
  connection: string;
  expiresAt?: string;
};

/** How a session's sign-in request reaches the owner. */
export type McpSignInFlow = {
  /** An attempt is open in some browser already. */
  pendingUntil(server: OAuthServerRef): number | undefined;
  /** Sends the request to the owner's devices, or reports the one already waiting. */
  request(
    server: OAuthServerRef,
    origin: SignInOrigin,
  ): { state: "opened" | "waiting"; expiresAt: number };
  /** The connection is signed in. */
  forget(server: OAuthServerRef): void;
};

/** Requests go to the owner's devices through the Hub's registry; see `McpSignInRequests`. */
export function deviceSignInFlow(
  hub: McpHub,
  requests: McpSignInRequests = hubSignInRequests(hub),
): McpSignInFlow {
  return {
    pendingUntil: (ref) => hub.oauth.pendingUntil(ref),
    request: (ref, origin) => requests.request(ref, origin),
    forget: (ref) => requests.forget(ref),
  };
}

/**
 * Asks the owner to sign in unless the connection is signed in or a sign-in is already open.
 * The session learns only the state: the owner finishes on a device and the Host keeps the login.
 */
export function openSessionSignIn(
  flow: McpSignInFlow,
  ref: OAuthServerRef,
  result: Pick<SignInResult, "server" | "connection">,
  signedIn: boolean,
  origin: SignInOrigin,
): SignInResult {
  if (signedIn) {
    flow.forget(ref);
    return { ...result, signIn: "signed-in" };
  }
  // A new request would let a device replace the attempt the owner's open page returns to.
  const waiting = flow.pendingUntil(ref);
  if (waiting) return { ...result, signIn: "waiting", expiresAt: isoTimestamp(waiting) };
  const { state, expiresAt } = flow.request(ref, origin);
  return { ...result, signIn: state, expiresAt: isoTimestamp(expiresAt) };
}

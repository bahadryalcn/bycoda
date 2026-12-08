import { isoTimestamp } from "../../../src/shared/lib/time/timestamps";
import { openSystemBrowser } from "../../dev-servers/dev-server-browser";
import type { McpHub } from "./hub";
import type { OAuthServerRef } from "./oauth/manager";

/** `opened` and `waiting` mean the owner still has to finish on the provider's page. */
export type SignInResult = {
  server: string;
  signIn: "signed-in" | "opened" | "waiting";
  /** The ID to index with the Hub describe tool once the owner has signed in. */
  connection: string;
  expiresAt?: string;
};

/** Host OAuth for a session's sign-in request. */
export type McpSignInFlow = {
  start(server: OAuthServerRef): Promise<{ authorizationUrl: string; expiresAt: number }>;
  pendingUntil(server: OAuthServerRef): number | undefined;
  cancel(server: OAuthServerRef, state: string): boolean;
  /** Opens the provider's page for the owner; the address never goes back to the session. */
  open(url: string): Promise<unknown>;
};

/** The Hub's own OAuth attempts, with the provider's page opened by the Host computer. */
export function hostSignInFlow(hub: McpHub): McpSignInFlow {
  return {
    start: (ref) => hub.oauth.start(ref),
    pendingUntil: (ref) => hub.oauth.pendingUntil(ref),
    cancel: (ref, state) => hub.oauth.cancelSignIn(ref, state),
    // shortcut: opens on the Host computer, upgrade to the owner's desktop when a project on another computer needs it
    open: (url) => openSystemBrowser(new URL(url)),
  };
}

/**
 * Opens the provider's sign-in page for the owner unless the connection is signed in or a page
 * is already open. The session learns only the state: the owner finishes in the browser and the
 * Host keeps the login.
 */
export async function openSessionSignIn(
  flow: McpSignInFlow,
  ref: OAuthServerRef,
  result: Pick<SignInResult, "server" | "connection">,
  signedIn: boolean,
): Promise<SignInResult> {
  if (signedIn) return { ...result, signIn: "signed-in" };
  // Starting again would close the address the owner's open page returns to.
  const waiting = flow.pendingUntil(ref);
  if (waiting) return { ...result, signIn: "waiting", expiresAt: isoTimestamp(waiting) };
  const { authorizationUrl, expiresAt } = await flow.start(ref);
  try {
    await flow.open(authorizationUrl);
  } catch {
    flow.cancel(ref, new URL(authorizationUrl).searchParams.get("state") ?? "");
    throw new Error(
      "The sign-in page could not be opened on the Host computer. Ask the owner to sign in from Settings > MCP.",
    );
  }
  return { ...result, signIn: "opened", expiresAt: isoTimestamp(expiresAt) };
}

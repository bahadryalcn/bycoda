import { z } from "zod";
import type { McpHub } from "../hub";
import { hubGatewayTools } from "../external-tools";
import { hubSignInRequests, type SignInClaimMode } from "./sign-in-requests";

const NAME = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const INPUT = z.object({
  name: NAME,
  cwd: z.string().max(4096).optional(),
});
const STATUS_INPUT = z.object({
  cwd: z.string().max(4096).optional(),
  profileFor: NAME.optional(),
});
const START_INPUT = z.object({ callbackPort: z.number().int().min(1024).max(65535).optional() });
const STATE_INPUT = z.object({ state: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/) });
const COMPLETE_RELAY_INPUT = z
  .object({
    ...STATE_INPUT.shape,
    code: z.string().min(1).max(8192).optional(),
    error: z.string().min(1).max(128).optional(),
  })
  .refine(({ code, error }) => Boolean(code) !== Boolean(error));
const COMPLETE_URL_INPUT = z.object({ callbackUrl: z.string().min(1).max(8192) });

const REQUEST_INPUT = z.strictObject({ id: z.string().uuid() });

export const isOAuthMethod = (method: string) => method.startsWith("mcp.oauth.");
export const isSignInRequestMethod = (method: string) => method.startsWith("mcp.oauth.pending.");

/**
 * Owner RPCs for sessions' sign-in requests. `list` is secret-free; `claim` is atomic across
 * devices and answers what the claiming device passes to `mcp.oauth.start`; `dismiss` closes
 * the request everywhere. `mode` follows the claiming credential: phones paste the callback.
 */
export function signInRequestRpc(
  hub: McpHub,
  method: string,
  input: Record<string, unknown>,
  mode: SignInClaimMode,
) {
  const requests = hubSignInRequests(hub);
  if (method === "mcp.oauth.pending.list") return { requests: requests.list() };
  const parsed = REQUEST_INPUT.safeParse(input);
  if (!parsed.success) throw new Error("Invalid MCP sign-in request.");
  if (method === "mcp.oauth.pending.claim") return requests.claim(parsed.data.id, mode);
  if (method === "mcp.oauth.pending.dismiss")
    return { dismissed: requests.dismiss(parsed.data.id) };
  throw new Error("Unsupported sign-in operation.");
}

/** Owner RPCs. The server URL always comes from the Host inventory, never from the caller. */
export async function oauthRpc(hub: McpHub, method: string, input: Record<string, unknown>) {
  if (method === "mcp.oauth.status") {
    const parsed = STATUS_INPUT.safeParse(input);
    if (!parsed.success) throw new Error("Invalid MCP sign-in request.");
    const { cwd, profileFor } = parsed.data;
    const http = (await hub.inventory(cwd)).filter((def) => def.kind === "http");
    const states = await hub.oauth.status(http.map((def) => hub.oauthServerRef(def, cwd)));
    const selected = http.find((def) => def.name === profileFor);
    const state = states.find((entry) => entry.name === profileFor);
    if (
      selected &&
      state?.state === "signed-in" &&
      !(await hub.projectCredentialsFor(cwd, selected))
    ) {
      const ref = hub.oauthServerRef(selected, cwd);
      const profile =
        state.profile ??
        (await hub.oauth.resolveProfile?.(ref)) ??
        (await hubGatewayTools(hub).accountProfile(selected, cwd));
      if (profile) {
        if (!state.profile) await hub.oauth.setProfile?.(ref, profile);
        return {
          servers: states.map((entry) => (entry === state ? { ...entry, profile } : entry)),
        };
      }
    }
    return { servers: states };
  }
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) throw new Error("Invalid MCP sign-in request.");
  const def = (await hub.inventory(parsed.data.cwd)).find(
    (item) => item.kind === "http" && item.name === parsed.data.name,
  );
  if (!def) throw new Error("Unknown MCP server.");
  const server = hub.oauthServerRef(def, parsed.data.cwd);
  if (method === "mcp.oauth.start") {
    const start = START_INPUT.safeParse(input);
    if (!start.success) throw new Error("Invalid MCP callback port.");
    const withSecrets = await hub.oauthServerRefWithSecrets(def, parsed.data.cwd);
    const started = await hub.oauth.start(withSecrets, start.data.callbackPort);
    // This device now runs the sign-in a session asked for: the others stop offering it.
    hubSignInRequests(hub).settle(withSecrets);
    return started;
  }
  if (method === "mcp.oauth.complete") {
    if ("callbackUrl" in input && input.callbackUrl !== undefined) {
      const pasted = COMPLETE_URL_INPUT.safeParse(input);
      if (!pasted.success) throw new Error("Invalid MCP sign-in callback.");
      return { status: await hub.oauth.completeCallbackUrl(server, pasted.data.callbackUrl) };
    }
    const completion = COMPLETE_RELAY_INPUT.safeParse(input);
    if (!completion.success) throw new Error("Invalid MCP sign-in callback.");
    return { status: await hub.oauth.completeRelay(server, completion.data) };
  }
  if (method === "mcp.oauth.cancel") {
    const cancellation = STATE_INPUT.safeParse(input);
    if (!cancellation.success) throw new Error("Invalid MCP sign-in callback.");
    return { cancelled: hub.oauth.cancelSignIn(server, cancellation.data.state) };
  }
  if (method === "mcp.oauth.signOut") {
    await hub.oauth.signOut(server);
    return { signedOut: true };
  }
  throw new Error("Unsupported sign-in operation.");
}

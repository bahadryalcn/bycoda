/**
 * Which operations an official (OAuth) sign-in asks for. A platform replaces the old permissions
 * with the ones in the new request, so signing in again must ask for everything the account has.
 */
import type { Capability, SocialAccount, SocialOperation } from "../../model/social";

type PermissionRow = Pick<Capability, "operation" | "status" | "reasonCode" | "scopes">;
type PermissionAccount = Pick<
  SocialAccount,
  "platform" | "accountType" | "connected" | "scopes" | "xApiProduct" | "connection"
>;

/** Post, answer and measure: what a person expects from a connected account beyond posting. */
const EVERYDAY: readonly SocialOperation[] = [
  "publish",
  "media",
  "comments.read",
  "reply",
  "inbox.read",
  "message.reply",
  "analytics",
];

/** The most operations the Host accepts in one request (host/social/social-oauth.ts). */
function operationLimit(account: PermissionAccount): number {
  if (account.platform === "youtube") return Number.POSITIVE_INFINITY;
  return account.platform === "x" ? 19 : 11;
}

/**
 * Permissions the Host adds to every sign-in of the platform (`extraScopes` in host/social/oauth/).
 * No operation has to be added to keep them.
 */
export function automaticScopes({
  platform,
  accountType,
}: Pick<SocialAccount, "platform" | "accountType">): readonly string[] {
  switch (platform) {
    case "facebook":
      return ["pages_show_list"];
    case "instagram":
      return ["instagram_business_basic"];
    case "linkedin":
      return [
        "openid",
        "profile",
        ...(accountType === "organization" ? ["rw_organization_admin"] : []),
      ];
    case "pinterest":
      return ["user_accounts:read"];
    case "reddit":
      return ["identity", "submit", "read", "privatemessages", "history", "edit"];
    case "snapchat":
      return ["snapchat-profile-api"];
    case "threads":
      return ["threads_basic"];
    case "tiktok":
      return ["user.info.basic"];
    case "x":
      return ["offline.access"];
    case "youtube":
      return ["https://www.googleapis.com/auth/youtube.readonly"];
    default:
      return [];
  }
}

/** The permissions one operation adds. The Host adds `block.write` to X relationships itself. */
function scopesFor(account: PermissionAccount, row: PermissionRow): readonly string[] {
  return account.platform === "x" &&
    account.xApiProduct === "enterprise" &&
    row.operation === "x.relationships"
    ? [...row.scopes, "block.write"]
    : row.scopes;
}

/** The operations a sign-in can ask for. A webhook is set up on the platform, not permitted here. */
export function requestableRows<T extends PermissionRow>(capabilities: readonly T[]): T[] {
  return capabilities.filter(
    (row) => row.status !== "unsupported" && !row.reasonCode.endsWith(".webhook.external_setup"),
  );
}

export function everydayOperations(capabilities: readonly PermissionRow[]): SocialOperation[] {
  const offered = new Set(requestableRows(capabilities).map((row) => row.operation));
  return EVERYDAY.filter((operation) => offered.has(operation));
}

/** The operations whose permissions a connected account already has. */
export function heldOperations(
  account: PermissionAccount,
  capabilities: readonly PermissionRow[],
): SocialOperation[] {
  if (!account.connected || account.connection === "browser") return [];
  const held = new Set(account.scopes);
  return requestableRows(capabilities)
    .filter((row) => row.scopes.length > 0 && row.scopes.every((scope) => held.has(scope)))
    .map((row) => row.operation);
}

/**
 * The smallest set of operations that covers `needed`. Operations that ask for nothing beyond it
 * win; one that needs an extra permission is used only for a permission no other operation covers.
 */
function cover(
  account: PermissionAccount,
  rows: readonly PermissionRow[],
  needed: ReadonlySet<string>,
): SocialOperation[] {
  const automatic = new Set(automaticScopes(account));
  const open = new Set([...needed].filter((scope) => !automatic.has(scope)));
  const picked: SocialOperation[] = [];
  const extras = (row: PermissionRow) =>
    scopesFor(account, row).filter((scope) => !needed.has(scope) && !automatic.has(scope)).length;
  const gains = (row: PermissionRow) =>
    scopesFor(account, row).filter((scope) => open.has(scope)).length;
  while (open.size) {
    const best = rows
      .filter((row) => gains(row) > 0)
      .sort((a, b) => extras(a) - extras(b) || gains(b) - gains(a))[0];
    // A permission no operation asks for is one the Host adds to every request of the platform.
    if (!best) break;
    picked.push(best.operation);
    for (const scope of scopesFor(account, best)) open.delete(scope);
  }
  return picked;
}

/** The `operations` of an OAuth request: what the owner chose plus everything the account has. */
export function signInOperations(
  account: PermissionAccount,
  capabilities: readonly PermissionRow[],
  chosen: readonly SocialOperation[],
): SocialOperation[] {
  const rows = requestableRows(capabilities);
  const chosenRows = rows.filter((row) => chosen.includes(row.operation));
  // With nothing reported yet the choice is sent as it is; the Host stays the authority.
  const wanted = rows.length ? chosenRows.map((row) => row.operation) : [...chosen];
  const chosenScopes = new Set(chosenRows.flatMap((row) => scopesFor(account, row)));
  const held = account.connected && account.connection !== "browser" ? account.scopes : [];
  const missing = new Set(held.filter((scope) => !chosenScopes.has(scope)));
  const request = [...new Set([...wanted, ...cover(account, rows, missing)])];
  if (request.length > operationLimit(account))
    return cover(account, rows, new Set([...chosenScopes, ...held]));
  // The Host refuses an empty request, so an account with automatic permissions alone names one.
  return request.length ? request : heldOperations(account, capabilities).slice(0, 1);
}

/**
 * Operations of the request that bring a permission nobody chose and the account does not have: a
 * permission it holds is only given together with that one. Named before the sign-in opens.
 */
export function addedOperations(
  account: PermissionAccount,
  capabilities: readonly PermissionRow[],
  chosen: readonly SocialOperation[],
): SocialOperation[] {
  const rows = requestableRows(capabilities);
  const known = new Set([
    ...automaticScopes(account),
    ...(account.connected && account.connection !== "browser" ? account.scopes : []),
    ...rows
      .filter((row) => chosen.includes(row.operation))
      .flatMap((row) => scopesFor(account, row)),
  ]);
  const asked = signInOperations(account, capabilities, chosen);
  return rows
    .filter(
      (row) =>
        asked.includes(row.operation) &&
        !chosen.includes(row.operation) &&
        scopesFor(account, row).some((scope) => !known.has(scope)),
    )
    .map((row) => row.operation);
}

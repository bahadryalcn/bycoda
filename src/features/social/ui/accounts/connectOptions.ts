/** Which connection methods a platform offers, and which one is the default (owner D7). */
import {
  SOCIAL_API_ACCOUNT_TYPES,
  SOCIAL_BROWSER_ACCOUNT_TYPES,
  SOCIAL_PLATFORM_NAMES,
  TOKEN_PLATFORMS,
  type SocialAccount,
  type SocialPlatform,
} from "../../model/social";

export type ConnectionMethod = "api" | "browser" | "token";

/** API methods first, browser last. WhatsApp and Telegram use a token instead of OAuth. */
export function connectionMethods(platform: SocialPlatform): ConnectionMethod[] {
  const methods: ConnectionMethod[] = [];
  if ((SOCIAL_API_ACCOUNT_TYPES[platform] as readonly string[]).length)
    methods.push(TOKEN_PLATFORMS.includes(platform) ? "token" : "api");
  if ((SOCIAL_BROWSER_ACCOUNT_TYPES[platform] as readonly string[]).length) methods.push("browser");
  return methods;
}

/**
 * Owner D7: the official API is the default driver when the platform has one, the browser
 * otherwise. shortcut: the Host contract does not say which APIs are free, so "has an API
 * account type" stands in for "free API". Upgrade when the Host reports the free tier.
 */
export function defaultConnectionMethod(platform: SocialPlatform): ConnectionMethod {
  if (platform === "x") return "browser";
  return connectionMethods(platform)[0] ?? "browser";
}

/** Account types offered for one method. */
export function accountTypesFor(
  platform: SocialPlatform,
  method: ConnectionMethod,
): readonly string[] {
  return method === "browser"
    ? (SOCIAL_BROWSER_ACCOUNT_TYPES[platform] as readonly string[])
    : (SOCIAL_API_ACCOUNT_TYPES[platform] as readonly string[]);
}

/** The `connection` value the Host's `accounts.create` expects for a method. */
export function hostConnection(
  platform: SocialPlatform,
  method: ConnectionMethod,
): NonNullable<SocialAccount["connection"]> {
  if (method === "browser") return "browser";
  return method === "token" || TOKEN_PLATFORMS.includes(platform) ? "token" : "oauth";
}

/** The numeric LinkedIn organization ID of an account that was connected before, or "". */
export function organizationIdOf(account: Pick<SocialAccount, "platform" | "platformId">): string {
  return account.platform === "linkedin"
    ? (/^urn:li:organization:(\d+)$/.exec(account.platformId ?? "")?.[1] ?? "")
    : "";
}

/**
 * An account record that was started and never signed in, so the next attempt uses it instead of
 * leaving another one behind. A record with a platform identity belongs to that identity for good.
 */
export function unfinishedAccount(
  accounts: readonly SocialAccount[],
  wanted: Pick<SocialAccount, "platform" | "accountType"> & {
    connection: NonNullable<SocialAccount["connection"]>;
  },
): SocialAccount | undefined {
  return accounts.find(
    (account) =>
      !account.connected &&
      !account.platformId &&
      account.platform === wanted.platform &&
      account.accountType === wanted.accountType &&
      (account.connection ?? "oauth") === wanted.connection,
  );
}

/** "Instagram", then "Instagram 2": a name until the sign-in reports the account's own name. */
export function newAccountName(
  platform: SocialPlatform,
  accounts: readonly Pick<SocialAccount, "name">[],
): string {
  const taken = new Set(accounts.map((account) => account.name));
  const base = SOCIAL_PLATFORM_NAMES[platform];
  let name = base;
  for (let next = 2; taken.has(name); next++) name = `${base} ${next}`;
  return name;
}

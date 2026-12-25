import { t } from "../../../../../shared/i18n";
import { dateTimeFormat } from "../../../../../shared/lib/intl";
import {
  personalAccountInputSchema,
  personalMailPresets,
  type PersonalAccount,
  type PersonalAccountFailure,
  type PersonalAccountInput,
} from "../../../../../shared/model/host-contracts/personal-accounts";
import type { OAuthStart } from "../../../model/connectionsClient";

export type ProviderChoice = "gmail" | "icloud" | "outlook" | "yahoo" | "custom";
export type ConnectMethod = "oauth" | "password" | "link";
export type SignInSupport = { google: boolean; microsoft: boolean };

export const PROVIDER_CHOICES: readonly ProviderChoice[] = [
  "gmail",
  "icloud",
  "outlook",
  "yahoo",
  "custom",
];

export function providerChoiceLabel(provider: ProviderChoice): string {
  if (provider === "outlook") return "Outlook / Microsoft 365";
  return providerLabel(provider);
}

export function providerLabel(provider: PersonalAccount["provider"]): string {
  if (provider === "gmail") return "Gmail";
  if (provider === "icloud") return "iCloud";
  if (provider === "outlook") return "Outlook";
  if (provider === "microsoft365") return "Microsoft 365";
  if (provider === "yahoo") return "Yahoo";
  return t("Other");
}

/** Where each provider issues app passwords. */
export const APP_PASSWORD_PAGES: Partial<Record<ProviderChoice, string>> = {
  gmail: "https://myaccount.google.com/apppasswords",
  icloud: "https://account.apple.com/account/manage",
  yahoo: "https://login.yahoo.com/account/security",
};

/** What this provider accepts, the simplest first. Microsoft mailboxes refuse app passwords. */
export function connectMethods(provider: ProviderChoice, signIn: SignInSupport): ConnectMethod[] {
  if (provider === "gmail")
    return [...(signIn.google ? ["oauth" as const] : []), "password", "link"];
  if (provider === "outlook") return [...(signIn.microsoft ? ["oauth" as const] : []), "link"];
  return provider === "custom" ? ["password", "link"] : ["password"];
}

/** Gmail app passwords open mail only, so its calendar comes from a private link. */
export const choosesServices = (provider: ProviderChoice, method: ConnectMethod) =>
  method === "oauth" || (method === "password" && provider !== "gmail");

export type AccountDraft = {
  provider: ProviderChoice;
  method: ConnectMethod;
  address: string;
  mail: boolean;
  calendar: boolean;
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: "tls" | "starttls";
};

/** Read from their fields when the form is sent; never part of the draft. */
export type AccountSecrets = { appPassword: string; calendarLink: string };

export type AccountErrors = {
  address?: string;
  appPassword?: string;
  calendarLink?: string;
  services?: string;
  servers?: string;
};

export function createAccountDraft(
  provider: ProviderChoice,
  signIn: SignInSupport,
  address = "",
): AccountDraft {
  return {
    provider,
    method: connectMethods(provider, signIn)[0],
    address,
    mail: true,
    calendar: true,
    imapHost: "",
    imapPort: "993",
    smtpHost: "",
    smtpPort: "465",
    smtpSecurity: "tls",
  };
}

/** The usual server names of the address's own domain, used until the owner types others. */
export function suggestedServers(address: string) {
  const domain = address.trim().split("@")[1] || "example.com";
  return { imapHost: `imap.${domain}`, smtpHost: `smtp.${domain}` };
}

export const localTimeZone = () => dateTimeFormat().resolvedOptions().timeZone;

const isMicrosoftConsumer = (address: string) => /@(outlook|live|hotmail|msn)\./i.test(address);

/** Validates what this provider and method need; nothing is sent while an error is left. */
export function accountInput(
  draft: AccountDraft,
  secrets: AccountSecrets,
  /** The account being replaced reads a private link, which its new entry must keep. */
  linkRequired = false,
): { account: PersonalAccountInput } | { errors: AccountErrors } {
  const errors: AccountErrors = {};
  const address = draft.address.trim();
  const password = draft.method === "password";
  const services = choosesServices(draft.provider, draft.method);
  const mail = password && (!services || draft.mail);
  // Calendar apps publish the same address as webcal; it is an https download.
  const link = secrets.calendarLink.trim().replace(/^webcal:/i, "https:");
  const linkShown = draft.method === "link" || (password && draft.provider === "gmail");
  if (!personalAccountInputSchema.shape.address.safeParse(address).success)
    errors.address = t("Enter a valid email address.");
  if (password && !secrets.appPassword) errors.appPassword = t("Enter the app password.");
  if (services && !draft.mail && !draft.calendar) errors.services = t("Choose mail or calendar.");
  if (linkShown && !link && (draft.method === "link" || linkRequired))
    errors.calendarLink = t("Paste the private calendar link.");
  if (Object.keys(errors).length) return { errors };

  const suggested = suggestedServers(address);
  const provider: PersonalAccountInput["provider"] =
    draft.provider === "outlook" && !isMicrosoftConsumer(address) ? "microsoft365" : draft.provider;
  const input = {
    address,
    provider,
    timeZone: localTimeZone(),
    ...(mail
      ? {
          mail:
            provider === "custom"
              ? {
                  imapHost: draft.imapHost.trim() || suggested.imapHost,
                  imapPort: Number(draft.imapPort),
                  smtpHost: draft.smtpHost.trim() || suggested.smtpHost,
                  smtpPort: Number(draft.smtpPort),
                  smtpSecurity: draft.smtpSecurity,
                }
              : personalMailPresets[provider],
        }
      : {}),
    ...(linkShown && link
      ? { calendar: { kind: "ics" as const, url: link } }
      : services && draft.calendar
        ? { calendar: { kind: "caldav" as const } }
        : {}),
    ...(password ? { appPassword: secrets.appPassword } : {}),
  };
  const parsed = personalAccountInputSchema.safeParse(input);
  if (parsed.success) return { account: parsed.data };
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (field === "mail") errors.servers = t("Check the server names and ports.");
    else if (field === "calendar")
      errors.calendarLink = t("Use the full private link that starts with https.");
    else if (field === "appPassword") errors.appPassword = t("Enter the app password.");
    // The contract refuses a Google address behind other servers: its calendar takes no password.
    else errors.address = t("Choose the provider this address belongs to.");
  }
  return { errors };
}

/** Browser sign-in asks for exactly the chosen services. */
export function signInRequest(
  draft: AccountDraft,
  /** Adds the services to this saved account, or repairs them there. */
  accountId?: string,
): Omit<OAuthStart, "op"> {
  return {
    provider: draft.provider === "outlook" ? "microsoft" : "google",
    services: [
      ...(draft.mail ? ["mail" as const] : []),
      ...(draft.calendar ? ["calendar" as const] : []),
    ],
    timeZone: localTimeZone(),
    ...(accountId ? { accountId } : {}),
  };
}

export type AccountService = "mail" | "calendar";
/** The service a sign-in left out after it connected the other one, and the Host's reason. */
export type MissingService = { service: AccountService; code: string };

export function missingServiceText({ service, code }: MissingService) {
  const missing =
    service === "mail" ? t("Mail is not connected.") : t("Calendar is not connected.");
  const reason =
    code === "sign_in_expired"
      ? t("The sign-in request expired. Start sign-in again.")
      : accountFailureText(code);
  return `${missing} ${reason}`;
}

export const connectServiceLabel = (service: AccountService) =>
  service === "mail" ? t("Connect mail") : t("Connect calendar");

/**
 * A new app password or private link makes a new entry. Whether `next` carries everything `old`
 * did, so the old entry can go.
 */
export const replacesAccount = (next: PersonalAccount, old: PersonalAccount) =>
  next.address.toLowerCase() === old.address.toLowerCase() &&
  (next.mail || !old.mail) &&
  Boolean(next.calendar || !old.calendar);

/** The service a browser sign-in can still add to this account. */
export function connectableService(account: PersonalAccount): AccountService | undefined {
  if (!account.browserSignIn || (account.mail && account.calendar)) return undefined;
  return account.mail ? "calendar" : "mail";
}

/** The Host's stand-in for an account whose saved credentials it cannot read; only removable. */
export const isUnreadableAccount = (account: PersonalAccount) =>
  account.address === "unavailable@account.invalid";

/** Codes that only a new browser sign-in clears. */
const SIGN_IN_CODES: readonly string[] = [
  "oauth_required",
  "sign_in_expired",
  "consent_missing",
  "admin_consent_required",
];
export const needsBrowserSignIn = (code: string | undefined) =>
  code !== undefined && SIGN_IN_CODES.includes(code);

export const needsNewPassword = (code: string | undefined) =>
  code === "wrong_credentials" || code === "app_password_required";

export function accountFailureText(code: PersonalAccountFailure["code"] | string | undefined) {
  switch (code) {
    case "app_password_required":
      return t("This provider needs an app password instead of your normal password.");
    case "wrong_credentials":
      return t("The address or app password was not accepted.");
    case "oauth_required":
      return t("This account has to sign in with its provider.");
    case "sign_in_expired":
      return t("Sign-in expired");
    case "imap_disabled":
      return t("IMAP is turned off for this mailbox. Turn it on in the mailbox settings.");
    case "consent_missing":
      return t("Access was not granted. Sign in again and allow every permission it asks for.");
    case "admin_consent_required":
      return t("Your organization's administrator has to approve this access first.");
    case "different_account":
      return t("That was a different account. Sign in with the same account as before.");
    case "account_missing":
      return t("This account no longer exists.");
    case "cancelled":
      return t("Sign-in was cancelled.");
    case "not_supported":
      return t("This account does not support this kind of connection.");
    case "discovery_failed":
      return t("No calendar was found for this account.");
    default:
      return t("The server did not answer. Try again in a moment.");
  }
}

export type HalfState = "rest" | "works" | "failed";

/** The Host tests mail before the calendar and stops at the first failure. */
export function testedHalves(
  tested: boolean | undefined,
  failure: PersonalAccountFailure | undefined,
): { mail: HalfState; calendar: HalfState } {
  if (tested) return { mail: "works", calendar: "works" };
  if (!failure) return { mail: "rest", calendar: "rest" };
  return failure.stage === "calendar"
    ? { mail: "works", calendar: "failed" }
    : { mail: "failed", calendar: "rest" };
}

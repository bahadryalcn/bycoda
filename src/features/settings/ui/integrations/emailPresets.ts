import emailDomains from "./emailDomains.json";
import { t } from "../../../../shared/i18n";
import type {
  EmailAuth,
  EmailPreset,
  MailSecurity,
  MessagingAccount,
  SaveMessagingAccountInput,
} from "../../../messaging";

type ServerDefaults = {
  imapHost: string;
  imapPort: number;
  imapSecurity: MailSecurity;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: MailSecurity;
};

/** Server defaults per preset. */
export const EMAIL_PRESETS: Record<EmailPreset, ServerDefaults> = {
  gmail: {
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecurity: "tls",
  },
  outlook: {
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecurity: "starttls",
  },
  yahoo: {
    imapHost: "imap.mail.yahoo.com",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "smtp.mail.yahoo.com",
    smtpPort: 465,
    smtpSecurity: "tls",
  },
  icloud: {
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecurity: "starttls",
  },
  custom: {
    imapHost: "",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "",
    smtpPort: 587,
    smtpSecurity: "starttls",
  },
};

export const EMAIL_PRESET_IDS = Object.keys(EMAIL_PRESETS) as EmailPreset[];

/** Presets not offered for new accounts. */
const PAUSED_EMAIL_PRESETS: readonly EmailPreset[] = [];

/** Picker choices; a saved account keeps its own preset even when that preset is paused. */
export const emailPresetChoices = (saved?: EmailPreset): EmailPreset[] =>
  EMAIL_PRESET_IDS.filter((id) => id === saved || !PAUSED_EMAIL_PRESETS.includes(id));

export function emailPresetLabel(preset: EmailPreset): string {
  if (preset === "gmail") return "Gmail";
  if (preset === "outlook") return "Outlook / Hotmail / Microsoft 365";
  if (preset === "yahoo") return "Yahoo";
  if (preset === "icloud") return "iCloud";
  return t("Other IMAP/SMTP");
}

/** Default sign-in per preset: Gmail signs in with Google, Outlook/Hotmail with Microsoft. */
export const emailAuthFor = (preset: EmailPreset): EmailAuth =>
  preset === "gmail" ? "google" : preset === "outlook" ? "microsoft" : "password";

const EMAIL_AUTHS: readonly EmailAuth[] = ["password", "google", "microsoft"];

/** Strict actual consumer domains per preset (no prefix/subdomain guessing). */
const GMAIL_DOMAINS = new Set(emailDomains.gmail);
const ICLOUD_DOMAINS = new Set(emailDomains.icloud);
const MICROSOFT_CONSUMER_DOMAINS = new Set(emailDomains.outlook);
const YAHOO_DOMAINS = new Set(emailDomains.yahoo);

const MICROSOFT_IMAP_HOSTS = new Set(["outlook.office365.com", "imap-mail.outlook.com"]);
const MICROSOFT_SMTP_HOSTS = new Set(["smtp.office365.com", "smtp-mail.outlook.com"]);

/** Discovered server settings returned for unknown domains (IMAP is always TLS). */
export type DiscoveredEmailConfig = {
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: MailSecurity;
};

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isValidHostname(host: string): boolean {
  if (!host || host.length > 253 || host.startsWith(".") || host.endsWith(".")) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  return labels.every(
    (label) =>
      label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
}

/** Extracts and normalizes the domain of a syntactically usable email address, or null. */
export function extractEmailDomain(address: string): string | null {
  const trimmed = address.trim();
  if (!trimmed || trimmed.length > 254 || hasControlChar(trimmed)) return null;
  if (/[\s<>,;]/.test(trimmed)) return null;
  const parts = trimmed.split("@");
  if (parts.length !== 2) return null;
  const [local, rawDomain] = parts;
  if (!local || !rawDomain) return null;
  const domain = rawDomain.toLowerCase();
  if (!isValidHostname(domain)) return null;
  return domain;
}

export function isValidEmailAddress(address: string): boolean {
  return extractEmailDomain(address) !== null;
}

/** Infers a known email preset strictly from actual provider domains and official aliases. */
export function inferEmailPreset(address: string): Exclude<EmailPreset, "custom"> | null {
  const domain = extractEmailDomain(address);
  if (!domain) return null;
  if (GMAIL_DOMAINS.has(domain)) return "gmail";
  if (MICROSOFT_CONSUMER_DOMAINS.has(domain)) return "outlook";
  if (YAHOO_DOMAINS.has(domain)) return "yahoo";
  if (ICLOUD_DOMAINS.has(domain)) return "icloud";
  return null;
}

/** Validates and normalizes discovered server settings; rejects malformed hosts or ports. */
export function normalizeDiscoveredSettings(
  raw: DiscoveredEmailConfig | null | undefined,
): DiscoveredEmailConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const imapHost = typeof raw.imapHost === "string" ? raw.imapHost.trim().toLowerCase() : "";
  const smtpHost = typeof raw.smtpHost === "string" ? raw.smtpHost.trim().toLowerCase() : "";
  if (!isValidHostname(imapHost) || !isValidHostname(smtpHost)) return null;
  if (
    typeof raw.imapPort !== "number" ||
    !Number.isInteger(raw.imapPort) ||
    raw.imapPort < 1 ||
    raw.imapPort > 65535
  )
    return null;
  if (
    typeof raw.smtpPort !== "number" ||
    !Number.isInteger(raw.smtpPort) ||
    raw.smtpPort < 1 ||
    raw.smtpPort > 65535
  )
    return null;
  if (raw.smtpSecurity !== "tls" && raw.smtpSecurity !== "starttls") return null;
  return {
    imapHost,
    imapPort: raw.imapPort,
    smtpHost,
    smtpPort: raw.smtpPort,
    smtpSecurity: raw.smtpSecurity,
  };
}

/** Maps verified discovered hosts to a preset only when both IMAP and SMTP belong to that provider. */
export function presetForDiscoveredHosts(settings: DiscoveredEmailConfig): EmailPreset {
  const { imapHost, smtpHost } = settings;
  if (imapHost === "imap.gmail.com" && smtpHost === "smtp.gmail.com") return "gmail";
  if (MICROSOFT_IMAP_HOSTS.has(imapHost) && MICROSOFT_SMTP_HOSTS.has(smtpHost)) return "outlook";
  if (imapHost === "imap.mail.yahoo.com" && smtpHost === "smtp.mail.yahoo.com") return "yahoo";
  if (imapHost === "imap.mail.me.com" && smtpHost === "smtp.mail.me.com") return "icloud";
  return "custom";
}

/** Where each provider that refuses the account password under 2-step verification issues app passwords. */
export const APP_PASSWORD_PAGES: Partial<Record<EmailPreset, string>> = {
  gmail: "https://myaccount.google.com/apppasswords",
  yahoo: "https://login.yahoo.com/account/security",
  icloud: "https://account.apple.com/account/manage",
};

/** Editable form state. Ports stay text so a half-typed value is not coerced. */
export type EmailDraft = {
  preset: EmailPreset;
  address: string;
  displayName: string;
  username: string;
  auth: EmailAuth;
  /** Empty on edit keeps the stored password. */
  password: string;
  imapHost: string;
  imapPort: string;
  imapSecurity: MailSecurity;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: MailSecurity;
  /** App registration of the sign-in provider (Google or Microsoft); unused for passwords. */
  clientId: string;
};

function serverFields(defaults: ServerDefaults) {
  return {
    imapHost: defaults.imapHost,
    imapPort: String(defaults.imapPort),
    imapSecurity: defaults.imapSecurity,
    smtpHost: defaults.smtpHost,
    smtpPort: String(defaults.smtpPort),
    smtpSecurity: defaults.smtpSecurity,
  };
}

/** Blank address-first draft for a new email account before a preset or host is chosen. */
export function blankEmailSetupDraft(): EmailDraft {
  return {
    preset: "custom",
    auth: "password",
    address: "",
    displayName: "",
    username: "",
    password: "",
    clientId: "",
    ...serverFields(EMAIL_PRESETS.custom),
  };
}

/**
 * Switching preset fills its servers and default sign-in; Other keeps what the owner already
 * typed. A client ID belongs to one sign-in provider, so it is cleared when that changes.
 */
export function applyEmailPreset(draft: EmailDraft, preset: EmailPreset): EmailDraft {
  const auth = emailAuthFor(preset);
  const signIn = { auth, clientId: auth === draft.auth ? draft.clientId : "" };
  if (preset === "custom") return { ...draft, preset, ...signIn };
  const servers = serverFields(EMAIL_PRESETS[preset]);
  if (preset === "outlook") servers.smtpHost = microsoftSmtpHost(draft.address);
  return { ...draft, preset, ...signIn, ...servers };
}

/** Applies verified discovered hosts to the draft; IMAP always uses TLS. */
export function applyDiscoveredEmailSettings(
  draft: EmailDraft,
  address: string,
  raw: DiscoveredEmailConfig,
): { draft: EmailDraft; settings: DiscoveredEmailConfig } | null {
  const settings = normalizeDiscoveredSettings(raw);
  if (!settings) return null;
  const preset = presetForDiscoveredHosts(settings);
  const auth = emailAuthFor(preset);
  return {
    settings,
    draft: {
      ...draft,
      address: address.trim(),
      preset,
      auth,
      clientId: auth === draft.auth ? draft.clientId : "",
      imapHost: settings.imapHost,
      imapPort: String(settings.imapPort),
      imapSecurity: "tls",
      smtpHost: settings.smtpHost,
      smtpPort: String(settings.smtpPort),
      smtpSecurity: settings.smtpSecurity,
    },
  };
}

/** Moves a new-account draft to manual setup without leaking an unrelated preset's servers. */
export function applyManualEmailSetup(draft: EmailDraft, address = draft.address): EmailDraft {
  const baseServers = draft.preset === "custom" ? {} : serverFields(EMAIL_PRESETS.custom);
  return {
    ...draft,
    ...baseServers,
    address,
    preset: "custom",
    auth: "password",
    clientId: "",
  };
}

export function microsoftSmtpHost(address: string) {
  const domain = extractEmailDomain(address);
  return domain && MICROSOFT_CONSUMER_DOMAINS.has(domain)
    ? "smtp-mail.outlook.com"
    : EMAIL_PRESETS.outlook.smtpHost;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const security = (value: unknown, fallback: MailSecurity): MailSecurity =>
  value === "tls" || value === "starttls" ? value : fallback;
const port = (value: unknown, fallback: number) =>
  String(typeof value === "number" && Number.isInteger(value) ? value : fallback);

export function emailDraftFromAccount(account?: MessagingAccount | null): EmailDraft {
  const config = account?.config ?? {};
  const preset = EMAIL_PRESET_IDS.find((id) => id === config.preset) ?? "gmail";
  const defaults = EMAIL_PRESETS[preset];
  if (!account) {
    return {
      preset,
      auth: emailAuthFor(preset),
      address: "",
      displayName: "",
      username: "",
      password: "",
      clientId: "",
      ...serverFields(defaults),
    };
  }
  return {
    preset,
    auth:
      preset === "outlook"
        ? "microsoft"
        : (EMAIL_AUTHS.find((auth) => auth === config.auth) ?? emailAuthFor(preset)),
    address: text(config.address) || account.identity,
    displayName: text(config.displayName),
    username: text(config.username),
    password: "",
    imapHost: text(config.imapHost) || defaults.imapHost,
    imapPort: port(config.imapPort, defaults.imapPort),
    imapSecurity: security(config.imapSecurity, defaults.imapSecurity),
    smtpHost: text(config.smtpHost) || defaults.smtpHost,
    smtpPort: port(config.smtpPort, defaults.smtpPort),
    smtpSecurity: security(config.smtpSecurity, defaults.smtpSecurity),
    clientId: text(config.clientId),
  };
}

function parsePort(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return parsed >= 1 && parsed <= 65535 ? parsed : null;
}

export type SaveInputResult =
  | { ok: true; input: SaveMessagingAccountInput }
  | { ok: false; error: string };

/**
 * Maps the form to the native save input. Native validates and tests before saving; this only
 * rejects drafts that cannot work. An empty password on edit sends no secret, keeping the stored one;
 * without a new sign-in an edit keeps the stored Google or Microsoft tokens.
 */
export function emailSaveInput(
  draft: EmailDraft,
  { id, authHandle }: { id?: string; authHandle?: string } = {},
): SaveInputResult {
  const address = draft.address.trim();
  if (!isValidEmailAddress(address)) return { ok: false, error: t("Enter a valid email address.") };
  const imapPort = parsePort(draft.imapPort);
  const smtpPort = parsePort(draft.smtpPort);
  if (!draft.imapHost.trim() || !draft.smtpHost.trim())
    return { ok: false, error: t("Enter the incoming and outgoing mail servers.") };
  if (imapPort === null || smtpPort === null)
    return { ok: false, error: t("Server ports must be numbers from 1 to 65535.") };
  const { auth } = draft;
  if (draft.preset === "outlook" && auth !== "microsoft")
    return {
      ok: false,
      error: t(
        "Outlook.com, Hotmail and Microsoft 365 mailboxes sign in with Microsoft instead of a password.",
      ),
    };
  if (auth === "password" && !id && draft.password === "")
    return { ok: false, error: t("Enter the password or app password.") };
  if (auth === "microsoft" && !id && !authHandle)
    return { ok: false, error: t("Sign in with Microsoft first.") };
  if (auth === "google" && !id && !authHandle)
    return { ok: false, error: t("Sign in with Google first.") };
  const clientId = draft.clientId.trim();
  const input: SaveMessagingAccountInput = {
    provider: "email",
    label: address,
    config: {
      preset: draft.preset,
      address,
      displayName: draft.displayName.trim(),
      username: draft.username.trim() || address,
      imapHost: draft.imapHost.trim(),
      imapPort,
      imapSecurity: draft.imapSecurity,
      smtpHost: draft.smtpHost.trim(),
      smtpPort,
      smtpSecurity: draft.smtpSecurity,
      auth,
      ...(auth !== "password" && clientId ? { clientId } : {}),
    },
  };
  if (id) input.id = id;
  if (auth === "password" && draft.password !== "") input.secret = { password: draft.password };
  if (auth !== "password" && authHandle) input.authHandle = authHandle;
  return { ok: true, input };
}

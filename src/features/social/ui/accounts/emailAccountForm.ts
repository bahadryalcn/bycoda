/** Email sender form values. Stored credentials are never loaded into the draft. */
import { t } from "../../../../shared/i18n";
import type { EmailAccount } from "../../model/outreach";
import type { EmailAccountSaveInput } from "../../model/socialActions";

export type EmailKind = "smtp" | "resend" | "postmark";

export type EmailDraft = {
  kind: EmailKind;
  from: string;
  name: string;
  host: string;
  port: string;
  secure: boolean;
  unsubscribeUrl: string;
  /** SMTP password or provider API key. Entered again whenever the provider changes. */
  secret: string;
};

export const EMAIL_KINDS: readonly EmailKind[] = ["smtp", "resend", "postmark"];

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createEmailDraft(account?: EmailAccount): EmailDraft {
  return {
    kind: account?.kind ?? "smtp",
    from: account?.from ?? "",
    name: account?.name ?? "",
    host: account?.host ?? "",
    port: String(account?.port ?? 587),
    secure: account?.secure ?? account?.port === 465,
    unsubscribeUrl: account?.unsubscribeUrl ?? "",
    secret: "",
  };
}

/** A typed port and the encryption that goes with it: 465 starts with TLS, 587 and 25 can upgrade. */
export function withPort(port: string): Pick<EmailDraft, "port"> & Partial<EmailDraft> {
  const number = port.trim();
  if (number === "465") return { port, secure: true };
  return number === "587" || number === "25" ? { port, secure: false } : { port };
}

/** Match the Host's credential reuse rules so the editor can explain what is required before saving. */
export function requiresEmailSecret(draft: EmailDraft, account?: EmailAccount): boolean {
  return (
    !account ||
    draft.kind !== account.kind ||
    (draft.kind === "smtp" &&
      (draft.from.trim() !== account.from ||
        draft.host.trim().toLowerCase() !== account.host?.toLowerCase() ||
        Number(draft.port) !== account.port ||
        draft.secure !== (account.secure ?? account.port === 465)))
  );
}

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value.trim()).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The first problem with the form, in plain words, or undefined when it can be saved. Every
 * outbound email needs an HTTPS unsubscribe link (the Host refuses it otherwise).
 */
export function emailFormError(draft: EmailDraft, secretRequired: boolean): string | undefined {
  if (!draft.name.trim()) return t("Enter a name for this email account.");
  if (!ADDRESS.test(draft.from.trim())) return t("Enter the sender email address.");
  if (!draft.unsubscribeUrl.trim()) return t("Add an unsubscribe link before sending email.");
  if (!isHttpsUrl(draft.unsubscribeUrl)) return t("The unsubscribe link must start with https://.");
  if (draft.kind === "smtp") {
    if (!draft.host.trim()) return t("Enter the SMTP server.");
    const port = Number(draft.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return t("Enter a port between 1 and 65535.");
  }
  if (secretRequired && !draft.secret.trim())
    return draft.kind === "smtp" ? t("Enter the SMTP password.") : t("Enter the provider API key.");
  return undefined;
}

/** The `email.accounts.save` input for a valid draft. The secret is included only when entered. */
export function emailSaveInput(draft: EmailDraft, id?: string): EmailAccountSaveInput {
  const base = {
    ...(id ? { id } : {}),
    kind: draft.kind,
    from: draft.from.trim(),
    name: draft.name.trim(),
    unsubscribeUrl: draft.unsubscribeUrl.trim(),
    ...(draft.secret.trim() ? { secret: draft.secret } : {}),
  };
  return draft.kind === "smtp"
    ? {
        ...base,
        host: draft.host.trim(),
        port: Number(draft.port),
        secure: draft.secure,
      }
    : base;
}

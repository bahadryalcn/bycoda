import { z } from "zod";

const host = z
  .string()
  .max(253)
  .regex(/^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*$/i);
const port = z.number().int().min(1).max(65535);
export const personalMailSchema = z.strictObject({
  imapHost: host,
  imapPort: port,
  smtpHost: host,
  smtpPort: port,
  smtpSecurity: z.enum(["tls", "starttls"]),
  archive: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[^\r\n\0]+$/)
    .optional(),
});

function preset(
  imapHost: string,
  smtpHost: string,
  smtpPort = 465,
): z.infer<typeof personalMailSchema> {
  return {
    imapHost,
    imapPort: 993,
    smtpHost,
    smtpPort,
    smtpSecurity: smtpPort === 465 ? "tls" : "starttls",
  };
}

export const personalMailPresets = {
  gmail: preset("imap.gmail.com", "smtp.gmail.com"),
  icloud: preset("imap.mail.me.com", "smtp.mail.me.com", 587),
  outlook: preset("outlook.office365.com", "smtp-mail.outlook.com", 587),
  microsoft365: preset("outlook.office365.com", "smtp.office365.com", 587),
  yahoo: preset("imap.mail.yahoo.com", "smtp.mail.yahoo.com"),
};

const provider = z.enum(["gmail", "icloud", "outlook", "microsoft365", "yahoo", "custom"]);
const secret = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\0\r\n]+$/);
const https = z
  .url({ protocol: /^https$/ })
  .max(4096)
  .refine((s) => {
    const u = new URL(s);
    return !u.username && !u.password && !u.hash;
  });
const timeZone = z
  .string()
  .min(1)
  .max(80)
  .refine((zone) => {
    try {
      // oxlint-disable-next-line bycoda/app-locale-formatting -- only checks that the zone exists, nothing is formatted
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  });
export const personalAccountInputSchema = z
  .strictObject({
    address: z.email().max(254),
    provider,
    mail: personalMailSchema.optional(),
    calendar: z
      .discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("ics"), url: https }),
        z.strictObject({ kind: z.literal("caldav") }),
      ])
      .optional(),
    timeZone,
    appPassword: secret.optional(),
  })
  .superRefine((a, ctx) => {
    const microsoft = a.provider === "outlook" || a.provider === "microsoft365";
    if (
      a.calendar?.kind === "caldav" &&
      (microsoft || a.provider === "gmail" || /@(gmail|googlemail)\.com$/i.test(a.address))
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Google Calendar CalDAV requires OAuth2 and rejects app passwords. Use a private ICS link for read-only Google or Microsoft calendars.",
      });
    }
    const needsAuth = !!a.mail || a.calendar?.kind === "caldav";
    if (!a.mail && !a.calendar)
      ctx.addIssue({ code: "custom", message: "Choose mail or calendar." });
    if (microsoft && needsAuth)
      ctx.addIssue({
        code: "custom",
        message: "Microsoft mail requires OAuth2. App passwords cannot authenticate IMAP.",
      });
    if (needsAuth !== !!a.appPassword)
      ctx.addIssue({ code: "custom", message: "Check account credentials." });
    if (a.provider !== "custom" && a.mail) {
      const defaults = personalMailPresets[a.provider];
      if (
        a.mail.imapHost !== defaults.imapHost ||
        a.mail.smtpHost !== defaults.smtpHost ||
        a.mail.imapPort !== defaults.imapPort ||
        a.mail.smtpPort !== defaults.smtpPort ||
        a.mail.smtpSecurity !== defaults.smtpSecurity
      )
        ctx.addIssue({ code: "custom", message: "Use custom for other servers." });
    }
  });
export type PersonalAccountInput = z.infer<typeof personalAccountInputSchema>;
export const personalAccountSchema = z.strictObject({
  id: z.uuid(),
  address: z.email(),
  provider,
  mail: z.boolean(),
  calendar: z.enum(["ics", "caldav"]).optional(),
  timeZone: z.string(),
  credentialSaved: z.boolean(),
  needsSignIn: z.boolean().optional(),
  /** True when the account signs in through the browser instead of with a password or link. */
  browserSignIn: z.boolean().optional(),
});
export type PersonalAccount = z.infer<typeof personalAccountSchema>;
export const personalAccountsRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("oauth.start"),
    provider: z.enum(["google", "microsoft"]),
    services: z
      .array(z.enum(["mail", "calendar"]))
      .min(1)
      .max(2),
    timeZone,
    /**
     * Adds the services to this saved browser sign-in, or repairs them there, instead of making a
     * new entry. The same person has to sign in. Other services of the account stay as they are.
     */
    accountId: z.uuid().optional(),
  }),
  z.strictObject({ op: z.literal("oauth.status"), id: z.uuid() }),
  z.strictObject({ op: z.literal("oauth.cancel"), id: z.uuid() }),
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("add"), account: personalAccountInputSchema }),
  z.strictObject({ op: z.literal("test"), id: z.uuid() }),
  z.strictObject({ op: z.literal("remove"), id: z.uuid() }),
]);
export const personalAccountFailureSchema = z.strictObject({
  stage: z.enum(["mail_read", "mail_send", "calendar"]),
  code: z.enum([
    "app_password_required",
    "oauth_required",
    "wrong_credentials",
    "imap_disabled",
    "unavailable",
    "discovery_failed",
    "sign_in_expired",
    "consent_missing",
    "admin_consent_required",
    "not_supported",
  ]),
});
export type PersonalAccountFailure = z.infer<typeof personalAccountFailureSchema>;
const service = z.enum(["mail", "calendar"]);
/**
 * Microsoft needs one code per service. While `pending`, `url`, `userCode` and `service` describe
 * the code to enter now, which changes after the first service is connected. `connected` with a
 * `code` means that only `service` is missing, for that reason.
 */
export const personalOAuthStatusSchema = z.strictObject({
  id: z.uuid(),
  state: z.enum(["pending", "connected", "failed", "expired"]),
  code: z.string().optional(),
  url: z.url().optional(),
  userCode: z.string().optional(),
  service: service.optional(),
});
export const personalSignInSchema = z.strictObject({ google: z.boolean(), microsoft: z.boolean() });
export const personalAccountsResponseSchema = z.union([
  z.strictObject({
    oauth: z.strictObject({
      id: z.uuid(),
      state: z.literal("pending"),
      url: z.url(),
      userCode: z.string().optional(),
      service: service.optional(),
      code: z.never().optional(),
    }),
    accounts: z.never().optional(),
    signIn: z.never().optional(),
    tested: z.never().optional(),
    failure: z.never().optional(),
  }),
  z.strictObject({
    accounts: z.array(personalAccountSchema),
    signIn: personalSignInSchema,
    oauth: personalOAuthStatusSchema.optional(),
    tested: z.boolean().optional(),
    failure: personalAccountFailureSchema.optional(),
  }),
]);
export type PersonalAccountsRequest = z.infer<typeof personalAccountsRequestSchema>;
export type PersonalAccountsResponse = z.infer<typeof personalAccountsResponseSchema>;

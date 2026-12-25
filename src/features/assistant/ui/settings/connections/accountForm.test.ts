import { expect, it, vi } from "vitest";
vi.mock("../../../../../shared/i18n", () => ({ t: (key: string) => key }));
import {
  accountInput,
  connectableService,
  connectMethods,
  createAccountDraft,
  missingServiceText,
  replacesAccount,
  signInRequest,
  testedHalves,
  type AccountDraft,
} from "./accountForm";

const none = { google: false, microsoft: false };
const draft = (provider: AccountDraft["provider"], patch: Partial<AccountDraft> = {}) => ({
  ...createAccountDraft(provider, none, "me@example.com"),
  ...patch,
});
const secrets = (appPassword = "", calendarLink = "") => ({ appPassword, calendarLink });
const account = (result: ReturnType<typeof accountInput>) => {
  if ("errors" in result) throw new Error(JSON.stringify(result.errors));
  return result.account;
};

it("offers browser sign-in only where the Host has a client, and never an app password for Microsoft", () => {
  expect(connectMethods("gmail", none)).toEqual(["password", "link"]);
  expect(connectMethods("gmail", { google: true, microsoft: false })[0]).toBe("oauth");
  expect(connectMethods("outlook", none)).toEqual(["link"]);
  expect(connectMethods("outlook", { google: false, microsoft: true })).toEqual(["oauth", "link"]);
});

it("connects Gmail mail with an app password and its calendar only through a private link", () => {
  const mailOnly = account(accountInput(draft("gmail"), secrets("abcd efgh")));
  expect(mailOnly).toMatchObject({ provider: "gmail", appPassword: "abcd efgh" });
  expect(mailOnly.calendar).toBeUndefined();
  const both = account(
    accountInput(draft("gmail"), secrets("abcd", "https://calendar.google.com/private/basic.ics")),
  );
  expect(both.calendar).toEqual({
    kind: "ics",
    url: "https://calendar.google.com/private/basic.ics",
  });
});

it("keeps a private link required when the replaced account read one", () => {
  expect(accountInput(draft("gmail"), secrets("abcd"), true)).toEqual({
    errors: { calendarLink: "Paste the private calendar link." },
  });
});

it("sends a calendar link without any password and accepts a webcal address", () => {
  const input = account(
    accountInput(
      draft("outlook", { address: "me@contoso.com" }),
      secrets("", "webcal://outlook.office365.com/a.ics"),
    ),
  );
  expect(input.provider).toBe("microsoft365");
  expect(input.calendar).toEqual({ kind: "ics", url: "https://outlook.office365.com/a.ics" });
  expect(input.mail).toBeUndefined();
  expect(input.appPassword).toBeUndefined();
});

it("refuses a link that is not https before anything is sent", () => {
  const result = accountInput(
    draft("outlook", { address: "me@outlook.com" }),
    secrets("", "http://example.com/a.ics"),
  );
  expect(result).toEqual({
    errors: { calendarLink: "Use the full private link that starts with https." },
  });
});

it("fills the servers of another provider from the address and reports bad ports", () => {
  const input = account(accountInput(draft("custom"), secrets("pw")));
  expect(input.mail).toEqual({
    imapHost: "imap.example.com",
    imapPort: 993,
    smtpHost: "smtp.example.com",
    smtpPort: 465,
    smtpSecurity: "tls",
  });
  expect(accountInput(draft("custom", { imapPort: "x" }), secrets("pw"))).toEqual({
    errors: { servers: "Check the server names and ports." },
  });
});

it("asks for a service, an address and a password before sending", () => {
  expect(
    accountInput(draft("icloud", { address: "me", mail: false, calendar: false }), secrets()),
  ).toEqual({
    errors: {
      address: "Enter a valid email address.",
      appPassword: "Enter the app password.",
      services: "Choose mail or calendar.",
    },
  });
});

it("requests exactly the chosen services from Microsoft and Google", () => {
  expect(signInRequest(draft("outlook"))).toMatchObject({
    provider: "microsoft",
    services: ["mail", "calendar"],
  });
  expect(signInRequest(draft("outlook", { mail: false })).services).toEqual(["calendar"]);
  expect(signInRequest(draft("gmail", { mail: false })).services).toEqual(["calendar"]);
});

it("names the missing service and the reason it was left out", () => {
  expect(missingServiceText({ service: "calendar", code: "different_account" })).toBe(
    "Calendar is not connected. That was a different account. Sign in with the same account as before.",
  );
  expect(missingServiceText({ service: "mail", code: "cancelled" })).toBe(
    "Mail is not connected. Sign-in was cancelled.",
  );
});

it("replaces an old entry only with one that carries everything it did", () => {
  const old = {
    id: "old",
    address: "Me@Example.com",
    provider: "outlook" as const,
    mail: true,
    calendar: "caldav" as const,
    timeZone: "UTC",
    credentialSaved: false,
  };
  const next = { ...old, id: "new", address: "me@example.com" };
  expect(replacesAccount(next, old)).toBe(true);
  expect(replacesAccount({ ...next, calendar: undefined }, old)).toBe(false);
  expect(replacesAccount({ ...next, mail: false }, old)).toBe(false);
  expect(replacesAccount({ ...next, address: "you@example.com" }, old)).toBe(false);
});

it("offers the missing service only to a browser sign-in that has one", () => {
  const signedIn = {
    id: "id",
    address: "me@gmail.com",
    provider: "gmail" as const,
    mail: true,
    timeZone: "UTC",
    credentialSaved: true,
    browserSignIn: true,
  };
  expect(connectableService(signedIn)).toBe("calendar");
  expect(connectableService({ ...signedIn, mail: false, calendar: "caldav" })).toBe("mail");
  expect(connectableService({ ...signedIn, calendar: "caldav" })).toBeUndefined();
  // An app password cannot be extended by a browser sign-in.
  expect(connectableService({ ...signedIn, browserSignIn: undefined })).toBeUndefined();
});

it("names the half that failed and never claims the untested one works", () => {
  expect(testedHalves(false, { stage: "calendar", code: "discovery_failed" })).toEqual({
    mail: "works",
    calendar: "failed",
  });
  expect(testedHalves(false, { stage: "mail_send", code: "wrong_credentials" })).toEqual({
    mail: "failed",
    calendar: "rest",
  });
});

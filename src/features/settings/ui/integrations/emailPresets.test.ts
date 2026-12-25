import { describe, expect, it } from "vitest";
import {
  applyDiscoveredEmailSettings,
  applyEmailPreset,
  applyManualEmailSetup,
  blankEmailSetupDraft,
  emailDraftFromAccount,
  emailPresetChoices,
  emailPresetLabel,
  emailSaveInput,
  inferEmailPreset,
  normalizeDiscoveredSettings,
  type EmailDraft,
} from "./emailPresets";
import type { MessagingAccount } from "../../../messaging";

const blank = () => emailDraftFromAccount(null);
const filled = (overrides: Partial<EmailDraft> = {}): EmailDraft => ({
  ...applyEmailPreset(blank(), "gmail"),
  auth: "password",
  address: "owner@example.com",
  password: "app-password-fixture",
  ...overrides,
});

const savedAccount = (config: Record<string, unknown>): MessagingAccount => ({
  id: "acct-1",
  provider: "email",
  label: "owner@example.com",
  identity: "owner@example.com",
  config,
  connected: true,
  createdAt: 1,
  updatedAt: 1,
});

describe("email presets", () => {
  it("distinguishes personal Microsoft submission from work mail", () => {
    for (const address of [
      "ada@outlook.com",
      "ada@Hotmail.com",
      "ada@live.co.uk",
      "ada@msn.com",
      "ada@windowslive.com",
    ]) {
      expect(applyEmailPreset({ ...blank(), address }, "outlook").smtpHost).toBe(
        "smtp-mail.outlook.com",
      );
    }
    for (const address of ["ada@contoso.com", "ada@outlook.evil.com", "ada@hotmail.company.org"]) {
      expect(applyEmailPreset({ ...blank(), address }, "outlook").smtpHost).toBe(
        "smtp.office365.com",
      );
    }
  });
  it("prefills each preset's servers", () => {
    expect(applyEmailPreset(blank(), "outlook")).toMatchObject({
      imapHost: "outlook.office365.com",
      imapPort: "993",
      imapSecurity: "tls",
      smtpHost: "smtp.office365.com",
      smtpPort: "587",
      smtpSecurity: "starttls",
    });
    expect(applyEmailPreset(blank(), "yahoo")).toMatchObject({
      imapHost: "imap.mail.yahoo.com",
      smtpHost: "smtp.mail.yahoo.com",
      smtpPort: "465",
    });
    expect(applyEmailPreset(blank(), "icloud")).toMatchObject({
      imapHost: "imap.mail.me.com",
      smtpHost: "smtp.mail.me.com",
      smtpSecurity: "starttls",
    });
  });

  it("defaults Gmail to Google sign-in, Outlook to Microsoft and the rest to a password", () => {
    expect(blank()).toMatchObject({ preset: "gmail", auth: "google" });
    expect(applyEmailPreset(blank(), "outlook").auth).toBe("microsoft");
    expect(applyEmailPreset(blank(), "yahoo").auth).toBe("password");
    expect(applyEmailPreset(blank(), "icloud").auth).toBe("password");
    expect(applyEmailPreset(blank(), "custom").auth).toBe("password");
  });

  it("drops a client ID when the sign-in provider changes", () => {
    const outlook = { ...applyEmailPreset(blank(), "outlook"), clientId: "ms-app" };
    expect(applyEmailPreset(outlook, "gmail").clientId).toBe("");
    const gmail = { ...blank(), clientId: "google-app" };
    expect(applyEmailPreset(gmail, "gmail").clientId).toBe("google-app");
  });

  it("keeps a saved account's sign-in and falls back to the preset default", () => {
    const saved = (auth: string) => emailDraftFromAccount(savedAccount({ preset: "gmail", auth }));
    expect(saved("password").auth).toBe("password");
    expect(saved("other").auth).toBe("google");
  });

  it("offers Outlook / Hotmail / Microsoft 365 for new accounts without a password fallback", () => {
    expect(emailPresetChoices()).toEqual(["gmail", "outlook", "yahoo", "icloud", "custom"]);
    expect(emailPresetChoices("gmail")).toContain("outlook");
    expect(emailPresetLabel("outlook")).toContain("Outlook");
    expect(emailPresetLabel("outlook")).toContain("Hotmail");
    expect(emailPresetLabel("outlook")).toContain("Microsoft 365");
    expect(emailDraftFromAccount(savedAccount({ preset: "outlook", auth: "password" })).auth).toBe(
      "microsoft",
    );
    expect(emailSaveInput({ ...applyEmailPreset(filled(), "outlook"), auth: "password" }).ok).toBe(
      false,
    );
  });

  it("keeps typed servers when switching to Other", () => {
    const custom = applyEmailPreset({ ...filled(), imapHost: "mail.example.org" }, "custom");
    expect(custom.preset).toBe("custom");
    expect(custom.imapHost).toBe("mail.example.org");
  });

  it("infers known presets strictly from actual domains and official aliases", () => {
    expect(inferEmailPreset("ada@gmail.com")).toBe("gmail");
    expect(inferEmailPreset("  Ada+work@GoogleMail.COM ")).toBe("gmail");
    expect(inferEmailPreset("ada@outlook.com")).toBe("outlook");
    expect(inferEmailPreset("ada@hotmail.fr")).toBe("outlook");
    expect(inferEmailPreset("ada@live.co.uk")).toBe("outlook");
    expect(inferEmailPreset("ada@msn.com")).toBe("outlook");
    expect(inferEmailPreset("ada@windowslive.com")).toBe("outlook");
    expect(inferEmailPreset("ada@yahoo.com")).toBe("yahoo");
    expect(inferEmailPreset("ada@yahoo.co.uk")).toBe("yahoo");
    expect(inferEmailPreset("ada@ymail.com")).toBe("yahoo");
    expect(inferEmailPreset("ada@rocketmail.com")).toBe("yahoo");
    expect(inferEmailPreset("ada@myyahoo.com")).toBe("yahoo");
    expect(inferEmailPreset("ada@icloud.com")).toBe("icloud");
    expect(inferEmailPreset("ada@me.com")).toBe("icloud");
    expect(inferEmailPreset("ada@mac.com")).toBe("icloud");

    for (const unknownOrSpoofed of [
      "ada@gmail.evil.com",
      "ada@sub.gmail.com",
      "ada@mygmail.com",
      "ada@outlook.evil.com",
      "ada@hotmail.company.org",
      "ada@live.example.com",
      "ada@msn.fake.net",
      "ada@yahoo.evil.com",
      "ada@yahoo.co.jp",
      "ada@ymail.company.org",
      "ada@icloud.evil.com",
      "ada@sub.icloud.com",
      "ada@me.evil.com",
      "ada@contoso.com",
      "ada@gmail.com.",
      "ada@gmail..com",
      "invalid",
      "",
    ]) {
      expect(inferEmailPreset(unknownOrSpoofed), unknownOrSpoofed).toBeNull();
    }
  });

  it("applies discovered settings with IMAP TLS only and strict OAuth host matching", () => {
    const base = blankEmailSetupDraft();
    const generic = applyDiscoveredEmailSettings(base, "ada@example.org", {
      imapHost: " IMAP.Example.ORG ",
      imapPort: 993,
      smtpHost: "SMTP.Example.ORG",
      smtpPort: 587,
      smtpSecurity: "starttls",
    });
    expect(generic?.draft).toMatchObject({
      preset: "custom",
      auth: "password",
      address: "ada@example.org",
      imapHost: "imap.example.org",
      imapPort: "993",
      imapSecurity: "tls",
      smtpHost: "smtp.example.org",
      smtpPort: "587",
      smtpSecurity: "starttls",
    });

    const workspace = applyDiscoveredEmailSettings(base, "ada@corp.example", {
      imapHost: "imap.gmail.com",
      imapPort: 993,
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpSecurity: "tls",
    });
    expect(workspace?.draft).toMatchObject({
      preset: "gmail",
      auth: "google",
      imapSecurity: "tls",
    });

    const m365 = applyDiscoveredEmailSettings(base, "ada@contoso.com", {
      imapHost: "outlook.office365.com",
      imapPort: 993,
      smtpHost: "smtp.office365.com",
      smtpPort: 587,
      smtpSecurity: "starttls",
    });
    expect(m365?.draft).toMatchObject({
      preset: "outlook",
      auth: "microsoft",
      imapSecurity: "tls",
    });

    // Mismatched hosts must never receive Google or Microsoft OAuth tokens.
    const mixed = applyDiscoveredEmailSettings(base, "ada@corp.example", {
      imapHost: "outlook.office365.com",
      imapPort: 993,
      smtpHost: "smtp.evil.example",
      smtpPort: 587,
      smtpSecurity: "starttls",
    });
    expect(mixed?.draft).toMatchObject({ preset: "custom", auth: "password" });

    expect(
      normalizeDiscoveredSettings({
        imapHost: "https://imap.example.org",
        imapPort: 993,
        smtpHost: "smtp.example.org",
        smtpPort: 587,
        smtpSecurity: "starttls",
      }),
    ).toBeNull();
    expect(
      normalizeDiscoveredSettings({
        imapHost: "imap.example.org",
        imapPort: 0,
        smtpHost: "smtp.example.org",
        smtpPort: 587,
        smtpSecurity: "starttls",
      }),
    ).toBeNull();
  });

  it("resets preset servers on manual fallback while keeping already-typed custom servers", () => {
    const fromPreset = applyManualEmailSetup(
      applyEmailPreset({ ...blankEmailSetupDraft(), address: "ada@gmail.com" }, "gmail"),
      "ada@example.org",
    );
    expect(fromPreset).toMatchObject({
      preset: "custom",
      auth: "password",
      address: "ada@example.org",
      imapHost: "",
      smtpHost: "",
    });

    const customTyped = applyManualEmailSetup({
      ...blankEmailSetupDraft(),
      address: "ada@example.org",
      imapHost: "mail.example.org",
    });
    expect(customTyped.imapHost).toBe("mail.example.org");
  });
});

describe("email save input", () => {
  it("maps a new password account with numeric ports and the address as username", () => {
    const result = emailSaveInput(filled({ displayName: " Owner " }));
    expect(result).toEqual({
      ok: true,
      input: {
        provider: "email",
        label: "owner@example.com",
        config: {
          preset: "gmail",
          address: "owner@example.com",
          displayName: "Owner",
          username: "owner@example.com",
          imapHost: "imap.gmail.com",
          imapPort: 993,
          imapSecurity: "tls",
          smtpHost: "smtp.gmail.com",
          smtpPort: 465,
          smtpSecurity: "tls",
          auth: "password",
        },
        secret: { password: "app-password-fixture" },
      },
    });
  });

  it("keeps the stored password when an edit leaves it empty", () => {
    const draft = emailDraftFromAccount(
      savedAccount({
        ...applyEmailPreset(blank(), "gmail"),
        auth: "password",
        address: "owner@example.com",
      }),
    );
    expect(draft.auth).toBe("password");
    expect(draft.password).toBe("");
    const result = emailSaveInput(draft, { id: "acct-1" });
    expect(result.ok && result.input.id).toBe("acct-1");
    expect(result.ok && "secret" in result.input).toBe(false);
  });

  it("requires a password for a new password account", () => {
    expect(emailSaveInput(filled({ password: "" })).ok).toBe(false);
  });

  it("rejects an unusable address or port before calling native", () => {
    expect(emailSaveInput(filled({ address: "owner" })).ok).toBe(false);
    expect(emailSaveInput(filled({ imapPort: "99999" })).ok).toBe(false);
    expect(emailSaveInput(filled({ smtpHost: " " })).ok).toBe(false);
  });

  it("sends Microsoft accounts with the sign-in handle and never a password", () => {
    const draft = { ...applyEmailPreset(filled(), "outlook"), clientId: " client-fixture " };
    expect(emailSaveInput(draft).ok).toBe(false);
    const result = emailSaveInput(draft, { authHandle: "handle-1" });
    expect(result.ok && result.input.authHandle).toBe("handle-1");
    expect(result.ok && result.input.secret).toBeUndefined();
    expect(result.ok && result.input.config).toMatchObject({
      auth: "microsoft",
      clientId: "client-fixture",
    });
  });

  it("sends Google accounts with the sign-in handle and no password", () => {
    const clientId = " app.apps.googleusercontent.com ";
    const draft = filled({ auth: "google", password: "", clientId });
    expect(emailSaveInput(draft).ok).toBe(false);
    const result = emailSaveInput(draft, { authHandle: "browser-1" });
    expect(result.ok && result.input.authHandle).toBe("browser-1");
    expect(result.ok && result.input.secret).toBeUndefined();
    expect(result.ok && result.input.config).toMatchObject({
      preset: "gmail",
      auth: "google",
      clientId: "app.apps.googleusercontent.com",
    });
  });

  it("lets a Google edit keep its stored tokens without signing in again", () => {
    const result = emailSaveInput(filled({ auth: "google", password: "" }), { id: "acct-1" });
    expect(result.ok && result.input.authHandle).toBeUndefined();
    expect(result.ok && result.input.secret).toBeUndefined();
  });

  it("never sends a client ID or sign-in handle for an app password", () => {
    const result = emailSaveInput(filled({ clientId: "google-app" }), { authHandle: "browser-1" });
    expect(result.ok && result.input.config.clientId).toBeUndefined();
    expect(result.ok && result.input.authHandle).toBeUndefined();
    expect(result.ok && result.input.secret).toEqual({ password: "app-password-fixture" });
  });

  it("lets a Microsoft edit keep its stored tokens without signing in again", () => {
    const draft = applyEmailPreset(filled(), "outlook");
    const result = emailSaveInput(draft, { id: "acct-1" });
    expect(result.ok && result.input.authHandle).toBeUndefined();
  });

  it("restores a saved account's servers and ignores malformed config", () => {
    const draft = emailDraftFromAccount(
      savedAccount({
        preset: "custom",
        imapHost: "mail.example.org",
        imapPort: "x",
        smtpSecurity: 3,
      }),
    );
    expect(draft).toMatchObject({
      preset: "custom",
      address: "owner@example.com",
      imapHost: "mail.example.org",
      imapPort: "993",
      smtpSecurity: "starttls",
    });
  });
});

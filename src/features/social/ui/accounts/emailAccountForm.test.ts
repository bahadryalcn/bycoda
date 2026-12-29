import { describe, expect, it } from "vitest";
import { emailFormError, emailSaveInput, withPort, type EmailDraft } from "./emailAccountForm";

const draft: EmailDraft = {
  kind: "resend",
  from: "hello@example.com",
  name: "Newsletter",
  host: "",
  port: "587",
  secure: false,
  unsubscribeUrl: "https://example.com/unsubscribe",
  secret: "key",
};

describe("email account form", () => {
  it("sets the encryption that belongs to a known port and leaves another port alone", () => {
    expect(withPort("465")).toEqual({ port: "465", secure: true });
    expect(withPort("587")).toEqual({ port: "587", secure: false });
    expect(withPort("2525")).toEqual({ port: "2525" });
  });

  it("refuses an account without an https unsubscribe link", () => {
    expect(emailFormError({ ...draft, unsubscribeUrl: "" }, true)).toBe(
      "Add an unsubscribe link before sending email.",
    );
    expect(emailFormError({ ...draft, unsubscribeUrl: "http://example.com/u" }, true)).toBe(
      "The unsubscribe link must start with https://.",
    );
  });

  it("requires the secret when the account is created, but not when it is edited", () => {
    expect(emailFormError({ ...draft, secret: "" }, true)).toBe("Enter the provider API key.");
    expect(emailFormError({ ...draft, secret: "" }, false)).toBeUndefined();
  });

  it("checks SMTP server and port", () => {
    const smtp: EmailDraft = {
      ...draft,
      kind: "smtp",
      host: "",
      port: "70000",
    };
    expect(emailFormError(smtp, true)).toBe("Enter the SMTP server.");
    expect(emailFormError({ ...smtp, host: "smtp.example.com" }, true)).toBe(
      "Enter a port between 1 and 65535.",
    );
  });

  it("sends the secret only when one was entered and adds SMTP fields only for SMTP", () => {
    expect(emailSaveInput({ ...draft, secret: "" })).not.toHaveProperty("secret");
    expect(emailSaveInput(draft)).not.toHaveProperty("host");
    const input = emailSaveInput({
      ...draft,
      kind: "smtp",
      host: "smtp.example.com",
      port: "465",
      secure: true,
    });
    expect(input).toMatchObject({
      kind: "smtp",
      host: "smtp.example.com",
      port: 465,
      secure: true,
    });
  });
});

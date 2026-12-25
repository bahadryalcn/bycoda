// @vitest-environment happy-dom
import { expectErrorDetails } from "../errorDetails.test-support";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { EmailAccountsSettings } from "./EmailAccountsSettings";
import { enabledIntegrations } from "./IntegrationsSettings";
import { saveExperimentalFeature } from "../../model/experimentalFeatures";
import { SlackSettings } from "./SlackSettings";
import { TeamsSettings } from "./TeamsSettings";
import { MessagingAccountsCard, type AccountFormProps } from "./MessagingAccountsCard";
import type { MessagingAccount } from "../../../messaging";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => undefined) }));

// Raw error text sits behind the Details popover; open it and read the dialog it shows.
async function detailsText() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
  if (!trigger) return "";
  await act(async () => trigger.click());
  // The Details popover opens last, above any enclosing dialog.
  return [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? "";
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const input = (label: string) =>
  [...container.querySelectorAll<HTMLInputElement>(`input[aria-label="${label}"]`)].find(
    (item) => !item.closest("[hidden]"),
  )!;
async function fill(label: string, value: string) {
  await act(async () => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => !item.closest("[hidden]") && item.textContent?.includes(label),
  );
async function toggle(label: string) {
  const control = [...container.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)].find(
    (item) => !item.closest("[hidden]"),
  );
  expect(control, label).not.toBeUndefined();
  await act(async () => control!.click());
}
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}
async function openAdvanced() {
  await act(async () => {
    for (const summary of container.querySelectorAll<HTMLElement>(
      "details:not([open]) > summary",
    )) {
      if (summary.textContent?.trim() === "Advanced" && !summary.closest("[hidden]")) {
        summary.click();
      }
    }
  });
}

const account = (overrides: Partial<MessagingAccount> = {}): MessagingAccount => ({
  id: "acct-1",
  provider: "email" as const,
  label: "owner@example.com",
  identity: "owner@example.com",
  config: { preset: "gmail", address: "owner@example.com", auth: "password" },
  connected: true,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

it("retains account and new-account drafts while switching and locks pending saves", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "messaging_list_accounts")
      return [account(), account({ id: "acct-2", label: "Second" })];
    if (command === "messaging_save_account")
      return new Promise((resolve) => {
        finish = resolve;
      });
    throw new Error(`Unexpected command: ${command}`);
  });
  await act(async () => root.render(createElement(EmailAccountsSettings)));
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  const edit = async (index: number) => {
    const row = container.querySelectorAll('[role="listitem"]')[index]!;
    await act(async () =>
      [...row.querySelectorAll("button")].find((item) => item.textContent === "Edit")!.click(),
    );
  };
  const visibleInput = () =>
    [...container.querySelectorAll<HTMLInputElement>('input[aria-label="Display name"]')].find(
      (item) => !item.closest("[hidden]"),
    )!;
  const name = async (value: string) => {
    await openAdvanced();
    await act(async () => {
      const field = visibleInput();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await edit(0);
  await name("Draft A");
  await edit(1);
  await name("Draft B");
  await edit(0);
  expect(visibleInput().value).toBe("Draft A");
  await click("Add account");
  await fill("Email address", "draft@gmail.com");
  await edit(1);
  expect(visibleInput().value).toBe("Draft B");
  await click("Add account");
  expect(input("Email address").value).toBe("draft@gmail.com");
  await edit(0);
  await click("Save and test connection");
  expect(
    [...container.querySelectorAll<HTMLButtonElement>('[role="listitem"] button')].every(
      (item) => item.disabled || item.getAttribute("aria-disabled") === "true",
    ),
  ).toBe(true);
  expect(button("Add account")?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish(account()));
  await edit(1);
  expect(visibleInput().value).toBe("Draft B");
});

it("applies a late form completion only to its original account", async () => {
  vi.mocked(invoke).mockResolvedValue([account(), account({ id: "acct-2", label: "Second" })]);
  const callbacks = new Map<string, AccountFormProps>();
  function Form(props: AccountFormProps) {
    callbacks.set(props.account!.id, props);
    return createElement("div", null, `Editing ${props.account!.id}`);
  }
  await act(async () =>
    root.render(
      createElement(MessagingAccountsCard, {
        provider: "email",
        addLabel: "Add",
        describe: (value) => value.identity,
        Form,
      }),
    ),
  );
  const edit = async (index: number) =>
    act(async () => {
      const row = container.querySelectorAll('[role="listitem"]')[index]!;
      [...row.querySelectorAll("button")].find((item) => item.textContent === "Edit")!.click();
    });
  await edit(0);
  await edit(1);
  // Browser sign-ins can finish in hidden forms; each pending owner must stay locked.
  await act(async () => callbacks.get("acct-1")!.onSavingChange!(true));
  await act(async () => callbacks.get("acct-2")!.onSavingChange!(true));
  await act(async () => callbacks.get("acct-2")!.onSavingChange!(false));
  expect(
    [...container.querySelectorAll<HTMLButtonElement>('[role="listitem"] button')].every(
      (item) => item.disabled || item.getAttribute("aria-disabled") === "true",
    ),
  ).toBe(true);
  await act(async () => callbacks.get("acct-1")!.onSavingChange!(false));
  await act(async () => callbacks.get("acct-1")!.onSaved(account()));
  expect(
    [...container.querySelectorAll("div")].some(
      (item) => item.textContent === "Editing acct-2" && !item.closest("[hidden]"),
    ),
  ).toBe(true);
});

it("lists only stable services by default and includes experimental providers when enabled", () => {
  localStorage.clear();
  expect(enabledIntegrations().map((item) => item.id)).toEqual(["github", "jira"]);
  saveExperimentalFeature("messaging-email", true);
  saveExperimentalFeature("messaging-slack", true);
  saveExperimentalFeature("inbox-gitlab", true);
  const ids = enabledIntegrations().map((item) => item.id);
  expect(ids).toEqual(expect.arrayContaining(["github", "jira", "gitlab", "email", "slack"]));
  expect(ids).not.toContain("discord");
  expect(ids).not.toContain("teams");
  expect(ids).not.toContain("linear");
  expect(ids).not.toContain("azuredevops");
  localStorage.clear();
});

it("keeps a rejected email draft, then lists the verified account", async () => {
  const saved: unknown[] = [];
  let reject = true;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return saved;
    if (command === "messaging_save_account") {
      if (reject) throw new Error("IMAP login failed");
      saved.push(account({ label: "owner@gmail.com", identity: "owner@gmail.com" }));
      return saved[0];
    }
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });
  await act(async () => root.render(createElement(EmailAccountsSettings)));
  // With no account the address-first add form opens directly.
  expect(input("Email address")).not.toBeUndefined();
  expect(button("Sign in with Google")).toBeUndefined();
  await fill("Email address", "owner@gmail.com");
  // Typing alone never advances until Continue is clicked.
  expect(button("Sign in with Google")).toBeUndefined();
  await click("Continue");
  await openAdvanced();
  await toggle("Use an app password instead");
  await fill("Password or app password", "app-password-fixture");
  await click("Save and test connection");
  expect(await detailsText()).toContain("IMAP login failed");
  expect(input("Password or app password").value).toBe("app-password-fixture");

  reject = false;
  await click("Retry save and test");
  const save = vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === "messaging_save_account");
  expect(save).toHaveLength(2);
  expect(save[1]![1]).toMatchObject({
    input: { provider: "email", secret: { password: "app-password-fixture" } },
  });
  expect(container.querySelector('[role="listitem"]')?.textContent).toContain("owner@gmail.com");
  expect(container.querySelector('input[aria-label="Password or app password"]')).toBeNull();
  expect(button("Add account")).toBeDefined();
});

const browserStart = (handle: string) => ({
  handle,
  authorizeUrl: `https://accounts.example.com/authorize?state=${handle}`,
  expiresIn: 300,
});

it("signs Gmail in through the browser after address inference and hides Google app IDs by default", async () => {
  vi.useFakeTimers();
  let polls = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_browser_sign_in_start") return browserStart("browser-1");
    if (command === "messaging_browser_sign_in_poll") {
      polls += 1;
      return polls < 2
        ? { status: "pending" }
        : { status: "done", identity: "owner@googlemail.com" };
    }
    if (command === "messaging_save_account")
      return account({
        label: "owner@googlemail.com",
        identity: "owner@googlemail.com",
        config: { preset: "gmail", address: "owner@googlemail.com", auth: "google" },
      });
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });
  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "owner@googlemail.com");
  await click("Continue");
  expect(container.querySelector('input[aria-label="Password or app password"]')).toBeNull();
  expect(container.querySelector("details")?.open).toBe(false);
  await click("Sign in with Google");
  expect(invoke).toHaveBeenCalledWith("messaging_browser_sign_in_start", {
    purpose: "google",
    clientId: null,
    clientSecret: null,
    loginHint: "owner@googlemail.com",
  });
  expect(openUrl).toHaveBeenCalledWith("https://accounts.example.com/authorize?state=browser-1");
  expect(container.textContent).toContain("Finish signing in in your browser…");
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(polls).toBe(2);
  expect(container.textContent).toContain("Signed in as owner@googlemail.com");
  await click("Save and test connection");
  const save = vi
    .mocked(invoke)
    .mock.calls.find(([command]) => command === "messaging_save_account");
  expect(save?.[1]).toMatchObject({
    input: {
      provider: "email",
      authHandle: "browser-1",
      config: { preset: "gmail", auth: "google", address: "owner@googlemail.com" },
    },
  });
  expect((save![1] as { input: object }).input).not.toHaveProperty("secret");
});

it("offers the app password when Google sign-in is refused", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_browser_sign_in_start") return browserStart("browser-2");
    if (command === "messaging_browser_sign_in_poll")
      return { status: "denied", error: "Google refused this sign-in." };
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });
  vi.useFakeTimers();
  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "owner@gmail.com");
  await click("Continue");
  // The app password fallback is offered only after the browser sign-in fails.
  expect(button("Use an app password instead")).toBeUndefined();
  await click("Sign in with Google");
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  await expectErrorDetails(
    container,
    "Sign-in was declined in the browser.",
    "Google refused this sign-in.",
  );
  await click("Use an app password instead");
  expect(input("Password or app password")).not.toBeUndefined();
  expect(button("Sign in with Google")).toBeUndefined();
});

it("saves Slack after browser sign-in and cancels a pending sign-in on unmount", async () => {
  vi.useFakeTimers();
  let done = false;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_browser_sign_in_start") return browserStart("slack-1");
    if (command === "messaging_browser_sign_in_poll")
      return done ? { status: "done", identity: "Example Team" } : { status: "pending" };
    if (command === "messaging_browser_sign_in_cancel") return undefined;
    if (command === "messaging_save_account")
      return account({ provider: "slack", identity: "Example Team", config: {} });
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });
  await act(async () => root.render(createElement(SlackSettings)));
  await click("Sign in with Slack");
  await click("Open again");
  expect(openUrl).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  done = true;
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(invoke).toHaveBeenCalledWith("messaging_save_account", {
    input: { provider: "slack", config: {}, authHandle: "slack-1" },
  });

  await act(async () => root.unmount());
  root = createRoot(container);
  done = false;
  await act(async () => root.render(createElement(SlackSettings)));
  await click("Sign in with Slack");
  await act(async () => root.unmount());
  expect(invoke).toHaveBeenCalledWith("messaging_browser_sign_in_cancel", { handle: "slack-1" });
  root = createRoot(container);
});

it("does not read a failed account list as no accounts", async () => {
  vi.mocked(invoke).mockRejectedValue(new Error("Native unavailable"));
  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await expectErrorDetails(container, "Could not load messaging accounts.", "Native unavailable");
  expect(container.textContent).not.toContain("No email accounts connected yet.");
  expect(container.querySelector('input[aria-label="Email address"]')).toBeNull();
});

it("polls Microsoft sign-in at the returned interval and saves Teams with the handle", async () => {
  vi.useFakeTimers();
  let polls = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_microsoft_device_start")
      return {
        handle: "device-1",
        userCode: "ABCD-1234",
        verificationUri: "https://microsoft.com/devicelogin",
        expiresIn: 900,
        interval: 2,
        message: "",
      };
    if (command === "messaging_microsoft_device_poll") {
      polls += 1;
      return { status: polls < 2 ? "pending" : "done" };
    }
    if (command === "messaging_save_account")
      return account({
        provider: "teams",
        identity: "owner@contoso.example",
        config: { tenant: "common" },
      });
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });
  await act(async () => root.render(createElement(TeamsSettings)));
  await click("Sign in with Microsoft");
  expect(container.textContent).toContain("ABCD-1234");
  await act(async () => vi.advanceTimersByTimeAsync(1999));
  expect(polls).toBe(0);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(polls).toBe(1);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(polls).toBe(2);
  expect(invoke).toHaveBeenCalledWith("messaging_save_account", {
    input: { provider: "teams", config: { tenant: "common" }, authHandle: "device-1" },
  });
});

it("shows a sign-in start failure inline and stops", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_microsoft_device_start")
      throw new Error("Microsoft sign-in needs an app registration client ID.");
    throw new Error(`Unexpected command: ${command}`);
  });
  await act(async () => root.render(createElement(TeamsSettings)));
  await click("Sign in with Microsoft");
  expect(container.textContent).toContain("Microsoft sign-in could not start.");
  expect(await detailsText()).toContain("needs an app registration");
  expect(
    vi.mocked(invoke).mock.calls.some(([command]) => command === "messaging_microsoft_device_poll"),
  ).toBe(false);
});

async function chooseProvider(label: string) {
  const trigger = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      !item.closest("[hidden]") &&
      (item.textContent?.includes("Other IMAP/SMTP") || item.textContent?.includes("Gmail")),
  );
  expect(trigger, "Provider select").toBeDefined();
  await act(async () => trigger!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes(label),
  );
  expect(option, label).toBeDefined();
  await act(async () => option!.click());
}

it("connects Outlook with custom client ID via manual escape without a password fallback", async () => {
  vi.useFakeTimers();
  const customClientId = "1b2c3d4e-0000-4abc-8def-0123456789ab";
  let polls = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_microsoft_device_start") {
      const payload = args as { clientId: string | null };
      if (!payload.clientId)
        throw new Error(
          "Microsoft sign-in needs an app registration. Add a client ID in advanced options.",
        );
      return {
        handle: "outlook-device-1",
        userCode: "OUTL-9876",
        verificationUri: "https://microsoft.com/devicelogin",
        expiresIn: 900,
        interval: 2,
        message: "",
      };
    }
    if (command === "messaging_microsoft_device_poll") {
      polls += 1;
      return { status: polls < 2 ? "pending" : "done" };
    }
    if (command === "messaging_save_account") {
      return account({
        identity: "ada@contoso.com",
        label: "ada@contoso.com",
        config: {
          preset: "outlook",
          address: "ada@contoso.com",
          auth: "microsoft",
          clientId: customClientId,
        },
      });
    }
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });

  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await click("Configure manually");
  await chooseProvider("Outlook / Hotmail / Microsoft 365");

  // Outlook never offers a password input or password fallback toggle, and hides app client ID by default.
  expect(container.querySelector('input[aria-label="Password or app password"]')).toBeNull();
  expect(container.querySelector('[aria-label="Use an app password instead"]')).toBeNull();
  expect(container.querySelector("details")?.open).toBe(false);
  expect(button("Sign in with Microsoft")?.getAttribute("aria-disabled")).toBe("true");

  await fill("Email address", "ada@contoso.com");
  await click("Sign in with Microsoft");

  // Without a bundled client ID, the error reveals Advanced so a custom client ID can be entered.
  expect(container.textContent).toContain("Microsoft sign-in could not start.");
  expect(container.querySelector("details")?.open).toBe(true);
  await fill("Microsoft app client ID", customClientId);

  await click("Sign in with Microsoft");
  expect(invoke).toHaveBeenCalledWith("messaging_microsoft_device_start", {
    purpose: "outlook",
    clientId: customClientId,
    tenant: null,
  });
  expect(container.textContent).toContain("OUTL-9876");

  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(polls).toBe(2);
  const save = vi
    .mocked(invoke)
    .mock.calls.find(([command]) => command === "messaging_save_account");
  expect(save?.[1]).toMatchObject({
    input: {
      provider: "email",
      authHandle: "outlook-device-1",
      config: {
        preset: "outlook",
        address: "ada@contoso.com",
        auth: "microsoft",
        clientId: customClientId,
      },
    },
  });
  expect((save![1] as { input: object }).input).not.toHaveProperty("secret");
});

it("surfaces blocked device flow and disabled SMTP protocol errors on Outlook setup", async () => {
  vi.useFakeTimers();
  let attempt = 0;
  let rejectSave = true;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_microsoft_device_start") {
      attempt += 1;
      return {
        handle: `outlook-device-${attempt}`,
        userCode: "CODE-1111",
        verificationUri: "https://microsoft.com/devicelogin",
        expiresIn: 900,
        interval: 1,
        message: "",
      };
    }
    if (command === "messaging_microsoft_device_poll") {
      if (attempt === 1)
        throw new Error(
          "Microsoft sign-in failed: AADSTS53003: Access has been blocked by Conditional Access policies.",
        );
      return { status: "done" };
    }
    if (command === "messaging_save_account") {
      if (rejectSave)
        throw new Error(
          "Outgoing mail (SMTP): The outgoing mail server rejected the sign-in (5.7.139 SmtpClientAuthentication is disabled for the Tenant.).",
        );
      return account({
        identity: "ada@outlook.com",
        label: "ada@outlook.com",
        config: { preset: "outlook", address: "ada@outlook.com", auth: "microsoft" },
      });
    }
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });

  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "ada@outlook.com");
  await click("Continue");
  await click("Sign in with Microsoft");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await expectErrorDetails(container, "Microsoft sign-in could not be completed.", "AADSTS53003");
  // No password fallback appears after Microsoft sign-in fails.
  expect(container.querySelector('input[aria-label="Password or app password"]')).toBeNull();

  // Second attempt finishes sign-in, hits disabled SMTP on verify, then retries with the same handle.
  await click("Sign in with Microsoft");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(await detailsText()).toContain("Outgoing mail (SMTP)");
  expect(container.querySelector('input[aria-label="Password or app password"]')).toBeNull();

  rejectSave = false;
  await click("Retry save and test");
  const saves = vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === "messaging_save_account");
  expect(saves).toHaveLength(2);
  expect(saves[1]![1]).toMatchObject({
    input: { authHandle: "outlook-device-2", config: { preset: "outlook", auth: "microsoft" } },
  });
});

it("infers Yahoo and iCloud aliases without discovery and validates invalid addresses on Continue", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });
  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "not-an-email");
  await click("Continue");
  expect(container.textContent).toContain("Enter a valid email address.");

  await fill("Email address", "ada@rocketmail.com");
  await click("Continue");
  expect(container.textContent).toContain("Yahoo");
  expect(input("Password or app password")).not.toBeUndefined();
  expect(
    vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "messaging_discover_email_settings"),
  ).toBe(false);

  await fill("Password or app password", "yahoo-only-fixture");
  await click("Change");
  await fill("Email address", "ada@me.com");
  await click("Continue");
  expect(container.textContent).toContain("iCloud");
  expect(input("Password or app password").value).toBe("");
  expect(
    vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "messaging_discover_email_settings"),
  ).toBe(false);
});

it("discovers unknown-domain hosts, displays them before credentials with IMAP TLS only, and saves", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_discover_email_settings") {
      return {
        imapHost: "imap.example.org",
        imapPort: 993,
        smtpHost: "smtp.example.org",
        smtpPort: 587,
        smtpSecurity: "starttls",
      };
    }
    if (command === "messaging_save_account") {
      return account({
        label: "ada@example.org",
        identity: "ada@example.org",
        config: { preset: "custom", address: "ada@example.org", auth: "password" },
      });
    }
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });

  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "ada@example.org");
  await click("Continue");

  expect(invoke).toHaveBeenCalledWith("messaging_discover_email_settings", {
    domain: "example.org",
  });
  const hostsBox = container.querySelector('[data-discovered-hosts="true"]')!;
  const password = input("Password or app password");
  expect(hostsBox).not.toBeNull();
  expect(hostsBox.textContent).toContain("imap.example.org:993");
  expect(hostsBox.textContent).toContain("SSL/TLS");
  expect(hostsBox.textContent).toContain("smtp.example.org:587");
  expect(hostsBox.textContent).toContain("STARTTLS");
  // Discovered hosts must appear before credentials in document order.
  expect(
    Boolean(hostsBox.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING),
  ).toBe(true);

  await fill("Password or app password", "secret-pass");
  await click("Save and test connection");
  const save = vi
    .mocked(invoke)
    .mock.calls.find(([command]) => command === "messaging_save_account");
  expect(save?.[1]).toMatchObject({
    input: {
      provider: "email",
      secret: { password: "secret-pass" },
      config: {
        preset: "custom",
        address: "ada@example.org",
        imapHost: "imap.example.org",
        imapPort: 993,
        imapSecurity: "tls",
        smtpHost: "smtp.example.org",
        smtpPort: 587,
        smtpSecurity: "starttls",
        auth: "password",
      },
    },
  });
});

it("falls back to manual setup when discovery returns null and supports Retry lookup", async () => {
  let attempt = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_discover_email_settings") {
      attempt += 1;
      if (attempt === 1) return null;
      return {
        imapHost: "imap.custom.org",
        imapPort: 993,
        smtpHost: "smtp.custom.org",
        smtpPort: 465,
        smtpSecurity: "tls",
      };
    }
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });

  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "ada@custom.org");
  await click("Continue");

  expect(container.textContent).toContain(
    "Could not find mail server settings for this domain. Enter them manually or choose a provider.",
  );
  expect(input("Email address").value).toBe("ada@custom.org");
  expect(input("IMAP server")).not.toBeUndefined();
  expect(input("SMTP server")).not.toBeUndefined();

  await click("Retry lookup");
  expect(attempt).toBe(2);
  const hostsBox = container.querySelector('[data-discovered-hosts="true"]')!;
  expect(hostsBox).not.toBeNull();
  expect(hostsBox.textContent).toContain("imap.custom.org:993");
  expect(hostsBox.textContent).toContain("smtp.custom.org:465");
});

it("cancels in-flight discovery and ignores late results, and cancels pending sign-in on Change", async () => {
  let finishDiscovery!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "messaging_list_accounts") return [];
    if (command === "messaging_discover_email_settings") {
      return new Promise((resolve) => {
        finishDiscovery = resolve;
      });
    }
    if (command === "messaging_browser_sign_in_start") return browserStart("google-cancel-1");
    if (command === "messaging_browser_sign_in_cancel") return undefined;
    throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
  });

  await act(async () => root.render(createElement(EmailAccountsSettings)));
  await fill("Email address", "ada@slow.example");
  await click("Continue");
  expect(container.textContent).toContain("Looking up server settings…");

  await click("Cancel");
  expect(input("Email address").value).toBe("ada@slow.example");
  await act(async () =>
    finishDiscovery({
      imapHost: "imap.slow.example",
      imapPort: 993,
      smtpHost: "smtp.slow.example",
      smtpPort: 587,
      smtpSecurity: "starttls",
    }),
  );
  // Late discovery result must not hijack the form after Cancel.
  expect(container.querySelector('[data-discovered-hosts="true"]')).toBeNull();
  expect(button("Continue")).toBeDefined();

  // Changing email address while browser sign-in is pending cancels the native handle.
  await fill("Email address", "ada@gmail.com");
  await click("Continue");
  await click("Sign in with Google");
  await click("Change");
  expect(invoke).toHaveBeenCalledWith("messaging_browser_sign_in_cancel", {
    handle: "google-cancel-1",
  });
  expect(input("Email address").value).toBe("ada@gmail.com");
});

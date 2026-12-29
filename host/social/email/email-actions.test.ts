import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailAccount, Sequence } from "../../../src/features/social/model/outreach";
import type { SocialActionContext, SocialActionSpec } from "../core/social-actions";
import type { SocialPrincipal } from "../social";
import {
  audienceFixture,
  emailAccount,
  fakeService,
  NOW,
  OWNER,
  personFor,
  xAccount,
} from "../outreach/outreach-test-support";
import type { SecretValueStore } from "../../secrets/secret-store";
import { emailActions } from "./email-actions";
import { readEmailSecret } from "./email-secrets";

let fixture: Awaited<ReturnType<typeof audienceFixture>>;
beforeEach(async () => {
  fixture = await audienceFixture();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await fixture.cleanup();
});

/** In-memory vault with the same get/set/delete shape the host passes in. */
function memoryVault() {
  const values = new Map<string, string>();
  const vault: SecretValueStore = {
    get: async (ref) => values.get(ref),
    set: async (ref, value) => {
      values.set(ref, value);
    },
    delete: async (ref) => {
      values.delete(ref);
    },
  };
  return { vault, values };
}

function run(
  name: string,
  principal: SocialPrincipal,
  input: Record<string, unknown>,
  options: { settings?: Record<string, string>; vault?: SecretValueStore } = {},
) {
  const fake = fakeService({
    audience: fixture.audience,
    settings: options.settings,
    accounts: [xAccount()],
  });
  const ctx = {
    service: fake.service,
    store: fixture.audience,
    now: () => NOW,
    principal,
    operationId: "op-1",
    ...(options.vault ? { emailSecrets: options.vault } : {}),
  } as unknown as SocialActionContext;
  return (emailActions[name] as SocialActionSpec).run(ctx, input);
}

const validAccount = {
  kind: "resend",
  from: "hello@example.com",
  name: "Brand mail",
  unsubscribeUrl: "https://example.com/unsubscribe",
  secret: "re_test_key",
};

const smtpAccount = {
  ...validAccount,
  kind: "smtp",
  host: "smtp.example.com",
  port: 465,
  secure: true,
};

async function saveAccount(vault: SecretValueStore, input = validAccount) {
  return (await run("email.accounts.save", OWNER, input, { vault })) as EmailAccount;
}

describe("email.accounts.save", () => {
  it("refuses an account without an HTTPS unsubscribe link", async () => {
    const { vault } = memoryVault();
    await expect(
      run("email.accounts.save", OWNER, { ...validAccount, unsubscribeUrl: undefined }, { vault }),
    ).rejects.toThrow("Invalid unsubscribe link.");
    await expect(
      run(
        "email.accounts.save",
        OWNER,
        { ...validAccount, unsubscribeUrl: "http://example.com/u" },
        { vault },
      ),
    ).rejects.toThrow("HTTPS");
  });

  it("stores the credentials in the vault and only the reference in the account record", async () => {
    const { vault, values } = memoryVault();
    const saved = (await run("email.accounts.save", OWNER, validAccount, { vault })) as Record<
      string,
      unknown
    >;
    expect(saved).toMatchObject({
      kind: "resend",
      from: "hello@example.com",
      unsubscribeUrl: "https://example.com/unsubscribe",
    });
    expect(JSON.stringify(saved)).not.toContain("re_test_key");
    expect(values.get(`outreach-email.${String(saved.id)}`)).toBe(
      JSON.stringify({ apiKey: "re_test_key", binding: "resend" }),
    );
  });

  it("requires the owner principal (registry flag)", () => {
    expect(emailActions["email.accounts.save"]).toMatchObject({ ownerOnly: true });
    expect(emailActions["email.accounts.remove"]).toMatchObject({ ownerOnly: true });
    expect(emailActions["email.accounts.test"]).toMatchObject({ ownerOnly: true });
  });

  it("does not expose the host vault when none is configured", async () => {
    await expect(run("email.accounts.save", OWNER, validAccount)).rejects.toThrow(
      "not available on this host",
    );
  });

  it("preserves an SMTP password on a metadata edit and never returns it", async () => {
    const { vault, values } = memoryVault();
    const saved = await saveAccount(vault, smtpAccount);
    const [previousSecret] = values.values();
    const name = "New name";
    const updated = await run(
      "email.accounts.save",
      OWNER,
      { ...smtpAccount, id: saved.id, name, host: "SMTP.EXAMPLE.COM", secret: undefined },
      { vault },
    );
    expect(updated).toMatchObject({ id: saved.id, name, createdAt: saved.createdAt });
    expect(JSON.stringify(updated)).not.toContain(validAccount.secret);
    expect([...values.values()]).toEqual([previousSecret]);
  });

  it.each([{ host: "other.example.com" }, { port: 587 }, { secure: false }])(
    "does not reuse the SMTP password after changing the connection %o",
    async (endpoint) => {
      const { vault, values } = memoryVault();
      const saved = await saveAccount(vault, smtpAccount);
      const [previousSecret] = values.values();
      await expect(
        run(
          "email.accounts.save",
          OWNER,
          { ...smtpAccount, ...endpoint, id: saved.id, secret: undefined },
          { vault },
        ),
      ).rejects.toThrow("Enter the provider secret again");
      expect(await fixture.audience.getRecord("email-account", saved.id)).toEqual(saved);
      expect([...values.values()]).toEqual([previousSecret]);
    },
  );

  it("keeps the previous credential when storing updated metadata fails", async () => {
    const { vault, values } = memoryVault();
    const saved = await saveAccount(vault);
    const [previousSecret] = values.values();
    vi.spyOn(fixture.audience, "putRecord").mockRejectedValueOnce(new Error("database busy"));
    await expect(
      run(
        "email.accounts.save",
        OWNER,
        { ...validAccount, id: saved.id, name: "Changed", secret: "replacement-token" },
        { vault },
      ),
    ).rejects.toThrow("database busy");
    expect(await fixture.audience.getRecord("email-account", saved.id)).toEqual(saved);
    expect([...values.values()]).toEqual([previousSecret]);
  });

  it("restores metadata and credentials when the vault changes the value then rejects", async () => {
    const { vault } = memoryVault();
    const saved = await saveAccount(vault);
    const set = vault.set.bind(vault);
    vi.spyOn(vault, "set").mockImplementationOnce(async (ref, value) => {
      await set(ref, value);
      throw new Error("vault unavailable");
    });
    await expect(
      run(
        "email.accounts.save",
        OWNER,
        { ...validAccount, id: saved.id, name: "Changed", secret: "replacement-token" },
        { vault },
      ),
    ).rejects.toThrow("vault unavailable");
    expect(await fixture.audience.getRecord("email-account", saved.id)).toEqual(saved);
    await expect(readEmailSecret(vault, saved)).resolves.toEqual({ apiKey: validAccount.secret });
  });

  it("refuses to use a replacement credential through a stale account snapshot", async () => {
    const { vault } = memoryVault();
    const saved = await saveAccount(vault, smtpAccount);
    const updated = (await run(
      "email.accounts.save",
      OWNER,
      { ...smtpAccount, id: saved.id, host: "replacement.example.com", secret: "new-password" },
      { vault },
    )) as EmailAccount;
    await expect(readEmailSecret(vault, saved)).rejects.toThrow("do not match this connection");
    await expect(readEmailSecret(vault, updated)).resolves.toEqual({
      user: saved.from,
      pass: "new-password",
    });
  });
});

describe("email.accounts.remove", () => {
  it.each(["draft", "active", "paused"] as const)(
    "keeps an account used by a %s sequence",
    async (status) => {
      const { vault, values } = memoryVault();
      const saved = await saveAccount(vault);
      const sequence: Sequence = {
        id: "sequence-1",
        listId: "list-1",
        name: "Follow-up",
        status,
        stopOnReply: true,
        pacing: { perHour: 1, perDay: 1, warmupDays: 0 },
        steps: [
          {
            id: "s1",
            accountId: saved.id,
            channel: "email",
            delayHours: 0,
            personalize: false,
            template: "Hi",
          },
        ],
        createdAt: NOW,
      };
      await fixture.audience.putRecord("sequence", sequence.id, sequence);
      await expect(
        run("email.accounts.remove", OWNER, { accountId: saved.id }, { vault }),
      ).rejects.toThrow("used by a message series");
      expect(await fixture.audience.getRecord("email-account", saved.id)).toEqual(saved);
      expect(values.size).toBe(1);
    },
  );

  it("keeps a usable account if the vault cannot delete the credential, then retries cleanly", async () => {
    const { vault, values } = memoryVault();
    const saved = await saveAccount(vault);
    const removeSecret = vault.delete.bind(vault);
    vi.spyOn(vault, "delete").mockImplementationOnce(async (ref) => {
      await removeSecret(ref);
      throw new Error("vault unavailable");
    });
    const remove = () => run("email.accounts.remove", OWNER, { accountId: saved.id }, { vault });
    await expect(remove()).rejects.toThrow("vault unavailable");
    expect(await fixture.audience.getRecord("email-account", saved.id)).toEqual(saved);
    expect(values.size).toBe(1);
    await expect(remove()).resolves.toEqual({ removed: true });
    expect(await fixture.audience.getRecord("email-account", saved.id)).toBeUndefined();
    expect(values.size).toBe(0);
    await expect(remove()).resolves.toEqual({ removed: false });
  });

  it("restores the credential if removal fails after the vault write", async () => {
    const { vault } = memoryVault();
    const saved = await saveAccount(vault);
    const transaction = fixture.audience.transaction.bind(fixture.audience);
    vi.spyOn(fixture.audience, "transaction").mockImplementationOnce((write) =>
      transaction(async () => {
        await write();
        throw new Error("commit failed");
      }),
    );
    await expect(
      run("email.accounts.remove", OWNER, { accountId: saved.id }, { vault }),
    ).rejects.toThrow("commit failed");
    expect(await fixture.audience.getRecord("email-account", saved.id)).toEqual(saved);
    await expect(readEmailSecret(vault, saved)).resolves.toEqual({ apiKey: validAccount.secret });
  });
});

it("tests saved credentials with a provider read even when outgoing messages are disabled", async () => {
  const { vault } = memoryVault();
  const saved = await saveAccount(vault);
  const fetch = vi.fn(async () => new Response(JSON.stringify({ data: [] })));
  vi.stubGlobal("fetch", fetch);
  await expect(
    run(
      "email.accounts.test",
      OWNER,
      { accountId: saved.id },
      { vault, settings: { sending: "false" } },
    ),
  ).resolves.toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://api.resend.com/domains",
    expect.objectContaining({ method: "GET" }),
  );
});

describe("email.send", () => {
  const account = emailAccount();
  it("rechecks the sending switch after reading the credential", async () => {
    const fake = fakeService({ audience: fixture.audience });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await fixture.audience.putRecord("email-account", account.id, account);
    await fixture.audience.putPerson(
      personFor("p1", "acc-x", "fan-1", "contact-1", {
        emails: [{ address: "p1@example.org", source: "import", verified: true }],
      }),
    );
    const { vault } = memoryVault();
    vault.get = async () => {
      fake.settings.sending = "false";
      return JSON.stringify({ apiKey: "test-only" });
    };
    const ctx = {
      service: fake.service,
      store: fixture.audience,
      now: () => NOW,
      principal: OWNER,
      emailSecrets: vault,
    } as SocialActionContext;
    await expect(
      emailActions["email.send"].run(ctx, {
        emailAccountId: account.id,
        personId: "p1",
        subject: "Hi",
        body: "Body",
      }),
    ).rejects.toThrow("External sending is off");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends nothing while external sending is off", async () => {
    await fixture.audience.putRecord("email-account", account.id, account);
    await fixture.audience.putPerson(
      personFor("p1", "acc-x", "fan-1", "contact-1", {
        emails: [{ address: "p1@example.org", source: "import", verified: true }],
      }),
    );
    await expect(
      run(
        "email.send",
        OWNER,
        { emailAccountId: account.id, personId: "p1", subject: "Hi", body: "Body" },
        { settings: { sending: "false" } },
      ),
    ).rejects.toThrow("External sending is off");
  });

  it("refuses an AI caller unless email autonomy is autonomous for the account", async () => {
    await fixture.audience.putRecord("email-account", account.id, account);
    await fixture.audience.putPerson(
      personFor("p1", "acc-x", "fan-1", "contact-1", {
        emails: [{ address: "p1@example.org", source: "import", verified: true }],
      }),
    );
    const ai: SocialPrincipal = {
      kind: "external",
      actorId: "ai",
      provider: "assistant",
      projectId: "proj-1",
    };
    await expect(
      run("email.send", ai, {
        emailAccountId: account.id,
        personId: "p1",
        subject: "Hi",
        body: "Body",
      }),
    ).rejects.toThrow("Autonomous email is not enabled");
  });
});

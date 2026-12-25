import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SecretValueStore } from "../secrets/secret-store";
import { PersonalOAuth } from "./oauth/flows";
import { ConnectionFailure, PersonalError } from "./errors";
import type { AccessTokens } from "./oauth/flows";
import {
  GrantError,
  ordered,
  storedGrant,
  type Grant,
  type OAuthPorts,
  type Provider,
  type Service,
} from "./oauth/provider";
import {
  personalMailPresets,
  personalAccountInputSchema,
  personalAccountsRequestSchema,
  type PersonalAccountInput,
  type PersonalAccountsResponse,
  type PersonalAccount,
} from "../../src/shared/model/host-contracts/personal-accounts";

export { ConnectionFailure, PersonalError } from "./errors";
export type Account = Omit<PersonalAccountInput, "calendar"> & {
  id: string;
  calendar?: PersonalAccountInput["calendar"] | { kind: "graph" };
  /** Google, or Microsoft mail. */
  accessToken?: string;
  /** Microsoft calendar. */
  graphToken?: string;
  /** Services that need a new sign-in. The others still work. */
  failures?: Grant["failures"];
  collectionUrl?: string;
};
export type Authority = { signal: AbortSignal; authorized(): boolean | Promise<boolean> };
export async function check(ctx: Authority) {
  if (!(await ctx.authorized()) || ctx.signal.aborted)
    throw new PersonalError("Personal access expired.", "access_expired");
}
export function deadline(signal: AbortSignal, ms = 30_000) {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

const missing = (message = "Account unavailable.") => new PersonalError(message, "account_missing");
const ref = (id: string) => "personal." + id;
function view(a: Account): PersonalAccount {
  const needsSignIn = Object.keys(a.failures ?? {}).length > 0;
  return {
    id: a.id,
    address: a.address,
    provider: a.provider,
    mail: !!a.mail,
    // The contract only tells a read-only link from a calendar the assistant can change.
    calendar: a.calendar?.kind === "graph" ? "caldav" : a.calendar?.kind,
    timeZone: a.timeZone,
    credentialSaved: !needsSignIn,
    needsSignIn: a.failures && needsSignIn,
    // Only an account loaded from a stored grant tracks failures of its services.
    browserSignIn: a.failures ? true : undefined,
  };
}

/** Stands in for an account whose stored credentials cannot be read, so it can still be removed. */
const unreadable = (id: string): PersonalAccount => ({
  id,
  address: "unavailable@account.invalid",
  provider: "custom",
  mail: false,
  timeZone: "UTC",
  credentialSaved: false,
  needsSignIn: true,
});

function signedAccount(id: string, g: Grant, tokens: AccessTokens = {}): Account {
  const provider =
    g.provider === "google"
      ? "gmail"
      : /@(outlook|live|hotmail|msn)\./i.test(g.address)
        ? "outlook"
        : "microsoft365";
  return {
    id,
    provider,
    address: g.address,
    timeZone: g.timeZone,
    accessToken: g.provider === "google" ? (tokens.mail ?? tokens.calendar) : tokens.mail,
    graphToken: g.provider === "google" ? undefined : tokens.calendar,
    failures: g.failures,
    mail: g.services.includes("mail") ? personalMailPresets[provider] : undefined,
    calendar: g.services.includes("calendar")
      ? { kind: g.provider === "google" ? "caldav" : "graph" }
      : undefined,
  };
}
export class PersonalAccounts {
  readonly oauth: PersonalOAuth;
  private readonly active = new Map<string, AbortController>();
  constructor(
    readonly db: DatabaseSync,
    private readonly vault: SecretValueStore,
    private readonly test: (account: Account, signal: AbortSignal) => Promise<void>,
    ports: OAuthPorts = {},
  ) {
    this.oauth = new PersonalOAuth(ports);
    db.exec(`CREATE TABLE IF NOT EXISTS personal_accounts(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS personal_journal(id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL)`);
  }

  has(id: string) {
    return !!this.db.prepare("SELECT 1 FROM personal_accounts WHERE id=?").get(id);
  }

  /** Aborts together with the request, or when the account is removed. */
  scope(id: string, signal: AbortSignal) {
    const current = this.active.get(id) ?? new AbortController();
    this.active.set(id, current);
    return AbortSignal.any([signal, current.signal]);
  }

  private async verify(account: Account, ctx: Authority) {
    await check(ctx);
    await this.test(account, deadline(ctx.signal));
  }

  /** With a signal, also gets access tokens for the named services, or for all of them. */
  async load(id: string, signal?: AbortSignal, only?: Service): Promise<Account> {
    if (!this.has(id)) throw missing();
    const raw = await this.vault.get(ref(id));
    const item = JSON.parse(raw ?? "null");
    if (item?.oauth) {
      const grant = storedGrant.parse(item.oauth);
      if (!signal) return signedAccount(id, grant);
      const read = async () => {
        const fresh = JSON.parse((await this.vault.get(ref(id))) ?? "null");
        return storedGrant.parse(fresh.oauth);
      };
      const write = async (next: Grant) => {
        if (!this.has(id)) throw missing("Account removed.");
        await this.vault.set(ref(id), JSON.stringify({ oauth: next }));
        if (!this.has(id)) await this.vault.delete(ref(id));
      };
      const tokens: AccessTokens = {};
      for (const service of grant.services)
        if (!only || service === only)
          tokens[service] = await this.oauth.access(id, service, read, write, signal);
      if (!this.has(id)) {
        this.oauth.forget(id);
        throw missing("Account removed.");
      }
      return signedAccount(id, grant, tokens);
    }
    return { ...personalAccountInputSchema.parse(item), id };
  }

  /** Call when the server refused these credentials: the next load asks the provider again. */
  reject(a: Account) {
    for (const token of [a.accessToken, a.graphToken]) if (token) this.oauth.reject(a.id, token);
  }

  private async save(id: string, entry: unknown, ctx: Authority) {
    await check(ctx);
    if (this.db.prepare("SELECT id FROM personal_accounts LIMIT 1 OFFSET 31").get())
      throw new PersonalError("Account limit reached.");
    await this.vault.set(ref(id), JSON.stringify(entry));
    try {
      await check(ctx);
      this.db.prepare("INSERT INTO personal_accounts VALUES (?)").run(id);
    } catch (error) {
      await this.vault.delete(ref(id));
      throw error;
    }
  }

  /** Every saved account, without tokens. One lost credential must not hide the others. */
  async all(): Promise<{ id: string; account?: Account }[]> {
    const rows = this.db.prepare("SELECT id FROM personal_accounts").all();
    return Promise.all(
      rows.map(async (row) => {
        const id = String(row.id);
        try {
          return { id, account: await this.load(id) };
        } catch {
          return { id };
        }
      }),
    );
  }

  async list() {
    return (await this.all()).map(({ id, account }) => (account ? view(account) : unreadable(id)));
  }

  private async grant(id: string) {
    const item = JSON.parse((await this.vault.get(ref(id))) ?? "null");
    if (!item) throw missing("Account removed.");
    return item.oauth ? storedGrant.parse(item.oauth) : undefined;
  }

  /** Refuses a sign-in for an account that cannot take it, before the owner signs in. */
  private async checkTarget(id: string, provider: Provider) {
    if (!this.has(id)) throw missing();
    const saved = await this.grant(id).catch(() => {
      throw new PersonalError(
        "The saved credentials of this account cannot be read. Remove it and connect it again.",
        "unreadable",
      );
    });
    if (!saved)
      throw new PersonalError(
        "This account uses an app password or a private link, so a browser sign-in cannot be added to it. Remove it first, or connect a separate account.",
        "not_supported",
      );
    if (saved.provider !== provider)
      throw new PersonalError("This account belongs to another provider.", "invalid_arguments");
  }

  /** An account that lost a service of this grant. It never gains a service it did not have. */
  private async renewable(grant: Grant) {
    for (const row of this.db.prepare("SELECT id FROM personal_accounts").all()) {
      const id = String(row.id);
      const saved = await this.grant(id).catch(() => undefined);
      if (
        saved?.provider === grant.provider &&
        saved.subject === grant.subject &&
        saved.clientId === grant.clientId &&
        grant.services.every((service) => saved.services.includes(service)) &&
        grant.services.some((service) => saved.failures[service])
      )
        return id;
    }
    return undefined;
  }

  /** Replaces the services of this grant in a saved account and leaves its other service alone. */
  private extend(id: string, grant: Grant, ctx: Authority) {
    return this.oauth.exclusive(id, async () => {
      const previous = this.has(id) ? await this.vault.get(ref(id)) : undefined;
      const saved = previous && (await this.grant(id));
      if (!previous || !saved) throw missing("Account removed.");
      const failures = { ...saved.failures };
      const refresh = { ...saved.refresh };
      if (saved.clientId !== grant.clientId)
        // The other tokens belong to a client that is no longer configured.
        for (const service of saved.services) {
          delete refresh[service];
          failures[service] = "sign_in_expired";
        }
      for (const service of grant.services) delete failures[service];
      const next: Grant = {
        ...saved,
        clientId: grant.clientId,
        services: ordered([...saved.services, ...grant.services]),
        refresh: { ...refresh, ...grant.refresh },
        failures,
      };
      await check(ctx);
      if (!this.has(id)) throw missing("Account removed.");
      await this.vault.set(ref(id), JSON.stringify({ oauth: next }));
      try {
        await check(ctx);
      } catch (error) {
        // Cancelled during the write, so the account keeps what it had.
        if (this.has(id)) await this.vault.set(ref(id), previous);
        if (!this.has(id)) await this.vault.delete(ref(id));
        throw error;
      }
      if (this.has(id)) return;
      await this.vault.delete(ref(id));
      throw missing("Account removed.");
    });
  }

  /** Only bind this entrypoint to an authenticated owner RPC. */
  async request(input: unknown, ctx: Authority): Promise<PersonalAccountsResponse> {
    try {
      await check(ctx);
      const parsed = personalAccountsRequestSchema.safeParse(input);
      if (!parsed.success) {
        if (parsed.error.issues.some((i) => i.message.includes("Calendar CalDAV")))
          throw new PersonalError(
            "oauth_required: Google Calendar CalDAV rejects app passwords. Use a private ICS link for read-only Google or Microsoft calendars.",
            "invalid_arguments",
          );
        if (parsed.error.issues.some((i) => i.message.includes("Microsoft mail")))
          throw new PersonalError(
            "oauth_required: Microsoft IMAP requires OAuth2.",
            "invalid_arguments",
          );
        throw new PersonalError("Check account settings.", "invalid_arguments");
      }
      const op = parsed.data;
      if (op.op === "oauth.start") {
        if (op.accountId) await this.checkTarget(op.accountId, op.provider);
        const oauth = await this.oauth.start(op, ctx.signal);
        try {
          await check(ctx);
        } catch (error) {
          await this.oauth.cancel(oauth.id);
          throw error;
        }
        return { oauth };
      }
      const signIn = this.oauth.signIn;
      if (op.op === "oauth.status") {
        const oauth = await this.oauth.status(op.id, ctx, async (grant, access, signal, known) => {
          const id = known ?? randomUUID();
          const owner = { signal, authorized: () => ctx.authorized() };
          if (known) {
            const saved = this.has(known) ? await this.grant(known) : undefined;
            if (!saved) throw missing("Account removed.");
            // Checked before the new access is used, so nobody else's mail or calendar is opened.
            if (saved.provider !== grant.provider || saved.subject !== grant.subject)
              throw new GrantError("different_account");
          }
          await this.verify(signedAccount(id, grant, access), owner);
          const target = known ?? (await this.renewable(grant));
          if (target) await this.extend(target, grant, owner);
          else await this.save(id, { oauth: grant }, owner);
          return target ?? id;
        });
        const accounts = await this.list();
        await check(ctx);
        return { oauth, accounts, signIn };
      }
      const kept = op.op === "oauth.cancel" ? await this.oauth.cancel(op.id) : undefined;
      if (op.op === "add") {
        const id = randomUUID();
        await this.verify({ ...op.account, id }, ctx);
        await this.save(id, op.account, ctx);
      } else if (op.op === "remove") {
        if (this.has(op.id)) {
          this.db.prepare("DELETE FROM personal_accounts WHERE id=?").run(op.id);
        }
        this.oauth.removed(op.id);
        // Stops requests that are still running for this account, including a send in progress.
        this.active.get(op.id)?.abort(missing("Account removed."));
        this.active.delete(op.id);
        await this.vault.delete(ref(op.id));
      } else if (op.op === "test") {
        const account = await this.load(op.id, ctx.signal);
        await check(ctx);
        if (!this.has(op.id)) throw missing();
        const owner = { ...ctx, signal: this.scope(op.id, ctx.signal) };
        try {
          await this.verify(account, owner);
        } catch (error) {
          if (
            !(error instanceof ConnectionFailure) ||
            (!account.accessToken && !account.graphToken)
          )
            throw error;
          if (!["wrong_credentials", "sign_in_expired"].includes(error.failure.code)) throw error;
          this.reject(account);
          await this.verify(await this.load(op.id, owner.signal), owner);
        }
      }
      const accounts = await this.list();
      await check(ctx);
      return {
        accounts,
        signIn,
        ...(kept ? { oauth: kept } : {}),
        ...(op.op === "test" || op.op === "add" ? { tested: true } : {}),
      };
    } catch (error) {
      if (error instanceof ConnectionFailure) {
        await check(ctx);
        const accounts = await this.list();
        await check(ctx);
        return { accounts, signIn: this.oauth.signIn, tested: false, failure: error.failure };
      }
      if (error instanceof PersonalError) throw error;
      throw new PersonalError(
        "Account unavailable. Check credentials, TLS and server settings.",
        "unavailable",
      );
    }
  }
}

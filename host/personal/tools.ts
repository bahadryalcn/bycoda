import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SecretValueStore } from "../secrets/secret-store";
import { PersonalAccounts, check, deadline, type Authority, type Account } from "./accounts";
import {
  ConnectionFailure,
  PersonalError,
  Refused,
  escapeReview,
  rejectedCredentials,
} from "./errors";
import { imap, MailboxChanged } from "./mail/imap";
import { smtp, type Letter, type Network } from "./mail/smtp";
import { testAccount } from "./connection";
import { agenda } from "./calendar/agenda";
import { discover, selectCalendar } from "./calendar/discovery";
import { EventRefs } from "./calendar/refs";
import { attach, type ReadAttachment } from "./mail/attachments";
import { intervals, today } from "./calendar/time";
import { prepare, type WriteResult } from "./calendar/write";
import type { OAuthPorts } from "./oauth/provider";
import { schemas, type Args } from "./schema";
export {
  personalToolCatalog,
  personalToolDescription,
  personalReadOnlyActions,
  type PersonalAction,
} from "./schema";
export { PersonalError, type PersonalErrorCode } from "./errors";

export type PersonalContext = Authority & {
  readAttachment?: ReadAttachment;
  /** Exact always requires owner review. Only Full access may accept a non-exact write automatically. */
  approve(summary: string, options: { exact: boolean }): Promise<boolean>;
};

/** The desktop approval refuses a larger review, which would look like a declined one. */
const maxReviewBytes = 32_000;

/** Carries an error of the approval port through unchanged, with its own code and effect. */
class ApprovalError extends Error {
  constructor(readonly original: unknown) {
    super("Approval failed.");
  }
}

export class PersonalTools {
  readonly accounts: PersonalAccounts;
  private readonly refs = new EventRefs();
  constructor(
    db: DatabaseSync,
    vault: SecretValueStore,
    private readonly network: Network = {},
    oauth: OAuthPorts = {},
  ) {
    this.accounts = new PersonalAccounts(
      db,
      vault,
      (a, signal) => testAccount(a, signal, network),
      oauth,
    );
  }

  async call(action: string, input: unknown, ctx: PersonalContext) {
    try {
      await check(ctx);
      if (!Object.hasOwn(schemas, action))
        throw new PersonalError("Invalid personal action.", "invalid_arguments");
      const parsed = schemas[action as keyof typeof schemas].safeParse(input);
      if (!parsed.success)
        throw new PersonalError("Invalid personal tool arguments.", "invalid_arguments");
      const args = { ...parsed.data, action } as Args;
      const result = await this.execute(args, ctx);
      // The outcome of a write is reported even when access ended meanwhile. Hiding a delivered
      // message behind an error would invite a second one.
      if ("requestId" in args) return result;
      await check(ctx);
      if ("accountId" in args && !this.accounts.has(args.accountId))
        throw new PersonalError("Account unavailable.", "account_missing");
      return result;
    } catch (error) {
      if (error instanceof ApprovalError) throw error.original;
      if (error instanceof PersonalError) throw error;
      throw new PersonalError(
        "Personal service unavailable. Check credentials, server and protocol dependencies.",
        "unavailable",
      );
    }
  }

  /** Runs once more with a fresh token when the server refused the cached one before any effect. */
  private async signedIn<T>(
    a: Account,
    service: "mail" | "calendar",
    signal: AbortSignal,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (!(a.accessToken || a.graphToken) || !rejectedCredentials(error)) throw error;
      this.accounts.reject(a);
      await this.refresh(a, service, signal);
      return run();
    }
  }
  /** Approval can outlast an access token, so credentials are read again after it. */
  private async refresh(a: Account, service: "mail" | "calendar", signal: AbortSignal) {
    const { accessToken, graphToken, appPassword } = await this.accounts.load(
      a.id,
      signal,
      service,
    );
    Object.assign(a, { accessToken, graphToken, appPassword });
  }

  private async calendars(ctx: PersonalContext) {
    const { ready, unavailable } = await this.available("calendar");
    // Each account has its own time limit, so a slow or broken one does not hide the others.
    const found = await Promise.all(
      ready.map(async ({ id, address }) => {
        try {
          const live = this.accounts.scope(id, deadline(ctx.signal, 15_000));
          const a = await this.accounts.load(id, live, "calendar");
          const calendars = await this.signedIn(a, "calendar", live, () =>
            discover(a, live, this.network),
          );
          return calendars.map((calendar) => ({ a, calendar }));
        } catch (error) {
          unavailable.push({ id, address, reason: reasonOf(error) });
          return [];
        }
      }),
    );
    const calendars = found
      .flat()
      .filter(({ a }) => this.accounts.has(a.id))
      .map(({ a, calendar }) => ({
        accountId: a.id,
        address: a.address,
        timeZone: a.timeZone,
        calendarId: calendar.id,
        name: calendar.name,
        readOnly: calendar.readOnly,
      }));
    const missing = unavailable
      .filter(({ id }) => this.accounts.has(id))
      .map(({ id, ...rest }) => ({ accountId: id, ...rest }));
    return {
      untrusted: true,
      calendars: calendars.slice(0, 100),
      truncated: calendars.length > 100,
      ...(missing.length ? { unavailable: missing } : {}),
    };
  }

  /** The accounts of a service, and those that cannot be used now with the reason. */
  private async available(service: "mail" | "calendar") {
    const ready: { id: string; address: string }[] = [];
    const unavailable: { id: string; address?: string; reason: string }[] = [];
    for (const { id, account } of await this.accounts.all()) {
      const reason = account?.failures?.[service];
      // Without its credentials nothing is known about the account, not even its services.
      if (!account) unavailable.push({ id, reason: "sign_in_needed" });
      else if (!account[service]) continue;
      else if (reason) unavailable.push({ id, address: account.address, reason });
      else ready.push({ id, address: account.address });
    }
    return { ready, unavailable };
  }

  private async execute(args: Args, ctx: PersonalContext): Promise<unknown> {
    if (args.action === "mail.accounts") {
      const { ready, unavailable } = await this.available("mail");
      return { accounts: ready, ...(unavailable.length ? { unavailable } : {}) };
    }
    if (args.action === "calendar.list") return this.calendars(ctx);
    const db = this.accounts.db;
    const digest = createHash("sha256").update(JSON.stringify(args)).digest("hex");
    const replay = (id: string) => {
      const row = db.prepare("SELECT digest,result FROM personal_journal WHERE id=?").get(id);
      if (!row) return;
      if (row.digest !== digest)
        throw new PersonalError("Request ID reused with different input.", "request_id_conflict");
      return JSON.parse(String(row.result)) as WriteResult;
    };
    if ("requestId" in args) {
      const saved = replay(args.requestId);
      if (saved) return saved;
    }
    const mail = args.action.startsWith("mail.");
    const service = mail ? "mail" : "calendar";
    if (!this.accounts.has(args.accountId))
      throw new PersonalError("Account unavailable.", "account_missing");
    // Removing the account ends everything below, including a send in progress.
    const live = this.accounts.scope(args.accountId, ctx.signal);
    const a = await this.accounts.load(args.accountId, live, service);
    const guard = async () => {
      await check(ctx);
      if (!this.accounts.has(a.id)) throw new PersonalError("Account removed.", "account_missing");
    };
    await guard();
    if (mail ? !a.mail : !a.calendar)
      throw new PersonalError("Service unavailable for this account.", "account_missing");
    const signal = deadline(live);
    const attempt = <T>(run: () => Promise<T>) => this.signedIn(a, service, signal, run);
    let calendar: { name: string; id: string } | undefined;
    if (!mail) {
      calendar = await attempt(() =>
        selectCalendar(
          a,
          "calendarId" in args ? args.calendarId : undefined,
          signal,
          this.network,
          "requestId" in args,
        ),
      );
      await guard();
    }
    const write = async (
      id: string,
      review: object,
      exact: boolean,
      run: (
        signal: AbortSignal,
        /** Awaited right before the request that has the effect. */
        effect: () => Promise<void>,
        dispatched: () => void,
      ) => Promise<WriteResult>,
    ) => {
      await guard();
      const summary = escapeReview(
        JSON.stringify(
          {
            ...review,
            action: args.action,
            account: a.address,
            calendar: calendar?.name,
            calendarId: calendar?.id,
          },
          null,
          2,
        ),
      );
      if (Buffer.byteLength(JSON.stringify({ review: summary }, null, 2)) > maxReviewBytes)
        throw new PersonalError(
          "This is too long for one complete review. Shorten it.",
          "review_too_large",
        );
      let approved: boolean;
      try {
        approved = await ctx.approve(summary, { exact });
      } catch (error) {
        throw new ApprovalError(error);
      }
      if (approved !== true) throw new PersonalError("Operation declined.", "declined");
      await guard();
      await this.refresh(a, service, deadline(live));
      await guard();
      // Commit uncertainty before the first external effect. Never reclaim an interrupted send.
      const claim = db
        .prepare("INSERT OR IGNORE INTO personal_journal VALUES (?,?,?)")
        .run(id, digest, JSON.stringify({ status: "unknown" }));
      if (!claim.changes) return replay(id);
      let sent = false;
      const dispatched = () => {
        sent = true;
      };
      const effect = async () => {
        await guard();
        sent = true;
      };
      let result: WriteResult;
      try {
        const signal = deadline(live);
        result = await this.signedIn(a, service, signal, async () => {
          try {
            return await run(signal, effect, dispatched);
          } catch (error) {
            // A server that refuses the credentials did not apply the request.
            if (rejectedCredentials(error)) sent = false;
            throw error;
          }
        });
      } catch (error) {
        if (error instanceof MailboxChanged && !sent)
          result = { status: "conflict", effect: "none" };
        else if (!sent || error instanceof Refused)
          result = {
            status: "failed",
            effect: "none",
            reason: error instanceof ConnectionFailure ? error.failure.code : "not_applied",
          };
        else result = { status: "unknown" };
      }
      try {
        db.prepare("UPDATE personal_journal SET result=? WHERE id=?").run(
          JSON.stringify(result),
          id,
        );
      } catch {
        // The journal keeps `unknown`, which is never retried. The caller still learns the outcome.
      }
      return result;
    };
    switch (args.action) {
      case "mail.list":
      case "mail.search":
      case "mail.read":
        return {
          untrusted: true,
          ...(await attempt(() => imap(a, signal, args, this.network))),
        };
      case "mail.draft": {
        const draft = letter(a, args);
        return write(
          args.requestId,
          { ...draft, destination: "Drafts" },
          false,
          async (s, effect) => {
            const saved = await imap(a, s, { ...args, text: draft.text }, this.network, effect);
            if (!("draft" in saved)) throw new PersonalError("Draft unavailable.");
            return saved;
          },
        );
      }
      case "mail.reply":
      case "mail.send": {
        let message: Letter;
        let snapshot: string | undefined;
        let source: object | undefined;
        if (args.action === "mail.reply") {
          const reply = await attempt(() => this.reply(a, args, signal));
          message = reply.letter;
          snapshot = JSON.stringify(reply);
          source = {
            folder: args.folder,
            uid: args.uid,
            uidValidity: args.uidValidity,
            ...reply.original,
          };
        } else if ("draft" in args) {
          const saved = await attempt(() => imap(a, signal, args, this.network));
          if (!("savedDraft" in saved) || !saved.savedDraft)
            throw new PersonalError("Draft unavailable.");
          snapshot = JSON.stringify(saved.savedDraft);
          source = args.draft;
          const parsed = schemas["mail.draft"].safeParse({
            accountId: a.id,
            requestId: args.requestId,
            ...saved.savedDraft,
            cc: args.cc ?? saved.savedDraft.cc,
            bcc: args.bcc ?? saved.savedDraft.bcc,
          });
          if (!parsed.success)
            throw new PersonalError("This draft needs a recipient, a subject and plain text.");
          message = letter(a, parsed.data);
        } else message = letter(a, args);
        const attached = await attach(message, args.attachments, ctx.readAttachment, signal);
        await guard();
        return write(
          args.requestId,
          { ...attached.review, source },
          true,
          async (s, _effect, dispatched) => {
            const changed = { status: "conflict", effect: "none" };
            if (args.action === "mail.reply") {
              if (JSON.stringify(await this.reply(a, args, s)) !== snapshot) return changed;
            } else if ("draft" in args) {
              const current = await imap(a, s, args, this.network);
              if (!("savedDraft" in current) || JSON.stringify(current.savedDraft) !== snapshot)
                return changed;
            }
            await smtp(a, s, attached.message, this.network, guard, dispatched);
            return { status: "done" };
          },
        );
      }
      case "mail.archive":
      case "mail.markRead": {
        const preview = await attempt(() => imap(a, signal, args, this.network));
        if (!("change" in preview) || !preview.change)
          throw new PersonalError("Could not review this message.");
        const snapshot = JSON.stringify(preview.change);
        return write(args.requestId, preview.change, false, async (s, effect) => {
          const result = await imap(a, s, args, this.network, effect, snapshot);
          return "conflict" in result ? { status: "conflict", effect: "none" } : { status: "done" };
        });
      }
      case "calendar.free":
      case "calendar.events": {
        if (!!args.start !== !!args.end)
          throw new PersonalError("Provide both start and end.", "invalid_arguments");
        const range =
          args.start && args.end ? { start: args.start, end: args.end } : today(a.timeZone);
        const start = Date.parse(range.start),
          end = Date.parse(range.end);
        if (!(end > start) || end - start > 93 * 86400000)
          throw new PersonalError("Choose up to 93 days.", "invalid_arguments");
        const { items, unreadable } = await attempt(() =>
          agenda(a, signal, range, this.network, this.refs),
        );
        const missing = unreadable.length
          ? { incomplete: true, unreadable: unreadable.slice(0, 10) }
          : {};
        if (args.action === "calendar.free") {
          const free = intervals(items, start, end);
          const found = free.slice(0, 100);
          return {
            // An event with unknown times may lie in any gap, so no gap is reported as free.
            ...(unreadable.length
              ? { untrusted: true, free: [], possiblyFree: found }
              : { free: found }),
            ...missing,
            truncated: free.length > 100,
          };
        }
        return {
          untrusted: true,
          events: items.slice(0, 50).map(({ startMs: _start, endMs: _end, ...entry }) => entry),
          truncated: items.length > 50,
          ...missing,
        };
      }
      case "calendar.create":
      case "calendar.update":
      case "calendar.delete": {
        const plan = await attempt(() => prepare(a, args, signal, this.network, this.refs));
        await guard();
        if (!("run" in plan)) return plan;
        return write(args.requestId, plan.review, plan.exact, (s, effect) => plan.run(s, effect));
      }
    }
  }

  private async reply(
    a: Account,
    args: Extract<Args, { action: "mail.reply" }>,
    signal: AbortSignal,
  ) {
    const received = await imap(a, signal, args, this.network);
    if (!("to" in received)) throw new PersonalError("Invalid reply.");
    const parsed = schemas["mail.draft"].safeParse({
      accountId: a.id,
      requestId: args.requestId,
      to: received.to,
      subject: received.subject,
      text: args.text,
    });
    if (!parsed.success) throw new PersonalError("This message has no address to reply to.");
    return {
      letter: {
        ...letter(a, parsed.data),
        inReplyTo: received.inReplyTo,
        references: received.references,
      },
      original: received.original,
    };
  }
}
const reasonOf = (error: unknown) =>
  error instanceof ConnectionFailure
    ? error.failure.code
    : error instanceof PersonalError
      ? error.code
      : "unavailable";
function letter(
  a: Account,
  fields: Pick<Letter, "cc" | "bcc" | "to" | "subject" | "text">,
): Letter {
  return {
    from: a.address,
    to: fields.to,
    cc: fields.cc,
    bcc: fields.bcc,
    subject: fields.subject,
    text: fields.text.replace(/\r\n?|\n/g, "\r\n"),
  };
}

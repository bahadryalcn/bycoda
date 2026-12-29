import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { EmailAccount } from "../../../src/features/social/model/outreach";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { exact, finite, str, url } from "../core/social-helpers";
import { readAutonomyPolicy, policyDay } from "../autonomy/autonomy-policy";
import { withinWorkingHours } from "../../../src/features/social/model/autonomy";
import type { SecretValueStore } from "../../secrets/secret-store";
import { pageInput } from "../outreach/outreach-input";
import { emailAddressFor, isEmailAddress } from "./email-message";
import { assertSendingAllowed, recordOutboundEmail, sendEmailToPerson } from "./email-dispatch";
import { verifyEmailAccount } from "./email-sender";
import { emailCredentialBinding, emailSecretRef, readEmailSecret } from "./email-secrets";

const EMAIL_KINDS: readonly EmailAccount["kind"][] = ["smtp", "resend", "postmark"];

/** Email credentials live in the host vault. The host passes it as `emailSecrets` (see email-secrets.ts). */
function emailSecretStore(ctx: SocialActionContext): SecretValueStore {
  const secrets = ctx.emailSecrets;
  if (!secrets) throw new Error("Email credentials are not available on this host.");
  return secrets;
}

async function requireEmailAccount(ctx: SocialActionContext, id: string): Promise<EmailAccount> {
  const account = await ctx.store.getRecord("email-account", id);
  if (!account) throw new Error("Email account not found.");
  return account;
}

const accountWrites = new WeakMap<SocialActionContext["store"], Promise<unknown>>();

/** Keep the next account write behind both the transaction and any vault recovery. */
function writeEmailAccount<T>(
  ctx: SocialActionContext,
  write: (changeSecret: (id: string, value: string | undefined) => Promise<void>) => Promise<T>,
): Promise<T> {
  const pending = (accountWrites.get(ctx.store) ?? Promise.resolve()).then(async () => {
    let restoreSecret: (() => Promise<void>) | undefined;
    try {
      return await ctx.store.transaction(() =>
        write(async (id, value) => {
          const secrets = emailSecretStore(ctx);
          const ref = emailSecretRef(id);
          const previous = await secrets.get(ref);
          restoreSecret = async () => {
            if ((await secrets.get(ref)) === previous) return;
            if (previous === undefined) await secrets.delete(ref);
            else await secrets.set(ref, previous);
          };
          if (value === undefined) await secrets.delete(ref);
          else await secrets.set(ref, value);
        }),
      );
    } catch (error) {
      try {
        await restoreSecret?.();
      } catch {
        throw new Error("Email credentials could not be restored. Save them again.");
      }
      throw error;
    }
  });
  accountWrites.set(
    ctx.store,
    pending.catch(() => undefined),
  );
  return pending;
}

async function assertEmailAccountUnused(
  ctx: SocialActionContext,
  accountId: string,
): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await ctx.store.listRecords("sequence", { cursor, limit: 200 });
    if (
      page.items.some(
        (sequence) =>
          sequence.status !== "done" &&
          sequence.steps.some((step) => step.channel === "email" && step.accountId === accountId),
      )
    ) {
      throw new Error(
        "This email account is used by a message series. Edit the message series before removing the account.",
      );
    }
    cursor = page.next;
  } while (cursor);
}

export const emailActions: SocialActionModule = {
  "email.accounts.list": {
    readOnly: true,
    ownerOnly: false,
    run: async (ctx, input) => {
      exact(input, ["cursor", "limit"]);
      return await ctx.store.listRecords("email-account", pageInput(input));
    },
  },
  "email.accounts.save": {
    readOnly: false,
    ownerOnly: true,
    run: (ctx, input) =>
      writeEmailAccount(ctx, async (changeSecret) => {
        exact(input, [
          "id",
          "kind",
          "from",
          "name",
          "host",
          "port",
          "secure",
          "unsubscribeUrl",
          "secret",
        ]);
        const existing =
          input.id === undefined
            ? undefined
            : await requireEmailAccount(ctx, str(input.id, "email account", 200));
        if (!EMAIL_KINDS.includes(input.kind as EmailAccount["kind"]))
          throw new Error("Invalid email provider.");
        const kind = input.kind as EmailAccount["kind"];
        const from = str(input.from, "sender address", 254);
        if (!isEmailAddress(from)) throw new Error("Invalid sender address.");
        const name = str(input.name, "name", 120);
        // The unsubscribe link is mandatory: every outbound email carries it.
        const unsubscribeUrl = url(input.unsubscribeUrl, "unsubscribe link");
        const smtp = kind === "smtp";
        if (
          !smtp &&
          (input.host !== undefined || input.port !== undefined || input.secure !== undefined)
        )
          throw new Error("Host, port and secure apply to SMTP only.");
        if (input.secure !== undefined && typeof input.secure !== "boolean")
          throw new Error("Invalid secure flag.");
        const host = smtp ? str(input.host, "SMTP host", 253) : undefined;
        const port = smtp ? finite(input.port, "SMTP port", 1, 65535) : undefined;
        const secure = smtp && typeof input.secure === "boolean" ? input.secure : undefined;
        const id = existing?.id ?? randomUUID();
        const account: EmailAccount = {
          id,
          kind,
          from,
          name,
          ...(host !== undefined ? { host } : {}),
          ...(port !== undefined ? { port } : {}),
          ...(secure !== undefined ? { secure } : {}),
          unsubscribeUrl,
          createdAt: existing?.createdAt ?? ctx.now(),
        };
        const binding = emailCredentialBinding(account);
        const secret = input.secret === undefined ? undefined : str(input.secret, "secret", 1000);
        if (!secret && (!existing || emailCredentialBinding(existing) !== binding))
          throw new Error(
            "Enter the provider secret again when changing the provider or SMTP connection.",
          );
        const saved = await ctx.store.putRecord("email-account", id, account);
        if (secret) {
          const credential = smtp ? { user: from, pass: secret } : { apiKey: secret };
          await changeSecret(id, JSON.stringify({ ...credential, binding }));
        }
        return saved;
      }),
  },
  "email.accounts.remove": {
    readOnly: false,
    ownerOnly: true,
    run: (ctx, input) =>
      writeEmailAccount(ctx, async (changeSecret) => {
        exact(input, ["accountId"]);
        const id = str(input.accountId, "email account", 200);
        if (!(await ctx.store.getRecord("email-account", id))) return { removed: false };
        await assertEmailAccountUnused(ctx, id);
        const removed = await ctx.store.deleteRecord("email-account", id);
        if (removed) await changeSecret(id, undefined);
        return { removed };
      }),
  },
  "email.accounts.test": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["accountId"]);
      const account = await requireEmailAccount(ctx, str(input.accountId, "email account", 200));
      await verifyEmailAccount(account, await readEmailSecret(ctx.emailSecrets, account));
      return { ok: true };
    },
  },
  "email.send": {
    readOnly: false,
    ownerOnly: false,
    tool: true,
    autonomy: "email",
    run: async (ctx, input) => {
      exact(input, ["emailAccountId", "personId", "subject", "body"]);
      const account = await requireEmailAccount(
        ctx,
        str(input.emailAccountId, "email account", 200),
      );
      const personId = str(input.personId, "person", 200);
      const subject = str(input.subject, "subject", 200);
      const body = str(input.body, "body", 20000);
      const at = ctx.now();
      const aiCaller = ctx.principal.kind !== "owner";
      const check = async () => {
        await assertSendingAllowed((key) => ctx.service.setting(key));
        if (aiCaller) {
          if ((await ctx.service.setting("ai.stopped")) === "true")
            throw new Error("AI actions are stopped by the owner.");
          const decision = await ctx.service.authorizeAutonomous({
            accountId: account.id,
            action: "email",
            principal: ctx.principal,
          });
          if (decision.mode !== "autonomous")
            throw new Error("Autonomous email is not enabled for this account.");
          const policy = await readAutonomyPolicy(ctx.store, account.id);
          if (!withinWorkingHours(policy, ctx.now()))
            throw new Error("Outside the working hours of this account.");
        }
      };
      await check();
      const person = await ctx.store.getPerson(personId);
      if (!person) throw new Error("Person not found.");
      const result = await sendEmailToPerson({
        account,
        person,
        secrets: ctx.emailSecrets,
        subject,
        body,
        beforeDelivery: () =>
          ctx.store.transaction(async () => {
            const current = await ctx.store.getPerson(personId);
            if (
              !current ||
              current.stage === "opted_out" ||
              current.commercialConsent?.iys === "rejected" ||
              emailAddressFor(current) !== emailAddressFor(person)
            )
              throw new Error("Recipient no longer available.");
            if (!isDeepStrictEqual(await requireEmailAccount(ctx, account.id), account))
              throw new Error("Email account changed.");
            await ctx.service.assertSendable({ personId, email: emailAddressFor(person) }, "email");
            await check();
          }),
        assertSendable: (target, channel) => ctx.service.assertSendable(target, channel),
      });
      if (aiCaller)
        await ctx.store.incrementCounter(
          account.id,
          "email",
          policyDay(await readAutonomyPolicy(ctx.store, account.id), at),
        );
      await recordOutboundEmail(ctx.store, person, account.id, subject, at, randomUUID());
      return { sent: true, messageId: result.messageId };
    },
  },
};

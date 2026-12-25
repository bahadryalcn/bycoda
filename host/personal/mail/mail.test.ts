import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  personalMailPresets,
  personalMailSchema,
} from "../../../src/shared/model/host-contracts/personal-accounts";
import { account, body, fakeImap, fakeSmtp, fixture, send } from "../test-support";
import { replySubject } from "./imap";

const html = (content: string) =>
  body(Buffer.from("Content-Type: text/html; charset=utf-8\r\n\r\n" + content));

it("reads hostile and tabular HTML quickly and keeps cells apart", async () => {
  const deep = await html("<p>Merhaba</p>" + "<div>".repeat(300_000) + "end");
  expect(deep).toMatchObject({ text: "Merhaba", truncated: true });
  const table = await html(
    "<h1>Fatura</h1><table><tr><td>Tutar</td><td>100 TL</td></tr><tr><td>Tarih</td><td>1 Ocak</td></tr></table>",
  );
  expect(table.text.split(/\n+/)).toEqual(["Fatura", "Tutar 100 TL", "Tarih 1 Ocak"]);
}, 10_000);
it("reads the text of a message larger than the limit", async () => {
  const marks = "a" + "\u0301".repeat(300_000);
  const long = await body(Buffer.from("Content-Type: text/plain; charset=utf-8\r\n\r\n" + marks));
  expect(long.text.length).toBeLessThanOrEqual(48_000);
  expect(long.truncated).toBe(true);
  const raw =
    "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nSee attachment\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\n" +
    "A".repeat(2_200_000) +
    "\r\n--b--\r\n";
  const server = await fakeImap({ raw, subject: marks });
  const { tools, ctx, id } = await fixture(account(server.port));
  const listed = JSON.stringify(await tools.call("mail.list", { accountId: id }, ctx));
  expect(listed.length).toBeLessThan(3_000);
  expect(
    await tools.call("mail.read", { accountId: id, uid: 7, uidValidity: "42" }, ctx),
  ).toMatchObject({ text: expect.stringContaining("See attachment"), truncated: true });
});
it("shows where a reply really goes and shortens a long subject", async () => {
  const incoming = await fakeImap({ replyTo: "elsewhere", subject: "Re: " + "x".repeat(300) });
  const outgoing = await fakeSmtp("ok");
  const input = account(incoming.port);
  input.mail!.smtpPort = outgoing.port;
  const { tools, ctx, id } = await fixture(input);
  const reply = { accountId: id, uid: 7, uidValidity: "42", text: "Hi", requestId: "r" };
  expect(await tools.call("mail.reply", reply, ctx)).toEqual({ status: "done" });
  const review = JSON.parse(vi.mocked(ctx.approve).mock.calls[0][0]);
  expect(review).toMatchObject({
    to: ["elsewhere@example.com"],
    source: { sender: "Alice", from: "user@example.com", replyGoesElsewhere: true },
  });
  expect(review.subject).toMatch(/^Re: x+…$/);
  expect(review.subject.length).toBeLessThanOrEqual(200);
  const family = "👨‍👩‍👧‍👦";
  expect(replySubject(family.repeat(100)).length).toBeLessThanOrEqual(200);
  expect(replySubject("a\r\nBcc: b@example.com")).toBe("Re: a Bcc: b@example.com");
});
it("refuses to archive where the server would delete other messages", async () => {
  const server = await fakeImap({ capabilities: "" });
  const { tools, ctx, id } = await fixture(account(server.port));
  await expect(
    tools.call("mail.archive", { accountId: id, uid: 7, uidValidity: "42", requestId: "a" }, ctx),
  ).rejects.toMatchObject({ code: "not_supported", preEffect: true });
  expect(ctx.approve).not.toHaveBeenCalled();
});

it("stops a send when its account is removed before the message goes out", async () => {
  let remove = async () => {};
  const server = await fakeSmtp("ok", {
    auth: async () => {
      await remove();
      return true;
    },
  });
  const { tools, ctx, id } = await fixture(account(server.port));
  remove = async () => {
    await tools.accounts.request({ op: "remove", id }, ctx);
  };
  expect(await tools.call("mail.send", { accountId: id, ...send }, ctx)).toMatchObject({
    status: "failed",
    effect: "none",
  });
  expect(server.messages).toHaveLength(0);
});
it("reports a delivered or uncertain message instead of an access error", async () => {
  let active = true;
  const abort = new AbortController();
  let end = () => {
    active = false;
  };
  const server = await fakeSmtp("ok", { message: () => end() });
  const { tools, ctx, id } = await fixture(account(server.port));
  const context = { ...ctx, signal: abort.signal, authorized: () => active };
  expect(await tools.call("mail.send", { accountId: id, ...send }, context)).toEqual({
    status: "done",
  });
  active = true;
  end = () => abort.abort();
  expect(
    await tools.call("mail.send", { accountId: id, ...send, requestId: "cut" }, context),
  ).toEqual({ status: "unknown" });
});
it("reports a refused sign-in as not sent", async () => {
  const server = await fakeSmtp("wrong");
  const { tools, ctx, id } = await fixture(account(server.port));
  const input = { accountId: id, ...send };
  const failed = { status: "failed", effect: "none", reason: "not_applied" };
  expect(await tools.call("mail.send", input, ctx)).toEqual(failed);
  expect(await tools.call("mail.send", input, ctx)).toEqual(failed);
  expect(server.messages).toHaveLength(0);
});
it("shows invisible and direction characters in the review and sends the original", async () => {
  const server = await fakeSmtp("ok");
  const { tools, ctx, id } = await fixture(account(server.port));
  const filename = "fatura\u202Efdp.exe";
  const text = "pay \u202E001 TL\u200B \u{E0041}";
  ctx.readAttachment = async () => ({ filename, bytes: Buffer.from("x") });
  await tools.call("mail.send", { accountId: id, ...send, text, attachments: ["a"] }, ctx);
  const summary = vi.mocked(ctx.approve).mock.calls[0][0];
  expect(summary).toContain("fatura\\u202efdp.exe");
  expect(summary).toContain("pay \\u202e001 TL\\u200b \\udb40\\udc41");
  expect(JSON.parse(summary)).toMatchObject({ text, attachments: [{ filename }] });
  expect(server.messages[0]).toContain(Buffer.from(text).toString("base64"));
});
it("gives each refusal a stable code and keeps the error of the approval port", async () => {
  const { tools, ctx, id } = await fixture(account(993));
  const input = { accountId: id, ...send };
  const error = (value: object, context = ctx) =>
    tools.call("mail.send", value, context).catch((e) => e);
  expect(await error({ ...input, approve: async () => false }, ctx)).toMatchObject({
    code: "invalid_arguments",
    preEffect: true,
  });
  expect(await error(input, { ...ctx, approve: async () => false })).toMatchObject({
    code: "declined",
    preEffect: true,
  });
  expect(await error({ ...input, accountId: randomUUID() })).toMatchObject({
    code: "account_missing",
    preEffect: true,
  });
  expect(await error(input, { ...ctx, authorized: () => false })).toMatchObject({
    code: "access_expired",
  });
  const own = Object.assign(new Error("relay"), { code: "RELAY_TIMEOUT", preEffect: false });
  const approve = async () => {
    throw own;
  };
  expect(await error(input, { ...ctx, approve })).toBe(own);
  expect(tools.accounts.db.prepare("SELECT id FROM personal_journal").all()).toEqual([]);
});
it("lists the other accounts when one credential is lost, and lets the owner remove it", async () => {
  const { tools, ctx, id } = await fixture(account(993));
  const lost = randomUUID();
  tools.accounts.db.prepare("INSERT INTO personal_accounts VALUES (?)").run(lost);
  const { accounts } = await tools.accounts.request({ op: "list" }, ctx);
  expect(accounts).toHaveLength(2);
  expect(accounts!.find((a) => a.id === id)).toMatchObject({ credentialSaved: true });
  expect(accounts!.find((a) => a.id === lost)).toMatchObject({
    needsSignIn: true,
    credentialSaved: false,
  });
  expect(await tools.call("mail.accounts", {}, ctx)).toMatchObject({ accounts: [{ id }] });
  expect((await tools.accounts.request({ op: "remove", id: lost }, ctx)).accounts).toHaveLength(1);
});
it("checks a long server name in linear time", () => {
  const settings = (imapHost: string) =>
    personalMailSchema.safeParse({ ...personalMailPresets.gmail, imapHost }).success;
  const started = performance.now();
  expect(settings("a" + "-".repeat(200) + "!")).toBe(false);
  expect(performance.now() - started).toBeLessThan(500);
  expect(settings("xn--mail-0ra.example.com")).toBe(true);
});

async function microsoft(refuse = false) {
  let issued = 0;
  let valid = "";
  let now = Date.now();
  const used: (string | undefined)[] = [];
  const server = await fakeSmtp("ok", {
    auth: (token) => {
      used.push(token);
      return token === valid;
    },
  });
  const preset = { ...personalMailPresets.microsoft365 };
  Object.assign(personalMailPresets.microsoft365, account(server.port).mail);
  const options = { refuse };
  const f = await fixture(account(server.port), undefined, {
    saved: {
      oauth: {
        provider: "microsoft",
        clientId: "client",
        subject: "owner",
        address: "owner@example.com",
        services: ["mail"],
        timeZone: "UTC",
        refresh: { mail: "refresh" },
      },
    },
    oauth: {
      env: { BYCODA_MICROSOFT_CLIENT_ID: "client" },
      now: () => now,
      fetcher: async () => {
        if (options.refuse) return Response.json({ error: "invalid_grant" }, { status: 400 });
        valid = "token-" + ++issued;
        return Response.json({ access_token: valid, expires_in: 3600 });
      },
    },
  });
  return {
    ...f,
    server,
    used,
    options,
    revoke: () => (valid = "none"),
    advance: (ms: number) => (now += ms),
    restore: () => Object.assign(personalMailPresets.microsoft365, preset),
  };
}
it("uses a fresh access token when the approval took longer than the old one lasts", async () => {
  const f = await microsoft();
  try {
    const approve = async () => {
      f.advance(3_700_000);
      f.revoke();
      return true;
    };
    const input = { accountId: f.id, ...send };
    expect(await f.tools.call("mail.send", input, { ...f.ctx, approve })).toEqual({
      status: "done",
    });
    expect(f.used).toEqual(["token-2"]);
    expect(f.server.messages).toHaveLength(1);
  } finally {
    f.restore();
  }
});
it("renews a refused token once, and asks for sign-in when the grant was revoked", async () => {
  const f = await microsoft();
  try {
    const input = { accountId: f.id, ...send };
    await f.tools.call("mail.send", input, f.ctx);
    f.revoke();
    expect(await f.tools.call("mail.send", { ...input, requestId: "2" }, f.ctx)).toEqual({
      status: "done",
    });
    expect(f.used).toEqual(["token-1", "token-1", "token-2"]);
    expect(f.server.messages).toHaveLength(2);
    f.revoke();
    f.options.refuse = true;
    expect(await f.tools.call("mail.send", { ...input, requestId: "3" }, f.ctx)).toEqual({
      status: "failed",
      effect: "none",
      reason: "sign_in_expired",
    });
    expect((await f.tools.accounts.request({ op: "list" }, f.ctx)).accounts).toMatchObject([
      { needsSignIn: true },
    ]);
    await expect(
      f.tools.call("mail.send", { ...input, requestId: "4" }, f.ctx),
    ).rejects.toMatchObject({ code: "sign_in_needed", preEffect: true });
    expect(f.server.messages).toHaveLength(2);
  } finally {
    f.restore();
  }
});

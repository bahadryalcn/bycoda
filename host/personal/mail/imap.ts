import type { FetchMessageObject } from "imapflow";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { publicAddress } from "../../security/public-https";
import type { Account } from "../accounts";
import { PersonalError } from "../errors";
import { address, type Args } from "../schema";
import { shorten } from "../text";
import { untrusted } from "../untrusted/run";
import type { Network } from "./smtp";

import { byUid, fields, drafts, messages, saveDraft, summary } from "./folders";
const maxBytes = 2 * 1024 * 1024;

export class MailboxChanged extends PersonalError {
  constructor(message: string) {
    super(message, "conflict");
  }
}

/** Fits a received subject into the header rules. The owner reviews the result before sending. */
export function replySubject(subject: string) {
  const clean = subject
    // oxlint-disable-next-line no-control-regex -- rejects control characters in mail data
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/^(?:\s*re\s*:)+/i, "")
    .trim();
  let size = 196;
  let short = truncateGraphemes(clean, size);
  // Graphemes can be longer than one unit, and the header limit counts units.
  while (short.length > 196) short = truncateGraphemes(clean, (size -= 8));
  return ("Re: " + short).trim();
}

function reply(item: FetchMessageObject) {
  const e = item.envelope!;
  const previous =
    item.headers
      ?.toString("utf8")
      .replace(/\r?\n[ \t]+/g, " ")
      .match(/^references:([^\r\n]*)/im)?.[1] ?? "";
  // oxlint-disable-next-line no-control-regex -- rejects control characters in mail data
  const refs = previous.match(/<[^<>\s\x00-\x1f]{1,250}>/g)?.slice(-20) ?? [];
  const to = (e.replyTo?.length ? e.replyTo : e.from)?.map((x) => address.parse(x.address)) ?? [];
  const sender = e.from?.[0];
  const from = sender?.address?.toLowerCase();
  const inReplyTo = e.messageId;
  // oxlint-disable-next-line no-control-regex -- rejects control characters in mail data
  if (inReplyTo && !/^<[^<>\s\x00-\x1f]{1,250}>$/.test(inReplyTo))
    throw new PersonalError("Invalid message ID.");
  return {
    to,
    subject: replySubject(e.subject ?? ""),
    inReplyTo,
    references: inReplyTo ? [...refs, inReplyTo] : refs,
    // Reply-To can point somewhere else than the visible sender.
    original: {
      sender: shorten(sender?.name ?? "", 200),
      from: shorten(sender?.address ?? "", 254),
      replyGoesElsewhere: to.some((v) => v.toLowerCase() !== from),
    },
  };
}

export async function imap(
  a: Account,
  signal: AbortSignal,
  args?: Args,
  network: Network = {},
  beforeWrite?: () => Promise<void>,
  reviewed?: string,
) {
  const m = a.mail!;
  const ip = await (network.resolve ?? publicAddress)(
    m.imapHost,
    signal,
    "IMAP address unavailable.",
  );
  const { ImapFlow } = await import("imapflow");
  signal.throwIfAborted();
  const client = new ImapFlow({
    host: ip.address,
    servername: m.imapHost,
    port: m.imapPort,
    secure: true,
    logger: false,
    logRaw: false,
    emitLogs: false,
    tls: { servername: m.imapHost, rejectUnauthorized: true, ca: network.ca },
    auth: a.accessToken
      ? { user: a.address, accessToken: a.accessToken }
      : { user: a.address, pass: a.appPassword },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    maxLiteralSize: maxBytes,
    maxResponseSize: 4 * maxBytes,
    disableAutoIdle: true,
    disableCompression: true,
  });
  client.on("error", () => client.close());
  const close = () => client.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    await client.connect();
    if (!args) {
      await client.mailboxOpen("INBOX", { readOnly: true });
      return { connected: true };
    }
    if (args.action === "mail.list" || args.action === "mail.search")
      return await messages(client, a, args, signal);
    if (args.action === "mail.draft" && beforeWrite)
      return await saveDraft(client, a, args, beforeWrite);
    const handle = "draft" in args ? args.draft : args;
    if (!("uid" in handle)) throw new PersonalError("Message handle required.");
    if (args.action === "mail.send" && handle.folder !== (await drafts(client)))
      throw new PersonalError("Invalid draft folder.");
    const box = await client.mailboxOpen(handle.folder);
    const uidValidity = String(box.uidValidity);
    if (uidValidity !== handle.uidValidity)
      throw new MailboxChanged("Mailbox changed. Refresh messages.");
    const item = await client.fetchOne(
      handle.uid,
      { ...fields, ...(args.action === "mail.reply" ? { headers: ["References"] } : {}) },
      byUid,
    );
    if (!item || item.uid !== handle.uid) throw new MailboxChanged("Message unavailable.");
    if (args.action === "mail.archive" || args.action === "mail.markRead") {
      const preview = summary(item, handle.folder, uidValidity, a.timeZone);
      const sender = item.envelope?.from?.[0];
      const original = {
        ...preview,
        subject: item.envelope?.subject ?? "",
        sender: sender?.name || sender?.address,
        from: sender?.address,
      };
      if (
        !original.from ||
        !original.date ||
        original.subject.length > 2048 ||
        (original.sender?.length ?? 0) > 512
      )
        throw new PersonalError("Cannot review this message safely.");
      const change = {
        message: original,
        read: args.action === "mail.markRead" ? true : undefined,
        destination: undefined as string | undefined,
      };
      if (args.action === "mail.archive") {
        // Without either, a move ends in a plain EXPUNGE that also deletes other messages.
        if (!client.capabilities.has("MOVE") && !client.capabilities.has("UIDPLUS"))
          throw new PersonalError(
            "This mail server cannot move one message safely.",
            "not_supported",
          );
        change.destination =
          m.archive ??
          (await client.list()).find(
            (x) => x.specialUse === "\\Archive" || x.specialUse === "\\All",
          )?.path;
        if (!change.destination || change.destination.length > 512)
          throw new PersonalError("Configure an archive mailbox.");
      }
      if (!beforeWrite) return { change };
      if (JSON.stringify(change) !== reviewed) return { conflict: true };
      if (args.action === "mail.archive") {
        const folder = change.destination!;
        await beforeWrite();
        if (!(await client.messageMove(item.uid, folder, byUid))) throw new Error("Move failed.");
      } else {
        await beforeWrite();
        if (!(await client.messageFlagsAdd(item.uid, ["\\Seen"], byUid)))
          throw new Error("Flag failed.");
      }
      return { uidValidity };
    }
    if (args.action === "mail.reply") return reply(item);
    // A large message is read up to the limit: its text comes before the attachments.
    const partial = !!item.size && item.size > maxBytes;
    if (!item.size || (partial && args.action === "mail.send"))
      throw new PersonalError("Message too large.");
    const full = await client.fetchOne(
      item.uid,
      { source: { start: 0, maxLength: partial ? maxBytes : maxBytes + 1 } },
      byUid,
    );
    if (!full || !full.source || full.source.length !== (partial ? maxBytes : item.size))
      throw new PersonalError("Incomplete message.");
    const input = { source: new Uint8Array(full.source), partial };
    if (args.action === "mail.send") {
      const draft = await untrusted("draft", input, signal);
      const parse = (list?: string[]) => list?.map((x) => address.parse(x));
      return {
        savedDraft: {
          ...draft,
          to: parse(draft.to),
          cc: parse(draft.cc),
          bcc: parse(draft.bcc),
        },
      };
    }
    return {
      ...summary(item, handle.folder, uidValidity, a.timeZone),
      ...(await untrusted("body", input, signal)),
    };
  } finally {
    signal.removeEventListener("abort", close);
    client.close();
  }
}

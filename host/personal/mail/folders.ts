import * as nodemailer from "nodemailer";
import type { ImapFlow, FetchMessageObject } from "imapflow";
import { isoTimestamp } from "../../../src/shared/lib/time/timestamps";
import type { Account } from "../accounts";
import { localTime } from "../calendar/time";
import { PersonalError } from "../errors";
import type { Args } from "../schema";
import { shorten } from "../text";

export const fields = { envelope: true, flags: true, size: true, uid: true, internalDate: true };
export const byUid = { uid: true } as const;
export function summary(
  item: FetchMessageObject,
  folder: string,
  uidValidity: string,
  zone: string,
) {
  const e = item.envelope;
  const date = new Date(item.internalDate ?? e?.date ?? 0);
  const valid = Number.isFinite(date.valueOf()) && date.valueOf() !== 0;
  const sender = e?.from?.[0];
  return {
    folder,
    uidValidity,
    uid: item.uid,
    subject: shorten(e?.subject ?? "", 160),
    from: shorten(sender?.address ?? "", 254),
    sender: shorten(sender?.name || sender?.address || "", 100),
    date: valid ? isoTimestamp(date) : undefined,
    localTime: valid ? localTime(date.valueOf(), zone) : undefined,
    unread: !item.flags?.has("\\Seen"),
  };
}
export async function messages(
  client: ImapFlow,
  a: Account,
  args: Extract<Args, { action: "mail.list" | "mail.search" }>,
  signal: AbortSignal,
) {
  const limit = args.limit ?? 10;
  const rows: ReturnType<typeof summary>[] = [];
  let folders = ["INBOX"];
  let count = 0;
  if (args.action === "mail.search") {
    const list = (await client.list()).filter(
      (x) => !x.flags.has("\\Noselect") && x.path.length <= 512,
    );
    const all = list.find(
      (x) =>
        x.specialUse === "\\All" ||
        (a.provider === "gmail" && /^\[G(oogle )?Mail\]\/All Mail$/i.test(x.path)),
    );
    folders = all
      ? [
          all.path,
          ...list
            .filter((x) => ["\\Trash", "\\Junk"].includes(x.specialUse ?? ""))
            .map((x) => x.path),
        ]
      : list.map((x) => x.path);
  }
  const seen = new Set<string>();
  for (const folder of folders.slice(0, 100)) {
    signal.throwIfAborted();
    const box = await client.mailboxOpen(folder, { readOnly: true });
    if (!box.exists) continue;
    const ids = await client.search(
      args.action === "mail.search" ? { text: args.query } : { seen: false },
      byUid,
    );
    if (!ids) throw new PersonalError("Search unavailable.");
    count += args.action === "mail.list" ? box.exists : ids.length;
    const items = ids.length ? await client.fetchAll(ids.slice(-limit), fields, byUid) : [];
    if (args.action === "mail.list" && items.length < limit) {
      items.push(
        ...(await client.fetchAll(
          String(Math.max(1, box.exists - limit + 1)) + ":" + box.exists,
          fields,
        )),
      );
    }
    for (const item of items) {
      const key = item.emailId ?? JSON.stringify([folder, item.uid]);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(summary(item, folder, String(box.uidValidity), a.timeZone));
    }
  }
  rows.sort(
    (a, b) =>
      (args.action === "mail.list" ? Number(b.unread) - Number(a.unread) : 0) ||
      (b.date ?? "").localeCompare(a.date ?? "") ||
      b.uid - a.uid,
  );
  return { messages: rows.slice(0, limit), truncated: count > limit || folders.length > 100 };
}
export async function drafts(client: ImapFlow) {
  const list = await client.list();
  const folder =
    list.find((x) => x.specialUse === "\\Drafts") ?? list.find((x) => /^Drafts$/i.test(x.path));
  if (!folder || folder.path.length > 512) throw new PersonalError("Drafts folder unavailable.");
  return folder.path;
}
export async function saveDraft(
  client: ImapFlow,
  a: Account,
  args: Extract<Args, { action: "mail.draft" }>,
  guard: () => Promise<void>,
) {
  const folder = await drafts(client);
  const box = await client.mailboxOpen(folder);
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  });
  const { message, messageId } = await composer.sendMail({
    from: a.address,
    to: args.to,
    cc: args.cc,
    bcc: args.bcc,
    subject: args.subject,
    text: { content: Buffer.from(args.text), contentTransferEncoding: "base64" },
  });
  if (!Buffer.isBuffer(message)) throw new PersonalError("Draft unavailable.");
  await guard();
  const saved = await client.append(folder, message, ["\\Draft", "\\Seen"]);
  if (!saved) throw new Error("Draft outcome unknown.");
  const uid =
    saved.uid ||
    ((await client.search({ header: { "Message-ID": messageId } }, byUid)) || []).at(-1);
  if (!uid) throw new Error("Draft handle unavailable.");
  return {
    status: "done",
    draft: { folder, uid, uidValidity: String(saved.uidValidity ?? box.uidValidity) },
  };
}

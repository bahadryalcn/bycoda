import { bytesToBase64 } from "../../../shared/lib/base64";
import type { MailAttachmentInput } from "./messagingTypes";

export const MAX_MAIL_FILES = 10;
export const MAX_MAIL_FILE_MIB = 10;
export const MAX_MAIL_BYTES = MAX_MAIL_FILE_MIB * 1024 * 1024;
export const MAX_MAIL_RECIPIENTS = 50;
export const MAX_MAIL_BODY_CHARS = 20_000;
export const MAX_MAIL_HTML_BYTES = 200_000;
export const MAX_MAIL_SUBJECT_BYTES = 500;
export const MAX_MAIL_FILENAME_BYTES = 180;
export const INLINE_MAIL_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export type MailDraftFile = { id: string; file: File; inline: boolean };
export type MailEditorValue = { body: string; html: string; inlineIds: string[] };
export type MailDraft = {
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  content: MailEditorValue;
  files: MailDraftFile[];
};

type Entry = { draft: MailDraft; attempt?: { signature: string; requestId: string } };
const drafts = new Map<string, Entry>();
const MAX_DRAFTS = 40;
export const NEW_MAIL_DRAFT = "new-mail";

export function emptyMailDraft(accountId: string, body = ""): MailDraft {
  return {
    accountId,
    to: "",
    cc: "",
    bcc: "",
    subject: "",
    content: { body, html: "", inlineIds: [] },
    files: [],
  };
}

export function readMailDraft(key: string): MailDraft | undefined {
  return drafts.get(key)?.draft;
}

export function writeMailDraft(key: string, draft: MailDraft): void {
  const attempt = drafts.get(key)?.attempt;
  drafts.delete(key);
  drafts.set(key, { draft, attempt });
  // shortcut: limit in-memory drafts across threads; durable mail drafts need encrypted storage.
  while (drafts.size > MAX_DRAFTS) {
    const oldest = drafts.keys().next().value;
    if (oldest === undefined) break;
    drafts.delete(oldest);
  }
}

export function dropMailDraftsForAccount(accountId: string): void {
  for (const [key, { draft }] of drafts) {
    if (draft.accountId === accountId) drafts.delete(key);
  }
}

export function beginMailSend(
  key: string,
  draft: MailDraft,
  createId = () => crypto.randomUUID(),
): string {
  const signature = JSON.stringify([
    draft.accountId,
    draft.to,
    draft.cc,
    draft.bcc,
    draft.subject,
    draft.content,
    draft.files.map((attachment) => attachment.id),
  ]);
  const previous = drafts.get(key)?.attempt;
  const attempt =
    previous?.signature === signature ? previous : { signature, requestId: createId() };
  drafts.set(key, { draft, attempt });
  return attempt.requestId;
}

export function completeMailSend(key: string, sent: MailDraft): boolean {
  if (readMailDraft(key) !== sent) return false;
  drafts.delete(key);
  return true;
}

export function parseMailRecipients(input: string): string[] | null {
  const addresses = input
    .split(/[,;\n]/)
    .map((address) => address.trim())
    .filter(Boolean);
  const invalid = addresses.some(
    (address) =>
      address.length > 254 ||
      !/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+$/i.test(address),
  );
  return invalid ? null : addresses;
}

export function mailFilesFit(
  current: readonly MailDraftFile[],
  added: readonly File[],
): "count" | "bytes" | "filename" | null {
  if (current.length + added.length > MAX_MAIL_FILES) return "count";
  const encoder = new TextEncoder();
  if (
    added.some((file) => {
      const filename = file.name.trim();
      return (
        !filename ||
        encoder.encode(filename).length > MAX_MAIL_FILENAME_BYTES ||
        /[\p{Cc}/\\]/u.test(filename)
      );
    })
  )
    return "filename";
  const total =
    current.reduce((size, attachment) => size + attachment.file.size, 0) +
    added.reduce((size, file) => size + file.size, 0);
  return total > MAX_MAIL_BYTES ? "bytes" : null;
}

export async function encodeMailFiles(draft: MailDraft): Promise<MailAttachmentInput[]> {
  const inlineIds = new Set(draft.content.inlineIds);
  return Promise.all(
    draft.files.map(async ({ id, file }) => ({
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      base64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
      ...(inlineIds.has(id) ? { contentId: id } : {}),
    })),
  );
}

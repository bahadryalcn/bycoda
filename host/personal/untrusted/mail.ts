import { Parser } from "htmlparser2";
import PostalMime from "postal-mime";
import { shorten } from "../text.ts";
import { Refusal } from "./refusal.ts";

const htmlLimit = 1_000_000;
/** htmlparser2 searches its open-element stack, so unlimited nesting costs quadratic time. */
const depthLimit = 1_000;
const skipped = new Set([
  "style",
  "script",
  "head",
  "noscript",
  "template",
  "svg",
  "iframe",
  "object",
]);
const lines = new Set(
  "address article blockquote dd div dl dt footer h1 h2 h3 h4 h5 h6 header hr li ol p pre section table tr ul".split(
    " ",
  ),
);

export function plain(source: string) {
  const parts: string[] = [];
  const tooDeep = new Error("HTML nesting limit.");
  let truncated = source.length > htmlLimit;
  let hidden = 0;
  let depth = 0;
  const parser = new Parser(
    {
      onopentag(tag) {
        if (++depth > depthLimit) throw tooDeep;
        if (skipped.has(tag)) hidden++;
        if (tag === "br" || lines.has(tag)) parts.push("\n");
      },
      onclosetag(tag) {
        depth--;
        if (skipped.has(tag)) hidden--;
        if (lines.has(tag)) parts.push("\n");
        if (tag === "td" || tag === "th") parts.push(" ");
      },
      ontext(value) {
        if (!hidden) parts.push(value);
      },
    },
    { decodeEntities: true },
  );
  try {
    parser.end(source.slice(0, htmlLimit));
  } catch (error) {
    if (error !== tooDeep) throw error;
    truncated = true;
  }
  const text = parts
    .join("")
    .split("\n")
    .map((line) => line.replace(/[ \t\r\f]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, truncated };
}

export type MailInput = { source: Uint8Array; partial: boolean };
export async function body({ source, partial }: MailInput) {
  const mail = await PostalMime.parse(source);
  const value = mail.text ? { text: mail.text, truncated: false } : plain(mail.html ?? "");
  const text = shorten(value.text, 12000);
  return {
    text,
    truncated: partial || value.truncated || text !== value.text || mail.attachments.length > 25,
    attachments: mail.attachments.slice(0, 25).map((a) => shorten(a.filename ?? "", 128)),
  };
}

export async function draft({ source }: MailInput) {
  const mail = await PostalMime.parse(source);
  if (mail.attachments.length || mail.html || !mail.text)
    throw new Refusal("Only plain text drafts without embedded attachments are supported.");
  const addresses = (list: typeof mail.to) =>
    list?.map((x) => ("address" in x ? (x.address ?? "") : ""));
  return {
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    bcc: addresses(mail.bcc),
    subject: mail.subject,
    text: mail.text,
  };
}

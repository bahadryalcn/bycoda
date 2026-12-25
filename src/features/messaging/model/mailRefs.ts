import { ignoredMentionMarkdown } from "../../../shared/lib/text/ignoredMentionMarkdown";

// The native account UUID and thread hash contain no address, subject or message text.
const reference =
  "([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})_([0-9]{1,16})_([a-f0-9]{32})";
const complete = new RegExp("^(?:@(?:mail|email):)?" + reference + "$", "i");

export function parseMailRef(value: string) {
  const match = complete.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[2]))) return null;
  return {
    accountId: match[1].toLowerCase(),
    accountRevision: Number(match[2]),
    threadId: "e:" + match[3].toLowerCase(),
  };
}

export function findMailMentions(
  text: string,
  skipPosition?: (text: string, index: number) => boolean,
) {
  const found: { raw: string; ref: string; start: number; end: number }[] = [];
  if (!/@(?:mail|email):/i.test(text)) return found;
  const ignored = skipPosition ? undefined : ignoredMentionMarkdown(text);
  const pattern = new RegExp(
    "(^|[\\s(])(@(?:mail|email):(" + reference + "))(?=$|[\\s),.!?;:])",
    "gi",
  );
  for (const match of text.matchAll(pattern)) {
    const start = match.index + match[1].length;
    if (!ignored?.[start] && !skipPosition?.(text, start) && parseMailRef(match[3])) {
      found.push({ raw: match[2], ref: match[3], start, end: start + match[2].length });
    }
  }
  return found;
}

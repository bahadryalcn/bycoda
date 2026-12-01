export type MessageTextPart =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; url: string };

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/gi;
// Sentence punctuation that usually follows a link rather than belonging to it.
const TRAILING = ".,;:!?)]}";

/** One pass from the end: a link from an untrusted message can be very long. */
function trimTrailing(url: string): string {
  let unopened = 0;
  for (const char of url) {
    if (char === "(") unopened -= 1;
    else if (char === ")") unopened += 1;
  }
  let end = url.length;
  while (end > 0 && TRAILING.includes(url[end - 1])) {
    if (url[end - 1] === ")") {
      // Keep a closing parenthesis that balances one inside the link (Wikipedia-style URLs).
      if (unopened <= 0) break;
      unopened -= 1;
    }
    end -= 1;
  }
  return url.slice(0, end);
}

/**
 * Splits plain message text into text and http(s) link parts. Nothing else is interpreted.
 * Links after the first `maxLinks` stay in one text part.
 */
export function splitMessageText(text: string, maxLinks = Infinity): MessageTextPart[] {
  const parts: MessageTextPart[] = [];
  let index = 0;
  let links = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    const url = trimTrailing(match[0]);
    if (!url.includes("://") || url.endsWith("://")) continue;
    if (links >= maxLinks) break;
    links += 1;
    if (start > index) parts.push({ kind: "text", text: text.slice(index, start) });
    parts.push({ kind: "link", text: url, url });
    index = start + url.length;
  }
  if (index < text.length) parts.push({ kind: "text", text: text.slice(index) });
  return parts;
}

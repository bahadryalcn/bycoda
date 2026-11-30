import { ignoredMentionMarkdown } from "../../../shared/lib/text/ignoredMentionMarkdown";

export const SERVER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** The saved servers a text names, up to five. No inventory access, so the Host reads them too. */
export function findServerMentionIds(text: string): string[] {
  if (!/@(?:srv|server):/i.test(text)) return [];
  const ignored = ignoredMentionMarkdown(text);
  const ids = new Set<string>();
  for (const match of text.matchAll(/(^|[\s(])@(?:srv|server):([^\s]+)/gi)) {
    if (ignored[match.index + match[1]!.length]) continue;
    const id = match[2]!.replace(/[.,;:!?)\]}"']+$/g, "");
    if (SERVER_ID_PATTERN.test(id)) ids.add(id);
    if (ids.size === 5) break;
  }
  return [...ids];
}

import { createHash } from "node:crypto";
import { truncateCodeUnits } from "@bycoda/core/text";

const limit = 1_000;
const mark = (text: string) => ({
  length: text.length,
  sha256: createHash("sha256").update(text).digest("hex"),
});

/** An unchanged description may be longer than one review can be. Its length and hash identify it. */
export function shortText(content: string) {
  if (content.length <= limit) return { content };
  return { content: truncateCodeUnits(content, limit / 2) + "…", shortened: mark(content) };
}

/** The same for the description lines of two versions of an iCalendar resource. */
export function shortCalendar(
  previous: string | undefined,
  proposed: string | undefined,
  describes: boolean,
) {
  const unfold = (data = "") => data.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const [before, after] = [unfold(previous), unfold(proposed)];
  const [old, next] = [new Set(before), new Set(after)];
  const shortened = new Map<string, object>();
  const cut = (line: string) => {
    const name = /^(?:DESCRIPTION|X-ALT-DESC)(?=[;:])/i.exec(line)?.[0];
    // A new description, and the one it replaces, are always shown in full.
    if (!name || line.length <= limit || (describes && !(old.has(line) && next.has(line))))
      return line;
    shortened.set(line, { property: name, ...mark(line) });
    return truncateCodeUnits(line, limit / 2) + "…";
  };
  const texts = [before, after].map((lines) => lines.map(cut).join("\r\n"));
  if (!shortened.size) return { previous: previous ?? null, proposed: proposed ?? null };
  return {
    previous: previous === undefined ? null : texts[0],
    proposed: proposed === undefined ? null : texts[1],
    shortened: [...shortened.values()],
  };
}

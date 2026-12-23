import { isDeepStrictEqual } from "node:util";
import { envelopePath, hasNextPage } from "../hub/plan-autopage";
import { shortenLists } from "../hub/plan-sample";

type Data = Record<string, unknown>;
const isRecord = (value: unknown): value is Data =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Below this size a second copy of the reply costs less than deciding whether it is one. */
const MIN_RENDERING_CHARS = 500;
/** Replies up to this size are shown whole. */
const MAX_WHOLE_CHARS = 8_000;

/** The JSON a text reply holds. A whole number too long for a double stays text, digit by digit. */
function jsonOf(text: string): unknown {
  if (!/^\s*[[{]/.test(text) || /[:[,]\s*-?\d{16,}/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether the text only renders the structured reply, for example as a Markdown table. */
function rendersReply(text: string, structured: Data) {
  if (text.length < MIN_RENDERING_CHARS) return false;
  const words = (value: string) => new Set(value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const known = words(JSON.stringify(structured));
  const shown = [...words(text)];
  return shown.filter((word) => known.has(word)).length >= shown.length * 0.9;
}

/**
 * The reply of one plain `byfuse({call})`: the data once, as JSON instead of JSON inside a string,
 * without the fields that only say that nothing went wrong. Errors keep every field.
 */
export function compactByfuseCall(value: unknown): unknown {
  if (!isRecord(value) || typeof value.text !== "string") return value;
  const { server: _server, tool: _tool, text, structuredContent, ...status } = value;
  const flags = Object.fromEntries(
    Object.entries(status).filter(([, entry]) => entry !== false && entry !== 0),
  );
  if (value.isError || value.outcomeUnknown)
    return { ...flags, text, ...(structuredContent ? { structuredContent } : {}) };

  const parsed = jsonOf(text);
  let reply: unknown = parsed;
  let keptText = parsed === undefined && text ? text : undefined;
  if (isRecord(structuredContent)) {
    const fields = Object.values(structuredContent);
    // Some servers wrap a text reply as {result: text}, which adds nothing to the text.
    if (fields.length === 1 && fields[0] === text) return { ...flags, text };
    reply = structuredContent;
    keptText =
      !text || isDeepStrictEqual(parsed, structuredContent) || rendersReply(text, structuredContent)
        ? undefined
        : text;
  }
  if (reply === undefined) return { ...flags, text };

  const { shown, cut } =
    JSON.stringify(reply).length > MAX_WHOLE_CHARS
      ? shortenLists(reply, "series")
      : { shown: reply, cut: false };
  const rows = envelopePath(reply, () => false);
  const notes = [
    ...(rows ? [`Code gets reply.${rows} as rows.`] : []),
    ...(hasNextPage(reply) ? ["First page only. A query with code reads every page."] : []),
    ...(cut ? ["Long number lists are cut. Read them with code or select."] : []),
  ];
  // A reply cut at the size limit still carries the flag of its text, not of the data shown here.
  if (keptText === undefined) delete flags.truncated;
  return {
    ...flags,
    ...(notes.length ? { note: notes.join(" ") } : {}),
    reply: shown,
    ...(keptText === undefined ? {} : { text: keptText }),
  };
}

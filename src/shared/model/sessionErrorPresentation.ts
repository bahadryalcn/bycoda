import { asRecord, stringField } from "../lib/records";

const HTTP_FAILURE = /\bHTTP(?:\/\d(?:\.\d)?)?\s+[45]\d{2}\b/i;
const PROTOCOL_FAILURE = /^(?:(?:API )?Error:\s*)?(?:HTTP(?:\/\d(?:\.\d)?)?\s+)?[45]\d{2}\b/i;
const HTTP_SUFFIX = /\s*\(HTTP(?:\/\d(?:\.\d)?)?\s+[45]\d{2}\)\s*$/i;
const USAGE_LIMIT =
  /^(?:you['’]ve hit your (?:(?:weekly|usage) )?limit|(?:you(?:['’]ve| have) )?reached (?:your )?(?:usage|request|spend) limit|(?:weekly )?(?:usage|request|spend) limit (?:reached|exceeded))\b[\s.·:,-]*/i;
const WEEKLY_LIMIT = /^(?:you['’]ve hit your )?weekly\b/i;
const FABLE_ADVISOR_CREDITS =
  /^(?:Claude Code exited unexpectedly(?: \(exit code \d+\))?:\s*)?(Fable(?: \d+(?:\.\d+)*)?) as the advisor bills to usage credits\b/i;
const MODEL_USAGE_CREDITS = /^[\w][\w .+()/–-]{0,100} requires (?:extra )?usage credits(?:[.!]|$)/i;

function readableMessage(summary: string, raw: string) {
  const clean = summary.replace(HTTP_SUFFIX, "").trim();
  const advisor = FABLE_ADVISOR_CREDITS.exec(clean);
  // Account setup, not an exhausted quota. Never schedule a reset or switch accounts.
  if (advisor) return { advisorCredits: advisor[1], detail: raw };
  if (MODEL_USAGE_CREDITS.test(clean)) {
    return { usageLimit: true, modelCredits: true, summary: clean, detail: raw };
  }
  if (USAGE_LIMIT.test(clean)) {
    return {
      usageLimit: true,
      ...(WEEKLY_LIMIT.test(clean) ? { weekly: true } : {}),
      summary: clean.replace(USAGE_LIMIT, ""),
      detail: raw,
    };
  }
  return { summary: clean, ...(clean !== raw ? { detail: raw } : {}) };
}

/** Presentation only. The original error remains unchanged in conversation history. */
export function sessionErrorPresentation(text: string): {
  summary?: string;
  detail?: string;
  usageLimit?: boolean;
  modelCredits?: boolean;
  advisorCredits?: string;
  /** The provider named its weekly limit. */
  weekly?: boolean;
} {
  const protocol = PROTOCOL_FAILURE.test(text.trimStart());
  if (!protocol && !text.trimStart().startsWith("{")) return readableMessage(text, text);
  const start = text.indexOf("{");
  let payload: Record<string, unknown> | null = null;
  if (start >= 0) {
    try {
      payload = asRecord(JSON.parse(text.slice(start)));
    } catch {
      // A malformed payload still remains available in full, including any HTTP status.
    }
  }
  if (!payload && !protocol) return readableMessage(text, text);
  const error = asRecord(payload?.error);
  const summary =
    (error && stringField(error, "message")) || (payload && stringField(payload, "message"));
  return {
    ...(summary && !HTTP_FAILURE.test(summary.replace(HTTP_SUFFIX, "")) && !/^\s*[{[]/.test(summary)
      ? readableMessage(summary, text)
      : {}),
    detail: text,
  };
}

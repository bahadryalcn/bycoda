import { truncateGraphemes } from "../../../shared/lib/text/truncate";

export const DECISION_ASSIST_METHOD = "decision.assist";

export const DECISION_ASSIST_KINDS = [
  "model",
  "session",
  "error",
  "loop",
  "completion",
  "context",
  "mcp",
  "notification",
  "git",
  "visual",
] as const;

export type DecisionAssistKind = (typeof DECISION_ASSIST_KINDS)[number];

export type DecisionAssistRequest = {
  kind: DecisionAssistKind;
  state: string;
  choices: Record<string, string>;
};

export type DecisionAssistStatus = "ok" | "unavailable" | "below_threshold";

export type DecisionAssistResponse = {
  choice: string | null;
  confidence: number;
  status: DecisionAssistStatus;
};

export type DecisionAssistDraft<T = unknown> = {
  kind: DecisionAssistKind;
  state: string;
  choices: Record<string, string>;
  choiceMeta?: Record<string, { label: string; detail?: string }>;
  /** Snapshot payload captured when building the draft so Apply never re-indexes live state. */
  snapshot?: T;
  /** Count of sensitive tokens already redacted while building the draft. */
  redactedCount?: number;
  /** True when the initial state exceeded the 16 KiB wire cap and was truncated. */
  truncated?: boolean;
};

export const DECISION_ASSIST_MAX_STATE_BYTES = 16 * 1024;
export const DECISION_ASSIST_MIN_CHOICES = 2;
export const DECISION_ASSIST_MAX_CHOICES = 32;
export const DECISION_ASSIST_MAX_CHOICE_TEXT = 500;

const CHOICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?![\s\S])/;
const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/**
 * Truncates text so its UTF-8 encoding fits within `maxBytes` without splitting grapheme clusters.
 */
export function truncateUtf8ToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = truncateGraphemes(text, mid);
    if (utf8ByteLength(candidate) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return truncateGraphemes(text, low);
}

export function isValidDecisionChoiceId(id: string): boolean {
  return CHOICE_ID_PATTERN.test(id);
}

/**
 * Filters and bounds a choice map to 2..32 valid ASCII IDs with non-empty descriptions,
 * returning both the sanitized choices and redaction/truncation metadata for preview parity.
 */
export function sanitizeDecisionAssistChoicesWithMeta(choices: Record<string, string>): {
  choices: Record<string, string>;
  redactedCount: number;
  truncated: boolean;
} {
  const out: Record<string, string> = {};
  let count = 0;
  let redactedCount = 0;
  let truncated = false;
  for (const [id, rawLabel] of Object.entries(choices)) {
    if (!isValidDecisionChoiceId(id)) continue;
    const redacted = redactSensitiveState(rawLabel.trim());
    redactedCount += redacted.redactedCount;
    // Leave space for a 64-byte ID in each of 16 options in the API's 8 KiB group.
    if (utf8ByteLength(redacted.text) > 440) truncated = true;
    const label = truncateUtf8ToBytes(redacted.text, 440);
    if (!label) continue;
    out[id] = label;
    count += 1;
    if (count >= DECISION_ASSIST_MAX_CHOICES) break;
  }
  if (count < DECISION_ASSIST_MIN_CHOICES) {
    throw new Error("Decision assist requires at least two valid ASCII choice IDs.");
  }
  return { choices: out, redactedCount, truncated };
}

/**
 * Filters and bounds a choice map to 2..32 valid ASCII IDs with non-empty descriptions.
 */
export function sanitizeDecisionAssistChoices(
  choices: Record<string, string>,
): Record<string, string> {
  return sanitizeDecisionAssistChoicesWithMeta(choices).choices;
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_KEY]",
  ],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED_TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]"],
  [
    /\b(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|xox[baprs]-|AIza|npm_)[A-Za-z0-9._-]{8,}\b/g,
    "[REDACTED_TOKEN]",
  ],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED_TOKEN]"],
  [/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]+)@/gi, "$1[REDACTED_CREDENTIALS]@"],
  [
    /((?:authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|client[_-]?secret|signing[_-]?secret|private[_-]?key|password|passwd|secret|token|cookie|set-cookie)\s*[:=]\s*)(?!\[REDACTED|\b(?:Bearer|Basic)\s+\[REDACTED)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&#\]]+)/gi,
    "$1[REDACTED]",
  ],
];

/**
 * Strips auth tokens, bearer headers, URL credentials, and common secret fields before preview or send.
 */
export function redactSensitiveState(text: string): { text: string; redactedCount: number } {
  let result = text;
  let redactedCount = 0;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, (...args) => {
      redactedCount += 1;
      if (replacement.includes("$1")) {
        const group1 = args[1] as string;
        return replacement.replace("$1", group1);
      }
      return replacement;
    });
  }
  return { text: result, redactedCount };
}

/**
 * Optional one-click redaction for local home paths and email addresses before transmission.
 */
export function maskPathsAndEmails(text: string): string {
  return text
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]")
    .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"'`]+/gi, "[USER_HOME]")
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, "[USER_HOME]");
}

/**
 * Redacts secrets and bounds state to the 16 KiB UTF-8 limit enforced by `decision.assist`.
 */
export function prepareDecisionAssistState(rawState: string): {
  state: string;
  redactedCount: number;
  bytes: number;
  rawBytes: number;
  truncated: boolean;
} {
  const { text, redactedCount } = redactSensitiveState(rawState.trim());
  const rawBytes = utf8ByteLength(text);
  const truncated = rawBytes > DECISION_ASSIST_MAX_STATE_BYTES;
  const state = truncated ? truncateUtf8ToBytes(text, DECISION_ASSIST_MAX_STATE_BYTES) : text;
  return {
    state,
    redactedCount,
    bytes: utf8ByteLength(state),
    rawBytes,
    truncated,
  };
}

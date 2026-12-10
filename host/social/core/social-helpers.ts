import { createHash } from "node:crypto";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";

export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const UNASSIGNED_REVIEW =
  "Multiple/no project matches. Assign this conversation before replying.";

const SAFE_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const PROTECTED_IDENTITY_FIELDS = new Set([
  "projectId",
  "sessionId",
  "session",
  "environmentId",
  "hostId",
  "machineId",
  "principal",
  "caller",
  "actorId",
  "provider",
  "socialAccountId",
  "token",
  "authorization",
  "endpoint",
  "cwd",
]);

export function str(value: unknown, field: string, maximum = 20000): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || value.includes("\0"))
    throw new Error(
      `Invalid ${field}. Expected a non-blank string of 1 to ${maximum} characters without NUL bytes.`,
    );
  return value.trim();
}
export function array(value: unknown, field: string, maximum = 100): string[] {
  if (!Array.isArray(value) || value.length > maximum)
    throw new Error(`Invalid ${field}. Expected a list of at most ${maximum} non-blank strings.`);
  return [...new Set(value.map((item) => str(item, field, 300)))];
}
export function url(value: unknown, field: string): string {
  const parsed = new URL(str(value, field, 2048));
  if (parsed.protocol !== "https:" || parsed.username || parsed.password)
    throw new Error(`Use an HTTPS ${field} without credentials.`);
  return parsed.toString();
}
export function finite(
  value: unknown,
  field: string,
  minimum = 0,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    const bounds =
      maximum === Number.MAX_SAFE_INTEGER ? `>= ${minimum}` : `from ${minimum} to ${maximum}`;
    throw new Error(`Invalid ${field}. Expected a finite number ${bounds}.`);
  }
  return value;
}
export function exact(input: Record<string, unknown>, allowed: string[]) {
  const unexpected = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unexpected.length) {
    const safeNames = unexpected.filter((key) => SAFE_FIELD_NAME.test(key));
    const named = safeNames.length
      ? ` Unexpected: ${safeNames.slice(0, 5).join(", ")}${safeNames.length > 5 ? ", ..." : ""}.`
      : "";
    const identityNote = unexpected.some((key) => PROTECTED_IDENTITY_FIELDS.has(key))
      ? " Identity is assigned by the host."
      : "";
    const allowedHint = allowed.length
      ? ` Allowed fields: ${allowed.join(", ")}.`
      : " This action takes no fields.";
    throw new Error(`Unknown or protected social field.${named}${identityNote}${allowedHint}`);
  }
}

/** Keeps logs and startup errors free of credential-looking text. */
export function sanitizeSocialError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return truncateGraphemes(
    message
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(
        /\b(access[_-]?token|refresh[_-]?token|token|secret|password|cookie|authorization)\b\s*[=:]\s*\S+/gi,
        "$1=[redacted]",
      )
      .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]"),
    300,
  );
}

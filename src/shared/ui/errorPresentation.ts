import type { ReactNode } from "react";
import { truncateGraphemes } from "../lib/text/truncate";

/**
 * One decision for every error surface: what is the visible title, what is the readable body,
 * what (if anything) goes behind Details, and what a quiet Copy control copies. Readable prose
 * that fits its surface is shown as written; only long text or technical diagnostics hide behind
 * a disclosure, and nothing is ever repeated there.
 */

/** Longest raw error shown whole as a headline; a longer first line is shortened. */
export const ERROR_HEADLINE_CHARS = 120;
/** Longest plain error shown whole on a single-line inline or row surface. */
export const ERROR_INLINE_MAX_CHARS = 160;
/** Longest plain error shown whole on a banner, card, state or toast (two to four wrapped lines). */
export const ERROR_PROSE_MAX_CHARS = 360;
/** Most non-empty lines of plain error text shown whole on a banner, card, state or toast. */
export const ERROR_PROSE_MAX_LINES = 4;
/** Plain text at least this long, or with a link, offers a quiet Copy control on a card. */
const COPY_MIN_CHARS = 80;

export type ErrorSurface = "inline" | "banner" | "card" | "state" | "toast";

export type ErrorPresentationInput = {
  /** The caller's heading. A non-text node counts as present but is never compared. */
  title?: ReactNode;
  /** The caller's sentence under the heading. A non-text node counts as present. */
  message?: ReactNode;
  /** Raw backend, command or transport text. */
  detail?: string;
  surface: ErrorSurface;
};

export type ErrorPresentation = {
  /** Heading to show: the caller's text title, or one derived from `detail`. */
  title?: string;
  /** Readable body to show: the caller's text message, or `detail` when it reads as prose. */
  body?: string;
  /** Text that belongs behind a Details disclosure; never a repeat of `title` or `body`. */
  disclosure?: string;
  /** Plain text worth a quiet Copy control (long or carrying a link) when nothing is disclosed. */
  copyText?: string;
};

const comparable = (text: string) =>
  text
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[\s.…:;!?]+$/u, "")
    .toLocaleLowerCase();

/** Same error text ignoring case, whitespace runs and trailing punctuation. */
export function sameErrorText(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  return comparable(a) === comparable(b);
}

const nonEmptyLines = (text: string) =>
  text
    .split(/\r\n|[\r\n]/u)
    .map((line) => line.trim())
    .filter(Boolean);

const TECHNICAL_MARKERS =
  /^\s*at\s+\S|Traceback \(most recent call last\):|^\s*Caused by:|^\s*(?:stderr|stdout):|^\s*HTTP\/\d(?:\.\d)?\s+\d{3}|^\s*HTTP\s+[45]\d{2}\s+[[{]|^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\/\d|^\s*(?:content-type|content-length|x-[\w-]+|www-authenticate|set-cookie|user-agent):\s/imu;

const FIELD_LINE = /^[A-Za-z][\w .-]{0,40}:\s+\S/u;

/** Whether text reads as diagnostics (stack, dump, protocol, stderr) rather than a sentence. */
export function isTechnicalErrorText(text: string): boolean {
  if (TECHNICAL_MARKERS.test(text)) return true;
  const lines = nonEmptyLines(text);
  if (lines.length > ERROR_PROSE_MAX_LINES) return true;
  // Structured fields ("machine: Office Mac" / "reason: …") on every line are a record, not a sentence.
  if (lines.length > 1 && lines.every((line) => FIELD_LINE.test(line))) return true;
  const trimmed = text.trim();
  const dump = /^[[{][\s\S]*[\]}]$/u.test(trimmed);
  return dump && (trimmed.length > 80 || lines.length > 1);
}

/** Whether raw error text fits one short line, so it can be shown as written. */
export function fitsOneLine(error: string): boolean {
  return error.length <= ERROR_HEADLINE_CHARS && !/[\r\n]/u.test(error);
}

const URL_PATTERN = /https?:\/\/\S+/giu;
/** A headline cut before a link keeps at least this much of its sentence. */
const HEADLINE_MIN_KEEP = 40;

/** First line of raw error text, shortened to one row without cutting a link in half. */
export function errorHeadline(error: string): string {
  const line = error.trimStart().split(/[\r\n]/u, 1)[0] ?? "";
  if (line.length <= ERROR_HEADLINE_CHARS) return line;
  for (const match of line.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    // Only a link that the plain cut would split matters; keep the sentence before it.
    if (start < ERROR_HEADLINE_CHARS - 1 && end > ERROR_HEADLINE_CHARS - 1) {
      const before = line.slice(0, start).trimEnd();
      if (before.length >= HEADLINE_MIN_KEEP) return `${before.replace(/[\s:;,(]+$/u, "")}…`;
      break;
    }
  }
  return truncateGraphemes(line, ERROR_HEADLINE_CHARS);
}

const present = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== "";
const textOf = (node: ReactNode) => (typeof node === "string" ? node : undefined);

function fitsSurface(text: string, surface: ErrorSurface): boolean {
  if (isTechnicalErrorText(text)) return false;
  if (surface === "inline") return text.length <= ERROR_INLINE_MAX_CHARS && !/[\r\n]/u.test(text);
  return (
    text.length <= ERROR_PROSE_MAX_CHARS && nonEmptyLines(text).length <= ERROR_PROSE_MAX_LINES
  );
}

function copyable(text: string, surface: ErrorSurface): string | undefined {
  if (surface === "inline") return undefined;
  return text.length >= COPY_MIN_CHARS || /https?:\/\//iu.test(text) ? text : undefined;
}

/** Decides title, readable body, Details disclosure and copy text for one error on one surface. */
export function resolveErrorPresentation({
  title,
  message,
  detail,
  surface,
}: ErrorPresentationInput): ErrorPresentation {
  const titleText = textOf(title);
  const messageText = textOf(message);
  const hasTitle = present(title);
  const hasMessage = present(message);
  const raw = detail?.trim() ?? "";
  const shown =
    raw && !sameErrorText(raw, titleText) && !sameErrorText(raw, messageText) ? raw : "";
  const base: ErrorPresentation = {
    title: hasTitle ? titleText : undefined,
    body: hasMessage ? messageText : undefined,
  };
  if (!shown) return base;
  // Details shows and copies the raw text exactly as written; the trimmed form only decides.
  const written = detail ?? shown;

  if (hasTitle || hasMessage) {
    // A short plain reason under a bare title is the body itself, not a Details drawer.
    if (!hasMessage && surface !== "inline" && fitsSurface(shown, surface))
      return { ...base, body: shown, copyText: copyable(shown, surface) };
    return { ...base, disclosure: written };
  }

  if (fitsSurface(shown, surface)) {
    const lines = nonEmptyLines(shown);
    const copyText = copyable(shown, surface);
    if (lines.length > 1 && lines[0].length <= ERROR_HEADLINE_CHARS)
      return {
        title: lines[0].replace(/:\s*$/u, ""),
        body: lines.slice(1).join(" "),
        copyText,
      };
    return { body: lines.length > 1 ? lines.join(" ") : shown, copyText };
  }
  const headline = errorHeadline(shown);
  // A short technical line is its own headline; Details would only repeat it.
  if (sameErrorText(headline, shown)) return { body: shown };
  return { title: headline, disclosure: written };
}

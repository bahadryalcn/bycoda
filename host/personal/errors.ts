import type { PersonalAccountFailure } from "../../src/shared/model/host-contracts/personal-accounts";

export type PersonalErrorCode =
  | "access_expired"
  | "account_missing"
  | "sign_in_needed"
  | "invalid_arguments"
  | "declined"
  | "request_id_conflict"
  | "review_too_large"
  | "conflict"
  | "not_supported"
  | "read_only"
  | "busy"
  | "unreadable"
  | "refused"
  | "unavailable";

/**
 * `preEffect` is true only when nothing was sent or changed. A write that reached its server never
 * throws: it returns a status, and an uncertain one is `unknown`.
 */
export class PersonalError extends Error {
  readonly code: PersonalErrorCode;
  readonly preEffect: boolean;
  constructor(
    message: string,
    code: PersonalErrorCode = "refused",
    options?: { preEffect?: boolean },
  ) {
    super(message);
    this.name = "PersonalError";
    this.code = code;
    this.preEffect = options?.preEffect ?? true;
  }
}

export class ConnectionFailure extends PersonalError {
  constructor(readonly failure: PersonalAccountFailure) {
    const unavailable = ["unavailable", "discovery_failed", "imap_disabled"];
    super(
      failure.stage + ": " + failure.code,
      failure.code === "not_supported"
        ? "not_supported"
        : unavailable.includes(failure.code)
          ? "unavailable"
          : "sign_in_needed",
    );
  }
}

/** The server answered that it did not apply a dispatched change. */
export class Refused extends Error {}

/** The server rejected the credentials, so the request had no effect. */
export function rejectedCredentials(error: unknown) {
  if (error instanceof ConnectionFailure) return error.failure.code === "sign_in_expired";
  const e = error as {
    authenticationFailed?: boolean;
    responseCode?: number;
    code?: string;
  } | null;
  return !!e && (!!e.authenticationFailed || e.responseCode === 535 || e.code === "EAUTH");
}

/** Characters that reorder text or render as nothing, as the desktop approval escapes them. */
const invisible =
  // oxlint-disable-next-line no-misleading-character-class -- lists single invisible characters on purpose
  /[\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/g;
/** Keeps the review valid JSON while showing every character that could disguise its content. */
export const escapeReview = (json: string) =>
  json.replace(invisible, (match) =>
    Array.from(
      { length: match.length },
      (_, i) => "\\u" + match.charCodeAt(i).toString(16).padStart(4, "0"),
    ).join(""),
  );

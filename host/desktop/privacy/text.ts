type Finding = { start: number; end: number; marker: string };

const product =
  "1password(?:\\s*(?:7|8|mini|helper))?|onepassword|bitwarden|keepass(?:xc|x|2)?|lastpass|dashlane|proton[\\s-]*pass|nordpass|enpass|(?:apple\\s+)?passwords|keychain\\s*access";
const managerApp = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(?:${product}|keeper(?:\\s*(?:desktop|password\\s*manager))?)(?:$|[^\\p{L}\\p{N}])`,
  "iu",
);
/** A web vault names itself in one part of the title. A page about passwords does not. */
const managerTitle = new RegExp(
  `^(?:(?:${product})(?:\\s+(?:(?:web\\s+)?vault|password\\s+manager))?|keeper\\S*\\s+(?:(?:web\\s+)?vault|password\\s+manager)|(?:google\\s+)?password\\s+manager)$`,
  "iu",
);

export function protectedWindow(app: string, title = "") {
  return (
    managerApp.test(app) ||
    title.split(/\s+[-–—|·•]\s+/u).some((part) => managerTitle.test(part.trim()))
  );
}

/** Masked text stands for something else: never write it back into an app. */
export const isRedacted = (text: string) => text.includes("[redacted:");

export function requireObservable(app: string, title?: string) {
  if (protectedWindow(app, title))
    throw Object.assign(
      new Error("[PASSWORD_MANAGER_BLOCKED] Password manager windows are private."),
      {
        code: "PASSWORD_MANAGER_BLOCKED",
        preEffect: true,
      },
    );
}

// Issuer prefixes with their lengths. The check digit alone accepts one in ten IDs or timestamps.
const issuer =
  /^(?:4\d{12}(?:\d{3}){0,2}|(?:5[1-5]|2[2-7]|35)\d{14}|3[47]\d{13}|3[0689]\d{12}|6\d{15,18}|9792\d{12})$/;

function cardNumber(digits: string) {
  if (!issuer.test(digits)) return false;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    const digit = Number(digits[i]) * ((digits.length - i) % 2 ? 1 : 2);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

const privateKey =
  /-----BEGIN[A-Z0-9]*PRIVATEKEY-----[\s\S]*?(?:-----END[A-Z0-9]*PRIVATEKEY-----|$)/gi;
// Match distinctive formats only, in their exact case: "Asia", "msg." and "Basic settings" are
// words. Random hex strings and generic IDs are not credentials.
const prefix =
  /(?<![A-Za-z0-9])(?:eyJ|github_pat_|gh[pousr]_|glpat-|gsk_|hf_|(?:sk|rk)_(?:live|test)_|xox[baprs]-|xapp-|AIza|npm_|pypi-|sb_secret_|SG\.|ya29\.|lin_api_|dop_v1_|vercel_|ATATT3x|AKIA|ASIA|SK|s\s*k\s*-)/g;
// A wrapped or OCR-split secret goes on with parts that look generated. A button on the next
// line does not, so it stays readable.
const remainder =
  /[\w.\u200b\u00ad-]*(?:\s+(?:(?=[\w.-]*\d)(?=[\w.-]*[a-z])[\w.-]{6,}|\d{10,}|[\w-]{24,})(?=$|[\s"',;)]))*/iy;
const authorization =
  /(?<!\p{L})(?:authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+[\w+/.~-]{8,}|(?:bearer|basic)\s+(?=\S*\d)[\w+/.~-]{16,})={0,2}/giu;

function tokenKind(start: string, rest: string) {
  if (start === "eyJ")
    return /^[\w-]{5,}\.[\w-]{4,}\.[\w-]{4,}/.test(rest) ? "[redacted:jwt]" : undefined;
  const matches =
    start === "AKIA" || start === "ASIA"
      ? /^[A-Z0-9]{16}(?![A-Z0-9])/.test(rest)
      : start === "SK"
        ? /^[a-f\d]{32}(?![a-z\d])/i.test(rest)
        : /^[\w-]{12,}/.test(rest) && /\d/.test(rest);
  return matches ? "[redacted:token]" : undefined;
}

/** Offsets refer to the original UTF-16 string, including OCR word and line breaks. */
export function findings(text: string): Finding[] {
  const hits: Finding[] = [];
  const offsets: number[] = [];
  const compact = text.replace(/[\s\u200b\u00ad]/g, "");
  if (compact.length !== text.length) {
    for (let i = 0; i < text.length; i++) {
      if (!/[\s\u200b\u00ad]/.test(text[i])) offsets.push(i);
    }
  }
  for (const match of compact.matchAll(privateKey)) {
    const last = match.index + match[0].length - 1;
    hits.push({
      start: offsets[match.index] ?? match.index,
      end: (offsets[last] ?? last) + 1,
      marker: "[redacted:private-key]",
    });
  }
  for (const match of text.matchAll(prefix)) {
    remainder.lastIndex = match.index + match[0].length;
    const rest = remainder.exec(text)?.[0] ?? "";
    const marker = tokenKind(match[0], rest.replace(/[\s\u200b\u00ad]/g, ""));
    if (marker)
      hits.push({ start: match.index, end: match.index + match[0].length + rest.length, marker });
  }
  for (const match of text.matchAll(authorization))
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      marker: "[redacted:token]",
    });
  // A nearby price or order number can share a line. Try every group start and
  // end so an adjacent digit group cannot invalidate the card's check digit.
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])(?=\d)/gu)) {
    let digits = "";
    for (let i = match.index; i < text.length && digits.length < 19; i++) {
      const char = text[i];
      if (/[\s-]/.test(char)) continue;
      if (!/\d/.test(char)) break;
      digits += char;
      if (digits.length >= 13 && !/[\p{L}\p{N}]/u.test(text[i + 1] ?? "") && cardNumber(digits))
        hits.push({ start: match.index, end: i + 1, marker: "[redacted:card]" });
    }
  }
  // Without a separator, or on the next line, only a value that looks generated counts:
  // "Password settings" is a menu, and "Sign in" below an empty field is a button.
  for (const match of text.matchAll(
    /(?<!\p{L})(?:pass(?:word|phrase|wd)|pwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret|secret[_ -]?key|şifre|parola)["']?(?:[ \t]*[:=][ \t]*[^\s][^\r\n]*|[ \t]*[:=]\s+(?=\S*\d)(?=\S*\p{L})\S{6,}|\s+(?=\S*\d)(?=\S*\p{L})\S{8,})/giu,
  )) {
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      marker: /key|token|secret/i.test(match[0].split(/[:=\n]/)[0])
        ? "[redacted:token]"
        : "[redacted:password]",
    });
  }
  return hits.sort((a, b) => a.start - b.start || b.end - a.end);
}

export function maskText(text: string) {
  let cursor = 0;
  let result = "";
  for (const { start, end, marker } of findings(text)) {
    if (start >= cursor) result += text.slice(cursor, start) + marker;
    cursor = Math.max(cursor, end);
  }
  return result + text.slice(cursor);
}

const kindKey = /^(?:role|subrole|type|input[_-]?type|states?|attributes|control[_-]?type)$/i;
const flat = (value: unknown) =>
  typeof value === "object" ? JSON.stringify(value) : String(value);

/** Inspect the original helper metadata before validation can discard a password flag.
 * A secure control hides everything it holds. A field that is only labelled as a password hides
 * its value, so "Forgot password?" stays readable and clickable. */
export function maskFields<T>(node: T, secure = false, depth = 0): T {
  if (depth > 110) throw new Error("Desktop tree exceeded its depth limit.");
  if (typeof node === "string") return (secure ? "[redacted:password]" : maskText(node)) as T;
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((item) => maskFields(item, secure, depth + 1)) as T;
  const entries = Object.entries(node);
  const password =
    secure ||
    entries.some(
      ([key, value]) =>
        (/^(?:is[_-]?)?(?:password|secure|protected)(?:[_-]?field)?$/i.test(key) &&
          (value === true || value === "true" || value === 1)) ||
        (kindKey.test(key) &&
          /password|passphrase|secure[ _-]?(?:text|field|edit|input)|\b(?:protected|secure)\b/i.test(
            flat(value),
          )),
    );
  const labelled =
    entries.some(
      ([key, value]) =>
        /^(?:role|subrole|control[_-]?type)$/i.test(key) &&
        /edit|text[ _-]?(?:field|box|area)|entry|input/i.test(flat(value)),
    ) &&
    entries.some(
      ([key, value]) =>
        /^(?:name|label)$/i.test(key) && /password|passphrase|şifre|parola/i.test(flat(value)),
    );
  return Object.fromEntries(
    entries.map(([key, value]) => {
      if (key === "ref_id" || key === "element_token" || key === "snapshot_id") return [key, value];
      const sensitive =
        /^(?:password|passphrase|pwd)$/i.test(key) ||
        (labelled && /^(?:value|text)$/i.test(key) && value !== null && value !== "") ||
        (password && !/^(?:role|subrole|type|states|actions|input_type|control_type)$/i.test(key));
      if (sensitive && typeof value === "number" && /value|text/i.test(key))
        return [key, "[redacted:password]"];
      return [key, maskFields(value, sensitive, depth + 1)];
    }),
  ) as T;
}

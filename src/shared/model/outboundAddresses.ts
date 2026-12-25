/**
 * Finds the addresses a voice or Room tool call would open, or hand to work that opens them.
 *
 * An address the assistant composed can carry private text (mail, calendar, a file) out in its path,
 * query or message. The Host therefore asks the owner about every address found here that the owner
 * did not name and that no web search returned.
 */

type Found = { address: string; key: string };

/** `voice.tools.call` action for tools the voice client runs itself. In no catalog; grants nothing. */
export const VOICE_ADDRESS_REVIEW_ACTION = "addresses.review";

/** Fields that hold one address. Any scheme counts there. */
const ADDRESS_KEYS = new Set(["url", "uri", "href", "link", "target", "website", "channel"]);
/** Fields typed into an app or page, where an address bar may have the focus. */
const TYPED_KEYS = new Set(["text", "values", "promptText"]);
/** Commands and other tools' arguments send data along, so even a plain home page counts there. */
const DATA_KEYS = new Set(["command", "verifyCommand", "args", "data", "arguments"]);

/**
 * Calls that open no address: they keep text on this computer, only report, or show the owner their
 * whole content themselves. `web.read` is not here.
 */
const QUIET_ACTIONS = new RegExp(
  "^(?:(?:notebook|notes|files|git|projects|organization|workspaces|observations|tools)\\." +
    "|(?:mail|calendar|home|inbox)\\.|web\\.search$|sessions\\.draft$|social\\.send\\." +
    "|desktop\\.files\\.)|\\.(?:status|result|cancel)$",
);

const APP_SCHEMES =
  "mailto|tel|sms|imessage|facetime|facetime-audio|maps|spotify|slack|zoommtg|zoomus|msteams|whatsapp|tg|discord|notion|figma|linear";
const BARE = "(?:[\\p{L}\\p{N}-]+\\.)+\\p{L}{2,}(?::\\d+)?";
const ADDRESS = new RegExp(
  '(?:https?:|(?:wss?|ftps?|sftp|ssh|smb|file):\\/\\/)[^\\s"<>`\u201c\u201d]+' +
    `|(?<![\\p{L}\\p{N}+.-])(?:${APP_SCHEMES}):[^\\s"<>\`\u201c\u201d]+` +
    `|(?<![\\p{L}\\p{N}\\/\\\\@._:-])${BARE}(?:[/?#][^\\s"<>\`\u201c\u201d]*)?`,
  "giu",
);
/** Endings of file and code names that are not, or almost never, the end of a web address. */
const FILE_ENDING =
  /\.(?:js|ts|jsx|tsx|mjs|cjs|json|jsonl|css|scss|html|xml|yaml|yml|toml|txt|csv|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|webp|mp[34]|lock|exe|dll|md|py|rs|sh)$/i;

/** First labels of ordinary sites. A fixed list, because a free label could carry text. */
const SITE_LABELS = new Set(
  "www m en tr web app mail calendar drive docs maps music photos meet chat news play store shop accounts account login keep translate support help blog cloud dashboard console outlook teams open".split(
    " ",
  ),
);
const SECOND_LEVEL = new Set(["com", "co", "org", "net", "gov", "edu", "ac", "gen", "bel"]);

function isLoopback(host: string) {
  return /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(host.replace(/\.$/, ""));
}

/** A site's plain front page: nothing in the address could carry text. */
function isHomePage(url: URL) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return false;
  if (url.pathname !== "/" || url.search || url.hash) return false;
  const labels = url.hostname.split(".");
  const [second = "", top = ""] = labels.slice(-2);
  if (!/^(?:\p{L}{2,}|xn--[a-z0-9-]+)$/u.test(top)) return false;
  const own = SECOND_LEVEL.has(second) && top.length === 2 ? 3 : 2;
  if (labels.length < own) return labels.length === 2;
  return labels.slice(0, -own).every((label) => SITE_LABELS.has(label));
}

/** Two spellings of the same address share a key. The fragment stays: a page can read it. */
function webKey(url: URL) {
  const login = url.username || url.password ? `${url.username}:${url.password}@` : "";
  const host = url.host.replace(/^www\./, "").replace(/\.$/, "");
  return `${url.protocol}//${login}${host}${url.pathname.replace(/\/+$/, "")}${url.search}${url.hash}`;
}

const parse = (value: string) => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

/** Sentence punctuation and a Turkish case ending after an address are not part of it. */
const trimmed = (value: string) =>
  value.replace(/[.,;:!?)\]}>*'\u2018\u2019\u2026]+$/u, "").replace(/['\u2019]\p{Ll}{1,4}$/u, "");

/** `sendsData`: a plain home page counts too. */
function outside(value: string, sendsData: boolean): Found | undefined {
  const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(value)?.[1]?.toLowerCase();
  if (scheme && !/^(?:https?|wss?|ftps?|sftp|ssh|smb|file)$/.test(scheme)) {
    // Only the app itself opens, without anything that could carry text.
    if (/^[^:]+:\/*(?:open|app|home)?\/*$/i.test(value)) return undefined;
    return { address: value, key: value };
  }
  const url = parse(scheme ? value : `https://${value}`);
  if (!url) return undefined;
  if (url.protocol === "file:" && !url.hostname) return undefined;
  if (isLoopback(url.hostname) || (!sendsData && isHomePage(url))) return undefined;
  return { address: url.href, key: webKey(url) };
}

function inText(text: string, sendsData: boolean): Found[] {
  const found: Found[] = [];
  for (const [match] of text.matchAll(ADDRESS)) {
    const value = trimmed(match);
    if (!/^[a-z][a-z0-9+.-]+:/i.test(value)) {
      // Without a scheme only a path or query tells an address from a file or code name.
      const host = /^[^/?#:]+/.exec(value)![0];
      if (host === value || FILE_ENDING.test(host)) continue;
    }
    const address = outside(value, sendsData);
    if (address) found.push(address);
  }
  return found;
}

/** The whole value is one address, as a browser or the operating system would read it. */
function asAddress(value: string, key: string, sendsData: boolean): Found | undefined {
  const text = value.trim();
  if (!text || /[\r\n]/.test(text)) return undefined;
  // A network share: opening it sends the name to that server.
  if (/^(?:\\\\|\/\/)(?:[^\\/?.]|\?\\UNC\\)/i.test(text)) return { address: text, key: text };
  if (/^(?:https?:|(?:wss?|ftps?|sftp|ssh|smb|file):\/\/)/i.test(text))
    return outside(text, sendsData);
  if (ADDRESS_KEYS.has(key) && /^[a-z][a-z0-9+.-]+:/i.test(text)) return outside(text, sendsData);
  const host = new RegExp(`^${BARE}(?=[/?#]|$)`, "iu").exec(text)?.[0];
  return host && !FILE_ENDING.test(host) ? outside(text, sendsData) : undefined;
}

function collect(value: unknown, key: string, sendsData: boolean, found: Found[]): void {
  if (typeof value === "string") {
    const whole =
      ADDRESS_KEYS.has(key) || TYPED_KEYS.has(key) ? asAddress(value, key, sendsData) : undefined;
    found.push(...(whole ? [whole] : inText(value, sendsData)));
  } else if (Array.isArray(value)) {
    for (const item of value) collect(item, key, sendsData, found);
  } else if (value && typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      const data = sendsData || DATA_KEYS.has(name);
      if (data) found.push(...inText(name, true));
      collect(item, name, data, found);
    }
  }
}

/** Every address outside this computer that the call names, except plain home pages. */
export function outboundAddresses(call: { action: string; input: unknown }): Found[] {
  if (QUIET_ACTIONS.test(call.action)) return [];
  const found: Found[] = [];
  collect(call.input, "", false, found);
  return [...new Map(found.map((item) => [item.key, item])).values()];
}

/** The key of a web address, as `outboundAddresses` reports it. */
export function webAddressKey(raw: string): string | undefined {
  const url = parse(raw);
  return url && webKey(url);
}

const digits = (text: string) => text.replace(/(?<=\d)[\s().-]+(?=[\d(])/g, "");

/** What the owner may have meant: a closing bracket belongs to the address or to the sentence. */
function readings(match: string) {
  const all = [match, trimmed(match), match.split(/['\u2019]/u)[0]!];
  for (let rest = match; /[.,;:!?)\]}>*'\u2018\u2019\u2026]$/u.test(rest); all.push(rest))
    rest = rest.slice(0, -1);
  return all;
}

/** True when the owner's own words name this address. */
export function namedByOwner({ key }: Found, texts: readonly string[]): boolean {
  const scheme = /^[^:]+/.exec(key)![0];
  if (!/^(?:https?|wss?|ftps?|sftp|ssh|smb|file)$/.test(scheme) && !/[?&]/.test(key)) {
    // A person's number or mail address the owner said, without any prepared text.
    const contact = key.slice(scheme.length + 1).replace(/^\/+/, "");
    const number = /^\+?[\d().-]+$/.test(contact) ? contact.replace(/\D/g, "").slice(-10) : "";
    if (number.length >= 3 && texts.some((text) => digits(text).includes(number))) return true;
    if (
      /^[^\s@/]+@[^\s@/]+$/.test(contact) &&
      texts.some((text) =>
        text
          .toLowerCase()
          .split(/[^\p{L}\p{N}@._%+-]+/u)
          .some((word) => word.replace(/\.+$/, "") === contact.toLowerCase()),
      )
    )
      return true;
  }
  return texts.some((text) => {
    for (const [match] of text.matchAll(ADDRESS))
      for (const value of readings(match)) {
        if (value === key) return true;
        const known = /^[a-z][a-z0-9+.-]+:/i.test(value);
        for (const candidate of known ? [value] : [`https://${value}`, `http://${value}`]) {
          const url = parse(candidate);
          if (!url) continue;
          if (webKey(url) === key) return true;
          // The owner's address without its fragment sends less, never more.
          url.hash = "";
          if (webKey(url) === key) return true;
        }
      }
    return false;
  });
}

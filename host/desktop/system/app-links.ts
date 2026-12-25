/**
 * App links `desktop.open` hands to their installed app. A scheme is listed only when following it
 * shows a page, a composer or a call prompt; schemes that run commands, install, open files or
 * change settings (`file:`, `javascript:`, `data:`, `ms-*:`, `search-ms:`, `vscode:`) are not.
 */
const CALL_SCHEMES = new Set(["tel", "facetime", "facetime-audio"]);
const PHONE = /^\+?[0-9][0-9().-]{1,31}$/;
const ADDRESS = /^(?:\+?[0-9][0-9().-]{1,31}|[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190})$/;
const zoomHost = (rest: string) => /^\/\/(?:[a-z0-9-]+\.)*zoom\.(?:us|com)(?:[/?]|$)/i.test(rest);

const APP_LINKS: Record<string, (rest: string) => boolean> = {
  // Some mail apps attach a local file named by the link.
  mailto: (rest) => !/[?&;](?:amp;)?(?:x-)?attach(?:ment)?s?=/i.test(safeDecode(rest)),
  tel: (rest) => PHONE.test(rest.replace(/^\/\//, "")),
  facetime: (rest) => ADDRESS.test(rest.replace(/^\/\//, "")),
  "facetime-audio": (rest) => ADDRESS.test(rest.replace(/^\/\//, "")),
  sms: () => true,
  imessage: () => true,
  maps: () => true,
  spotify: () => true,
  slack: () => true,
  zoommtg: zoomHost,
  zoomus: zoomHost,
  msteams: () => true,
  whatsapp: () => true,
  tg: () => true,
  discord: () => true,
  notion: () => true,
  figma: () => true,
  linear: () => true,
};

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The link to open, or undefined when its scheme is not an allowed app link. */
export function validateAppLink(target: string): string | undefined {
  const [, name, raw] = /^([a-z][a-z0-9+.-]*):(.*)$/i.exec(target) ?? [];
  const scheme = name?.toLowerCase();
  if (!scheme || !Object.hasOwn(APP_LINKS, scheme)) return undefined;
  const text = CALL_SCHEMES.has(scheme) ? raw.replace(/\s+/g, "") : raw;
  // Windows puts the link into the app's command line, so a raw quote, space or backslash could
  // add arguments. Everything outside the URL character set is percent-encoded.
  const rest = text.replace(/[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g, (part) =>
    encodeURIComponent(part),
  );
  if (!rest.replace(/^\/+/, "") || !APP_LINKS[scheme](rest))
    throw new Error(`This ${scheme}: link is not one desktop.open can follow.`);
  return `${scheme}:${rest}`;
}

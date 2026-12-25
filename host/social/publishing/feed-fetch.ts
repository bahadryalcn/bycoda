import { pinnedGet, publicAddress, redirectLocation } from "../../security/public-https";
import { url as httpsUrl } from "../core/social-helpers";

const DEADLINE = 15_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_HOPS = 4;
const VALIDATOR_LENGTH = 500;

export type FeedValidators = { etag?: string; lastModified?: string };
export type FeedResponse =
  | { notModified: true }
  | ({ notModified: false; text: string; url: string } & FeedValidators);

/** Public HTTPS on the standard port, without credentials. Checked again for every redirect. */
export function feedUrl(value: unknown): string {
  const checked = httpsUrl(value, "feed address");
  if (new URL(checked).port) throw new Error("Use a feed address on the standard HTTPS port.");
  return checked;
}

function decode(body: Buffer, contentType: string): string {
  const declared =
    /charset=["']?([\w-]{1,40})/i.exec(contentType)?.[1] ??
    /^\s*<\?xml[^>]{0,200}encoding=["']([\w-]{1,40})/i.exec(
      body.subarray(0, 300).toString("latin1"),
    )?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(body);
  } catch {
    // An unknown label falls back to UTF-8, the XML default.
    return new TextDecoder().decode(body);
  }
}

const validator = (value: string | undefined) =>
  value && value.length <= VALIDATOR_LENGTH ? value : undefined;

export async function fetchFeed(
  value: string,
  validators: FeedValidators = {},
): Promise<FeedResponse> {
  const signal = AbortSignal.timeout(DEADLINE);
  let url = new URL(feedUrl(value));
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const address = await publicAddress(
      url.hostname,
      signal,
      "Feeds cannot be read from private or reserved addresses.",
    );
    const reply = await pinnedGet(url, address, {
      headers: {
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
        "Accept-Encoding": "identity",
        "User-Agent": "FeedReader/1.0",
        ...(validators.etag ? { "If-None-Match": validators.etag } : {}),
        ...(validators.lastModified ? { "If-Modified-Since": validators.lastModified } : {}),
      },
      signal,
      maxBytes: MAX_BYTES,
      tooLarge: "The feed is larger than 2 MB.",
      readable: (status) => status === 200,
    });
    const location = redirectLocation(reply);
    if (location !== undefined) {
      if (!location || !URL.canParse(location, url.href))
        throw new Error("The feed redirects to an invalid address.");
      url = new URL(feedUrl(new URL(location, url).href));
      continue;
    }
    if (reply.status === 304) return { notModified: true };
    if (reply.status !== 200) throw new Error(`The feed server answered ${reply.status}.`);
    const encoding = reply.headers["content-encoding"];
    if (encoding && encoding !== "identity")
      throw new Error("The feed server sent a compressed answer that was not requested.");
    const etag = validator(reply.headers.etag);
    const lastModified = validator(reply.headers["last-modified"]);
    return {
      notModified: false,
      text: decode(reply.body, reply.headers["content-type"] ?? ""),
      url: url.href,
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
    };
  }
  throw new Error("The feed redirects too many times.");
}

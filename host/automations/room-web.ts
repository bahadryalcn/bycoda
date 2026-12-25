import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type { IncomingHttpHeaders } from "node:http";
import { pinnedGet, publicAddress, redirectLocation } from "../security/public-https";

export function roomWebUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443"))
    throw new Error("Room web reads require public HTTPS on port 443 without credentials.");
  return url;
}

/** DNS is validated and pinned per hop; Node never resolves the hostname again. */
export async function readRoomWeb(
  value: string,
  authorized: () => Promise<boolean> = async () => true,
  ownerSignal?: AbortSignal,
): Promise<{ url: string; text: string }> {
  const timeout = AbortSignal.timeout(15000);
  const signal = ownerSignal ? AbortSignal.any([ownerSignal, timeout]) : timeout;
  signal.throwIfAborted();
  let url = roomWebUrl(value);
  for (let hop = 0; hop < 4; hop++) {
    const address = await publicAddress(
      url.hostname,
      signal,
      "Room web reads cannot access private or reserved addresses.",
    );
    if (!(await authorized())) throw new Error("Room automation authority was withdrawn.");
    signal.throwIfAborted();
    const readable = (status: number, headers: IncomingHttpHeaders) =>
      status >= 200 &&
      status < 300 &&
      /^(text\/(plain|html)|application\/json)(;|$)/i.test(headers["content-type"] ?? "") &&
      (!headers["content-encoding"] || headers["content-encoding"] === "identity");
    const reply = await pinnedGet(url, address, {
      headers: {
        Accept: "text/plain, text/html, application/json",
        "Accept-Encoding": "identity",
      },
      signal,
      maxBytes: 256000,
      tooLarge: "Room web response exceeds size limit.",
      readable,
    });
    const location = redirectLocation(reply);
    if (location === "") throw new Error("Room web redirect has no location.");
    if (location !== undefined) {
      url = roomWebUrl(new URL(location, url).href);
      continue;
    }
    if (!readable(reply.status, reply.headers))
      throw new Error("Room web response is not readable text.");
    return { url: url.href, text: truncateGraphemes(reply.body.toString("utf8"), 12000) };
  }
  throw new Error("Room web redirect limit exceeded.");
}

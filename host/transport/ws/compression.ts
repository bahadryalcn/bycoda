import type { IncomingMessage } from "node:http";
import type { PerMessageDeflateOptions } from "ws";

const OFFER = /^permessage-deflate[\w\s;=,-]{0,200}$/i;
/** The sockets of the Android and iOS apps, as they name themselves by default. */
const PHONE_AGENT = /^okhttp\/\d|\bCFNetwork\/\S+ Darwin\/\d/;

/**
 * Lists and transcript frames are repetitive JSON, so they shrink several times over. Each
 * message is compressed on its own: no zlib window stays allocated per connected phone.
 */
export const PHONE_COMPRESSION: PerMessageDeflateOptions = {
  threshold: 1024,
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
  zlibDeflateOptions: { level: 3 },
};

/**
 * Headers that carry a phone app's own compression offer, or none. Desktop windows and browsers
 * offer it too, but mostly reach the Host over loopback, where compressing only costs CPU.
 */
export function phoneCompressionOffer(headers: IncomingMessage["headers"]): Record<string, string> {
  const offer = headers["sec-websocket-extensions"];
  const agent = headers["user-agent"];
  if (!offer || !agent || agent.length > 300 || !OFFER.test(offer)) return {};
  if (!PHONE_AGENT.test(agent)) return {};
  return { "Sec-WebSocket-Extensions": offer, "User-Agent": agent };
}

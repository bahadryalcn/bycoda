import { request } from "node:https";
import { publicAddress } from "../../security/public-https";
import { PersonalError } from "../errors";
import type { Network } from "../mail/smtp";

export type Reply = {
  status: number;
  location?: string;
  data: string;
  etag?: string;
  retryAfter?: string;
};

/** One HTTPS request to a validated address. Redirects are returned to the caller, never followed. */
export async function pinnedRequest(
  url: URL,
  options: {
    method: string;
    headers: Record<string, string>;
    payload: string;
    signal: AbortSignal;
    network: Network;
    /** Runs after the address is known, right before the request can have an effect. */
    before?: () => Promise<void>;
  },
): Promise<Reply> {
  const { signal, network } = options;
  const ip = await (network.resolve ?? publicAddress)(
    url.hostname,
    signal,
    "Calendar address unavailable.",
  );
  await options.before?.();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        ...(network.calendarPort ? { port: network.calendarPort } : {}),
        method: options.method,
        signal,
        headers: options.headers,
        agent: false,
        family: ip.family,
        ca: network.ca,
        rejectUnauthorized: true,
        lookup: (_host, _opts, callback) => callback(null, ip.address, ip.family),
      },
      (response) => {
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 4 * 1024 * 1024)
            response.destroy(new PersonalError("Calendar response too large. Narrow the range."));
          else chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({
            location: response.headers.location,
            status: response.statusCode ?? 0,
            data: Buffer.concat(chunks).toString("utf8"),
            etag: response.headers.etag,
            retryAfter: response.headers["retry-after"],
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.payload);
  });
}

/** What a finished write request says about its effect. */
export function outcome(status: number): "done" | "conflict" | "failed" | "unknown" {
  if ([200, 201, 204].includes(status)) return "done";
  if (status === 412 || status === 409) return "conflict";
  return status >= 300 && status < 500 ? "failed" : "unknown";
}

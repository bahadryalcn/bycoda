import { request } from "node:https";
import { publicAddress } from "./public-https";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * `fetch` for a server the owner named: public HTTPS on the standard port only. The address is
 * checked and pinned, so a second DNS answer cannot move the connection into a private network.
 * It follows no redirect; one is returned as a refused request, as `redirect: "error"` does.
 */
export const publicFetch: typeof fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== "https:" || url.port || url.username || url.password)
    throw new Error("Only public HTTPS addresses are allowed.");
  const { body } = init;
  if (body !== undefined && body !== null && typeof body !== "string" && !ArrayBuffer.isView(body))
    throw new Error("Unsupported request body.");
  const payload =
    typeof body === "string"
      ? Buffer.from(body)
      : body
        ? Buffer.from(body.buffer, body.byteOffset, body.byteLength)
        : undefined;
  const signal = init.signal ?? AbortSignal.timeout(30_000);
  const address = await publicAddress(
    url.hostname,
    signal,
    "Private or reserved addresses are not allowed.",
  );
  return await new Promise<Response>((resolve, reject) => {
    let answered = false;
    const outgoing = request(
      url,
      {
        method: init.method ?? "GET",
        signal,
        agent: false,
        family: address.family,
        headers: {
          ...Object.fromEntries(new Headers(init.headers)),
          "accept-encoding": "identity",
          ...(payload ? { "content-length": String(payload.byteLength) } : {}),
        },
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      },
      (response) => {
        answered = true;
        const status = response.statusCode ?? 0;
        // `Response` throws for a status outside 200-599; in the "end" listener that would end the Host.
        if (status < 200 || status > 599 || (status >= 300 && status < 400)) {
          response.destroy();
          reject(new Error("The server redirected the request or sent an invalid status."));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            reject(new Error("The response is too large."));
            response.destroy();
          } else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers))
            if (value !== undefined)
              headers.set(name, Array.isArray(value) ? value.join(", ") : value);
          const empty = status === 204 || status === 205;
          resolve(new Response(empty ? null : Buffer.concat(chunks), { status, headers }));
        });
      },
    );
    outgoing.on("error", reject);
    // A "101 Upgrade" answer closes the request with neither a response nor an error.
    outgoing.on("close", () => {
      if (!answered) reject(new Error("The server closed the connection without an answer."));
    });
    outgoing.end(payload);
  });
};

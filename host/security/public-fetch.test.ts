import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { publicFetch } from "./public-fetch";
import { pinnedGet } from "./public-https";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
// Real sockets and Node's real HTTP parser, without TLS: every request reaches the local server.
vi.mock("node:https", async () => {
  const http = await import("node:http");
  return { request: vi.fn(http.request) };
});
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));
/** A server that answers every request with these raw bytes. */
async function answers(raw: string) {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", () => socket.end(raw));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  const { request: plain } = await vi.importActual<typeof import("node:http")>("node:http");
  vi.mocked(request).mockImplementationOnce(((_url: URL, options: object, callback: never) =>
    plain(
      { ...options, host: "127.0.0.1", port, family: 4, lookup: undefined },
      callback,
    )) as never);
}
const resolves = (...addresses: string[]) =>
  vi
    .mocked(lookup)
    .mockResolvedValue(
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })) as never,
    );

beforeEach(() => vi.mocked(lookup).mockReset());

it.each([
  "http://pds.example.com/xrpc/a",
  "https://pds.example.com:8443/xrpc/a",
  "https://user:secret@pds.example.com/xrpc/a",
])("refuses %s before it resolves the name", async (address) => {
  await expect(publicFetch(address)).rejects.toThrow("public HTTPS");
  expect(lookup).not.toHaveBeenCalled();
});

it.each([["127.0.0.1"], ["10.0.0.5"], ["169.254.169.254"], ["::1"], ["8.8.8.8", "192.168.1.2"]])(
  "refuses a public name that resolves to %s",
  async (...addresses) => {
    resolves(...addresses);
    await expect(publicFetch("https://pds.example.com/xrpc/a")).rejects.toThrow(
      "Private or reserved addresses are not allowed.",
    );
  },
);

it("returns the answer of a public server", async () => {
  resolves("8.8.8.8");
  await answers('HTTP/1.1 400 Bad\r\nContent-Length: 13\r\n\r\n{"error":"a"}');
  const response = await publicFetch("https://pds.example.com/xrpc/a");
  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toEqual({ error: "a" });
});

// `Response` cannot hold this status; the exception would end the Host process.
it.each([700, 999, 302])("refuses an answer with status %i", async (status) => {
  resolves("8.8.8.8");
  await answers(`HTTP/1.1 ${status} Odd\r\nContent-Length: 2\r\n\r\n{}`);
  await expect(publicFetch("https://pds.example.com/xrpc/a")).rejects.toThrow("invalid status");
});

it("settles when the server upgrades the connection instead of answering", async () => {
  const upgrade = "HTTP/1.1 101 Switching\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n";
  resolves("8.8.8.8");
  await answers(upgrade);
  await expect(publicFetch("https://pds.example.com/xrpc/a")).rejects.toThrow("without an answer");
  await answers(upgrade);
  await expect(
    pinnedGet(
      new URL("https://feed.example.com/rss"),
      { address: "8.8.8.8", family: 4 },
      {
        headers: {},
        signal: AbortSignal.timeout(5000),
        maxBytes: 100,
        tooLarge: "Too large.",
        readable: () => true,
      },
    ),
  ).rejects.toThrow("without an answer");
});

it("refuses a body it cannot send with a known length", async () => {
  await expect(
    publicFetch("https://pds.example.com/xrpc/a", { method: "POST", body: new FormData() }),
  ).rejects.toThrow("Unsupported request body.");
});

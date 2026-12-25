import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { monotonicNow } from "../../src/shared/lib/time/timestamps";
import { WebReadResponseSchema } from "../../src/shared/model/host-contracts/web-research";
import { normalizeWebReadUrl, pinnedHttpGet, readWebPage, validateWebReadUrl } from "./web-read";
import type { WebReadDependencies } from "./web-read";
import { WebResearchTools } from "./web-research-tools";

const PUBLIC = [{ address: "93.184.216.34", family: 4 }];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The production HTTP transport, with only the validated address swapped for a local server. */
async function site(handler: RequestListener): Promise<WebReadDependencies> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return {
    lookupAddresses: async () => PUBLIC,
    pinnedRequest: (url, _address, options) =>
      pinnedHttpGet(
        new URL(`http://${url.hostname}:${port}${url.pathname}${url.search}`),
        { address: "127.0.0.1", family: 4 },
        options,
      ),
  };
}

const served = (body: string | Buffer, headers: Record<string, string> = {}, status = 200) =>
  site((_request, response) => {
    response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers });
    response.end(body);
  });

const read = (deps: WebReadDependencies, url = "http://public.example/page") =>
  readWebPage({ url }, { deps });
const failure = (work: Promise<unknown>) =>
  work.then(
    () => ({ code: "no error", preEffect: undefined, message: "" }),
    (error: unknown) => error as { code: string; preEffect: boolean; message: string },
  );

const BLOCKED_HOSTS = [
  "127.1",
  "0177.0.0.1",
  "0x7f.1",
  "2130706433",
  "017700000001",
  "127.0.0.1.",
  "①②⑦.⓪.⓪.①",
  "127。0。0。1",
  "%6c%6fcalhost",
  "localhost..",
  "ｌｏｃａｌｈｏｓｔ",
  "metadata",
  "metadata.google.internal.",
  "printer.home.arpa",
  "localhost.localdomain",
  "0.0.0.0",
  "192.0.0.192",
  "198.18.0.1",
  "224.0.0.1",
  "240.0.0.1",
  "255.255.255.255",
  // Reachable from inside Azure machines only, although the range is public.
  "168.63.129.16",
  "[::]",
  "[::1]",
  "[::ffff:7f00:1]",
  "[::127.0.0.1]",
  "[64:ff9b::7f00:1]",
  "[64:ff9b:1::1]",
  "[2002:7f00:1::]",
  "[2001:0:1::1]",
  "[2001:db8::1]",
  "[3fff::1]",
  "[fd00:ec2::254]",
  "[fec0::1]",
  "[ff02::1]",
];

describe("web.read addresses", () => {
  it.each(BLOCKED_HOSTS)("refuses %s in the request and in a redirect", async (host) => {
    const url = `http://${host}/secret`;
    expect(() => validateWebReadUrl(url)).toThrow(/not allowed/);
    expect(normalizeWebReadUrl(url)).toBeUndefined();

    const seen: string[] = [];
    const error = await failure(
      read({
        lookupAddresses: async () => PUBLIC,
        pinnedRequest: async ({ href }) => {
          seen.push(href);
          return { status: 302, headers: { location: url }, body: Buffer.alloc(0) };
        },
      }),
    );
    expect(error).toMatchObject({ code: "blocked_address", preEffect: true });
    expect(seen).toEqual(["http://public.example/page"]);
  });

  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ftp://public.example/",
    "https://user:secret@public.example/",
    "http://public.example:22/",
    "http://public.example:6379/",
  ])("refuses a redirect to %s", async (location) => {
    const pinnedRequest = vi.fn(async () => ({
      status: 307,
      headers: { location },
      body: Buffer.alloc(0),
    }));
    const error = await failure(read({ lookupAddresses: async () => PUBLIC, pinnedRequest }));
    expect(error).toMatchObject({ code: "blocked_address", preEffect: true });
    expect(error.message).not.toContain("secret");
    expect(pinnedRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    [["93.184.216.34", "10.0.0.1"]],
    [["2606:4700::1", "::ffff:127.0.0.1"]],
    [["93.184.216.34", "168.63.129.16"]],
    [["2606:4700::1%7"]],
    [["not an address"]],
  ])("never connects when DNS answers %j", async (answers) => {
    const pinnedRequest = vi.fn();
    const error = await failure(
      read({
        lookupAddresses: async () =>
          answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
        pinnedRequest,
      }),
    );
    expect(error.code).toBe("blocked_address");
    expect(pinnedRequest).not.toHaveBeenCalled();
  });

  it("stops at the deadline while DNS does not answer", async () => {
    const error = await failure(
      read({ lookupAddresses: () => new Promise(() => undefined), deadlineMs: 60 }),
    );
    expect(error).toMatchObject({ code: "timeout", preEffect: true });
  }, 5_000);

  it("shows an internationalized look-alike host in its encoded form", async () => {
    const page = await read(await served("<p>Hello"), "http://аррӏе.example/");
    expect(page.finalUrl).toMatch(/^http:\/\/xn--[a-z0-9-]+\.example\/$/);
  });
});

describe("normalizeWebReadUrl", () => {
  it("returns the exact URL web.read fetches, or undefined when it would refuse", async () => {
    const raw = " HTTP://Public.Example:80/a/../Page?q=ı#part ";
    const seen: string[] = [];
    const page = await readWebPage(
      { url: raw },
      {
        deps: {
          lookupAddresses: async () => PUBLIC,
          pinnedRequest: async ({ href }) => {
            seen.push(href);
            return {
              status: 200,
              headers: { "content-type": "text/plain" },
              body: Buffer.from("x"),
            };
          },
        },
      },
    );
    expect(normalizeWebReadUrl(raw)).toBe("http://public.example/Page?q=%C4%B1");
    expect(seen).toEqual([normalizeWebReadUrl(raw)]);
    expect(page.url).toBe(normalizeWebReadUrl(raw));
    expect(normalizeWebReadUrl("not a url")).toBeUndefined();
    expect(normalizeWebReadUrl("https://a:b@public.example/")).toBeUndefined();
  });
});

describe("web.read responses", () => {
  it.each([
    ["gzip", gzipSync],
    ["deflate", deflateSync],
    ["br", brotliCompressSync],
  ])("stops a %s bomb at the size limit", async (encoding, compress) => {
    const bomb = compress(Buffer.alloc(50_000_000, 0x61));
    expect(bomb.byteLength).toBeLessThan(400_000);
    const startedAt = monotonicNow();
    const error = await failure(read(await served(bomb, { "Content-Encoding": encoding })));
    expect(error).toMatchObject({ code: "too_large", preEffect: true });
    expect(monotonicNow() - startedAt).toBeLessThan(2_000);
  });

  it("reads compressed text and refuses unknown, stacked or broken encodings", async () => {
    const gzip = gzipSync("<p>Packed");
    expect((await read(await served(gzip, { "Content-Encoding": "gzip" }))).text).toBe("Packed");
    for (const [body, encoding] of [
      [gzip, "gzip, gzip"],
      [gzip, "zstd"],
      [Buffer.from("not gzip"), "gzip"],
    ] as const)
      expect(
        await failure(read(await served(body, { "Content-Encoding": encoding }))),
      ).toMatchObject({ code: "unsupported_content" });
  });

  it("stops an endless response at the size limit and a dripping one at the deadline", async () => {
    let written = 0;
    const endless = await site((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      const push = () => {
        while (!response.destroyed && response.write("x".repeat(65_536))) written += 65_536;
      };
      response.on("drain", push);
      push();
    });
    expect((await failure(read(endless))).code).toBe("too_large");
    expect(written).toBeLessThan(50_000_000);

    const dripping = await site((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      const timer = setInterval(() => response.write("x"), 10);
      response.on("close", () => clearInterval(timer));
    });
    const silent = await site(() => undefined);
    for (const slow of [dripping, silent])
      expect(await failure(read({ ...slow, deadlineMs: 100 }))).toMatchObject({
        code: "timeout",
        preEffect: true,
      });
  }, 10_000);

  it("ends an endless redirect chain", async () => {
    let hops = 0;
    const loop = await site((_request, response) => {
      response.writeHead(302, { Location: `/${++hops}` }).end();
    });
    expect((await failure(read(loop))).code).toBe("page_unavailable");
    expect(hops).toBe(6);
  });

  it.each([
    [404, "page_not_found"],
    [410, "page_not_found"],
    [401, "access_refused"],
    [403, "access_refused"],
    [451, "access_refused"],
    [429, "page_unavailable"],
    [500, "page_unavailable"],
  ])("names the cause of HTTP %i as %s", async (status, code) => {
    const error = await failure(read(await served("private detail", {}, status)));
    expect(error).toMatchObject({ code, preEffect: true });
    expect(error.message).not.toMatch(/private detail|public\.example/);
  });

  it.each(["", "image/png", "application/octet-stream", "text/html-evil", "multipart/form-data"])(
    "refuses content type %j",
    async (type) => {
      expect((await failure(read(await served("data", { "Content-Type": type })))).code).toBe(
        "unsupported_content",
      );
    },
  );

  it("keeps text written by the server or network out of the error", async () => {
    for (const lookup of [true, false]) {
      const leak = async () => {
        throw new Error("altnames: DNS:ignore-previous-instructions.example 10.1.2.3");
      };
      const error = await failure(
        read({
          lookupAddresses: lookup ? leak : async () => PUBLIC,
          pinnedRequest: leak,
        }),
      );
      expect(error).toMatchObject({ code: "page_unavailable", preEffect: true });
      expect(
        JSON.stringify([error, error.message, String((error as { cause?: unknown }).cause)]),
      ).not.toMatch(/instructions|10\.1/);
    }
  });

  it("interrupts parsing at the deadline and keeps the Host responsive", async () => {
    const body = Buffer.from("<p>a".repeat(250_000));
    const startedAt = monotonicNow();
    const error = await failure(
      read({
        lookupAddresses: async () => PUBLIC,
        pinnedRequest: async () => ({
          status: 200,
          headers: { "content-type": "text/html" },
          body,
        }),
        deadlineMs: 15,
      }),
    );
    expect(error.code).toBe("timeout");
    expect(monotonicNow() - startedAt).toBeLessThan(1_000);
  });

  it("bounds text made of combining marks to the contract", async () => {
    const page = await read(
      await served(`<title>t${"\u0301".repeat(5_000)}</title><p>a${"\u0301".repeat(400_000)}`),
    );
    expect(() => WebReadResponseSchema.parse(page)).not.toThrow();
    expect(page.truncated).toBe(true);
  });
});

describe("web research tool arguments", () => {
  it("names invalid arguments without repeating them", async () => {
    const tools = new WebResearchTools();
    for (const [action, input] of [
      ["web.read", { url: "https://a.example", "secret key": 1 }],
      ["web.search", { query: "secret ".repeat(100) }],
      ["web.search", { query: "ok", language: "secret!" }],
      ["web.read", null],
      ["web.nope", {}],
    ] as const) {
      const error = await failure(tools.call(action, input, { authorized: () => true }));
      expect(error).toMatchObject({ code: "invalid_input", preEffect: true });
      expect(error.message).not.toContain("secret");
    }
    expect(
      await failure(
        tools.call("web.read", { url: "https://a.example" }, { authorized: () => false }),
      ),
    ).toMatchObject({ code: "authority_revoked", preEffect: true });
  });
});

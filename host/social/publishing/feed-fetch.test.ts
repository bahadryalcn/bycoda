import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:https", () => ({ request: mocks.request }));
import { feedUrl, fetchFeed } from "./feed-fetch";

const PUBLIC = [{ address: "1.1.1.1", family: 4 }];
beforeEach(() => vi.resetAllMocks());

function answer(statusCode: number, headers: Record<string, string>, body: Buffer | string = "") {
  mocks.request.mockImplementationOnce((_url, options, callback) => {
    const outgoing = new EventEmitter() as EventEmitter & { end(): void };
    outgoing.end = () => {
      const response = Object.assign(new EventEmitter(), {
        statusCode,
        headers,
        destroy: vi.fn(),
      });
      callback(response);
      response.emit("data", Buffer.from(body));
      response.emit("end");
    };
    options.lookup("feed.example", {}, (_error: Error | null, address: string) =>
      expect(address).toBe("1.1.1.1"),
    );
    return outgoing;
  });
}

it.each(["http://example.com/feed", "https://a:b@example.com/feed", "https://example.com:8443/"])(
  "refuses the address %s",
  (value) => expect(() => feedUrl(value)).toThrow("HTTPS"),
);

it("opens no connection when any address of the host is private", async () => {
  mocks.lookup.mockResolvedValue([...PUBLIC, { address: "10.0.0.5", family: 4 }]);
  await expect(fetchFeed("https://feed.example/rss")).rejects.toThrow("private or reserved");
  expect(mocks.request).not.toHaveBeenCalled();
});

it("checks the address again after a redirect", async () => {
  mocks.lookup
    .mockResolvedValueOnce(PUBLIC)
    .mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }]);
  answer(302, { location: "https://internal.example/" });
  await expect(fetchFeed("https://feed.example/rss")).rejects.toThrow("private or reserved");
  expect(mocks.request).toHaveBeenCalledTimes(1);

  mocks.lookup.mockResolvedValue(PUBLIC);
  answer(301, { location: "http://feed.example/rss" });
  await expect(fetchFeed("https://feed.example/rss")).rejects.toThrow("HTTPS");
});

it("stops an endless redirect and an oversized answer", async () => {
  mocks.lookup.mockResolvedValue(PUBLIC);
  for (let hop = 0; hop < 4; hop++) answer(302, { location: "/again" });
  await expect(fetchFeed("https://feed.example/rss")).rejects.toThrow("too many times");
  answer(200, {}, Buffer.alloc(2 * 1024 * 1024 + 1));
  await expect(fetchFeed("https://feed.example/rss")).rejects.toThrow("larger than 2 MB");
});

it("sends the stored validators and reports an unchanged feed", async () => {
  mocks.lookup.mockResolvedValue(PUBLIC);
  answer(200, { etag: '"v1"', "last-modified": "Fri, 09 Oct 2026 08:00:00 GMT" }, "<rss/>");
  const first = await fetchFeed("https://feed.example/rss");
  expect(first).toMatchObject({ notModified: false, text: "<rss/>", etag: '"v1"' });
  answer(304, {});
  expect(await fetchFeed("https://feed.example/rss", first as { etag?: string })).toEqual({
    notModified: true,
  });
  expect(mocks.request.mock.calls[1][1].headers).toMatchObject({
    "If-None-Match": '"v1"',
    "If-Modified-Since": "Fri, 09 Oct 2026 08:00:00 GMT",
  });
});

it("decodes the declared character set", async () => {
  mocks.lookup.mockResolvedValue(PUBLIC);
  const xml = '<?xml version="1.0" encoding="iso-8859-9"?><t>\u00fe</t>';
  answer(200, { "content-type": "application/rss+xml" }, Buffer.from(xml, "latin1"));
  expect(await fetchFeed("https://feed.example/rss")).toMatchObject({
    text: expect.stringContaining("ş"),
  });
});

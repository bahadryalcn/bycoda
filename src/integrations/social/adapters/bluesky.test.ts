import { describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../../features/social/model/social";
import { SocialHttp } from "../adapter";
import { blueskyServiceOrigin } from "../bluesky-service";
import { blueskyContentIssue, createBlueskyAdapter, recordKey } from "./bluesky";
import { blueskyImage } from "./bluesky-media";
import { textSpans } from "./bluesky-richtext";

const NOW = Date.parse("2026-12-25T09:00:00Z");
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const HOME = "https://pds.example.com";
const account = {
  id: "account",
  platform: "bluesky",
  platformId: DID,
  connection: "token",
  serviceUrl: HOME,
} as SocialAccount;
const job = (payload: Partial<SocialJob["payload"]> = {}, patch: Partial<SocialJob> = {}) =>
  ({
    id: "job",
    kind: "publish",
    attempts: 1,
    payload: { text: "Merhaba", media: [], ...payload },
    ...patch,
  }) as SocialJob;

/** The first bytes of a PNG of the given size. */
const png = (width: number, height: number, length = 64) => {
  const bytes = new Uint8Array(length);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};
const mp4 = () => {
  const bytes = new Uint8Array(32);
  bytes.set(new TextEncoder().encode("ftyp"), 4);
  return bytes;
};
const blob = (index: number, mimeType = "image/png") => ({
  $type: "blob",
  ref: { $link: `bafkrei${"a".repeat(20)}${index}` },
  mimeType,
  size: 64,
});

type Call = {
  origin: string;
  method: string;
  query: URLSearchParams;
  body: any;
  init: RequestInit;
};

/** A small account server: it keeps the records it created and can lose an answer. */
function server(override: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const records = new Map<string, any>();
  let uploads = 0;
  const fetcher = vi.fn(async (raw: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(raw));
    const call: Call = {
      origin: url.origin,
      method: url.pathname.replace("/xrpc/", ""),
      query: url.searchParams,
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      init,
    };
    calls.push(call);
    const answer = override(call);
    if (answer) return answer;
    switch (call.method) {
      case "com.atproto.repo.uploadBlob":
        return Response.json({ blob: blob(uploads++) });
      case "com.atproto.identity.resolveHandle":
        return call.query.get("handle") === "ayse.example.com"
          ? Response.json({ did: "did:plc:ayse" })
          : Response.json({ error: "InvalidRequest" }, { status: 400 });
      case "com.atproto.repo.createRecord": {
        const uri = `at://${DID}/${call.body.collection}/${call.body.rkey ?? "repostkey"}`;
        records.set(uri, { uri, cid: "bafycid", value: call.body.record });
        return Response.json({ uri, cid: "bafycid" });
      }
      case "com.atproto.repo.getRecord": {
        const found = records.get(
          `at://${call.query.get("repo")}/${call.query.get("collection")}/${call.query.get("rkey")}`,
        );
        return found
          ? Response.json(found)
          : Response.json({ error: "RecordNotFound" }, { status: 400 });
      }
      default:
        throw new Error(`Unexpected ${call.method}`);
    }
  });
  const adapter = createBlueskyAdapter(
    new SocialHttp(
      async () => {
        throw new Error("The account server must use the checked connection.");
      },
      () => NOW,
      fetcher as typeof fetch,
    ),
    () => NOW,
  );
  const created = () => calls.filter((call) => call.method === "com.atproto.repo.createRecord");
  return { adapter, calls, created, records };
}
const files = (list: Record<string, Uint8Array>) => async (id: string) => list[id]!;
const noMedia = files({});

describe("Bluesky rich text", () => {
  it("addresses links, mentions and tags by UTF-8 byte after emoji and Turkish letters", () => {
    const text = "Günaydın 👋🏽 @ayse.example.com https://örnek.example/ğ #İstanbul!";
    const spans = textSpans(text);
    const bytes = new TextEncoder().encode(text);
    const cut = (start: number, end: number) => new TextDecoder().decode(bytes.slice(start, end));
    expect(spans.map((span) => [span.kind, cut(span.byteStart, span.byteEnd)])).toEqual([
      ["mention", "@ayse.example.com"],
      ["link", "https://örnek.example/ğ"],
      ["tag", "#İstanbul"],
    ]);
    // Characters and bytes differ here, so character positions would point elsewhere.
    expect(spans[0]!.byteStart).not.toBe(text.indexOf("@"));
  });

  it("leaves sentence punctuation, numbers and tags inside an address alone", () => {
    expect(textSpans("(bkz. https://example.com/a#bolum). #1 e-posta a@b.com")).toEqual([
      {
        kind: "link",
        value: "https://example.com/a#bolum",
        byteStart: 6,
        byteEnd: 33,
      },
    ]);
  });
});

describe("Bluesky publishing", () => {
  it("creates one record under a saved key, with facets and a link card", async () => {
    const { adapter, created } = server();
    const target = job({
      text: "Selam @ayse.example.com ve @yok.example.com #yazılım",
      link: "https://example.com/yazi",
    });
    const saved: unknown[] = [];
    const result = await adapter.send(account, target, "token", noMedia, async (value) => {
      saved.push(structuredClone(value));
    });
    const { body, origin, init } = created()[0]!;
    expect(origin).toBe(HOME);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer token");
    expect(body).toMatchObject({
      repo: DID,
      collection: "app.bsky.feed.post",
      record: {
        $type: "app.bsky.feed.post",
        text: target.payload.text,
        createdAt: "2026-12-25T09:00:00.000Z",
        embed: {
          $type: "app.bsky.embed.external",
          external: { uri: "https://example.com/yazi", title: "example.com", description: "" },
        },
      },
    });
    // The unknown name stays plain text.
    expect(body.record.facets.map((facet: any) => facet.features[0])).toEqual([
      { $type: "app.bsky.richtext.facet#mention", did: "did:plc:ayse" },
      { $type: "app.bsky.richtext.facet#tag", tag: "yazılım" },
    ]);
    expect(saved.at(-1)).toMatchObject({ blueskyPost: { rkey: body.rkey } });
    expect(result).toEqual({
      platformId: `at://${DID}/app.bsky.feed.post/${body.rkey}`,
      url: `https://bsky.app/profile/${DID}/post/${body.rkey}`,
    });
  });

  it("uploads images once, with alt text and shape, and puts the link into the text", async () => {
    let refuse = true;
    const { adapter, calls, created } = server((call) =>
      refuse && call.method === "com.atproto.repo.uploadBlob" && (call.body as Uint8Array)[19] === 9
        ? new Response("busy", { status: 503 })
        : undefined,
    );
    const target = job({
      link: "https://example.com",
      media: [
        { kind: "image", uploadId: "a", alt: "Kapak görseli" },
        { kind: "image", uploadId: "b" },
      ],
    });
    const media = files({ a: png(4, 3), b: png(9, 16) });
    await expect(adapter.send(account, target, "token", media)).rejects.toMatchObject({
      code: "processing",
    });
    expect(created()).toHaveLength(0);
    expect(target.preparation?.blueskyPost?.blobs).toHaveLength(1);
    refuse = false;
    await adapter.send(account, target, "token", media);
    // The first file was saved before the failure, so it is not sent a second time.
    expect(calls.filter((call) => call.method === "com.atproto.repo.uploadBlob")).toHaveLength(3);
    const { record } = created()[0]!.body;
    expect(record.text).toBe("Merhaba\nhttps://example.com");
    expect(record.facets).toHaveLength(1);
    expect(record.embed).toMatchObject({
      $type: "app.bsky.embed.images",
      images: [
        { alt: "Kapak görseli", aspectRatio: { width: 4, height: 3 } },
        { alt: "", aspectRatio: { width: 9, height: 16 } },
      ],
    });
  });

  it("finds a post whose answer was lost and never creates a second one", async () => {
    let lose = true;
    const { adapter, created, records } = server((call) => {
      if (!lose || call.method !== "com.atproto.repo.createRecord") return undefined;
      const uri = `at://${DID}/app.bsky.feed.post/${call.body.rkey}`;
      records.set(uri, { uri, cid: "bafycid", value: call.body.record });
      return new Response("gateway", { status: 502 });
    });
    const target = job();
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "unknown",
    });
    lose = false;
    const found = await adapter.reconcile!(account, target, "token");
    expect(found?.platformId).toContain(target.preparation!.blueskyPost!.rkey!);
    await expect(adapter.send(account, target, "token", noMedia)).resolves.toEqual(found);
    expect(created()).toHaveLength(1);
  });

  it("keeps an unanswered post open when its record does not exist", async () => {
    const { adapter, created } = server((call) =>
      call.method === "com.atproto.repo.createRecord"
        ? new Response("", { status: 502 })
        : undefined,
    );
    const target = job();
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "unknown",
    });
    await expect(adapter.reconcile!(account, target, "token")).resolves.toBeUndefined();
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "unknown",
    });
    expect(created()).toHaveLength(1);
  });

  it("writes the first comment as a reply to the account's own post only", async () => {
    const { adapter, created } = server();
    const post = await adapter.send(account, job(), "token", noMedia);
    const comment = job(
      { text: "Kaynak", postId: post.platformId },
      { id: "comment", kind: "comment", followUp: {} as NonNullable<SocialJob["followUp"]> },
    );
    await adapter.send(account, comment, "token", noMedia);
    const ref = { uri: post.platformId, cid: "bafycid" };
    expect(created()[1]!.body.record.reply).toEqual({ root: ref, parent: ref });
    const foreign = job(
      { text: "Kaynak", postId: "at://did:plc:other/app.bsky.feed.post/abc" },
      { kind: "comment", followUp: {} as NonNullable<SocialJob["followUp"]> },
    );
    await expect(adapter.send(account, foreign, "token", noMedia)).rejects.toMatchObject({
      code: "unsupported",
    });
  });

  it("reposts its own post and reads counts", async () => {
    const { adapter, created } = server((call) =>
      call.method === "app.bsky.feed.getPosts"
        ? Response.json({
            posts: call.query
              .getAll("uris")
              .map((uri) => ({ uri, likeCount: 5, repostCount: 2, quoteCount: 1, replyCount: 3 })),
          })
        : undefined,
    );
    const post = await adapter.send(account, job(), "token", noMedia);
    const repost = await adapter.repostOwnPost!(
      account,
      "token",
      post.platformId,
      async () => undefined,
    );
    expect(created()[1]!.body).toMatchObject({
      collection: "app.bsky.feed.repost",
      record: { subject: { uri: post.platformId, cid: "bafycid" } },
    });
    expect(repost.platformId).toContain("app.bsky.feed.repost");
    await expect(adapter.getAnalytics!(account, "token", [post.platformId])).resolves.toEqual({
      [post.platformId]: { likes: 5, comments: 3, shares: 3 },
    });
  });

  it("uploads one video through the video service and waits for the finished file", async () => {
    let done = false;
    const { adapter, calls, created } = server((call) => {
      if (call.method === "com.atproto.server.getServiceAuth")
        return Response.json({ token: "service-token" });
      if (call.method === "app.bsky.video.uploadVideo")
        return Response.json({ jobId: "video-1", state: "JOB_STATE_CREATED" });
      if (call.method === "app.bsky.video.getJobStatus")
        return Response.json({
          jobStatus: done
            ? { jobId: "video-1", state: "JOB_STATE_COMPLETED", blob: blob(7, "video/mp4") }
            : { jobId: "video-1", state: "JOB_STATE_ENCODING" },
        });
      return undefined;
    });
    const target = job({ media: [{ kind: "video", uploadId: "v", alt: "Tanıtım" }] });
    const media = files({ v: mp4() });
    await expect(adapter.send(account, target, "token", media)).rejects.toMatchObject({
      code: "processing",
    });
    done = true;
    await adapter.send(account, structuredClone(target), "token", media);
    const uploads = calls.filter((call) => call.method === "app.bsky.video.uploadVideo");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.origin).toBe("https://video.bsky.app");
    // The video service gets a token for one upload, never the account session.
    expect(new Headers(uploads[0]!.init.headers).get("authorization")).toBe("Bearer service-token");
    expect(created()[0]!.body.record.embed).toMatchObject({
      $type: "app.bsky.embed.video",
      alt: "Tanıtım",
    });
  });

  it.each([
    [401, { error: "AuthenticationRequired", message: "Daily limit reached" }],
    [401, { jobId: "", error: "ExpiredToken" }],
    [400, { jobId: "", error: "InvalidRequest" }],
  ])(
    "stops at a refused video (%i %j) without ending the account session",
    async (status, value) => {
      const { adapter, created } = server((call) => {
        if (call.method === "com.atproto.server.getServiceAuth")
          return Response.json({ token: "service-token" });
        if (call.method === "app.bsky.video.uploadVideo") return Response.json(value, { status });
        return undefined;
      });
      const target = job({ media: [{ kind: "video", uploadId: "v" }] });
      await expect(
        adapter.send(account, target, "token", files({ v: mp4() })),
      ).rejects.toMatchObject({ code: "rejected" });
      expect(created()).toHaveLength(0);
    },
  );

  it("tells an ended session from a refusal and a rate limit", async () => {
    const answer = (value: unknown, status: number, headers?: Record<string, string>) =>
      server((call) =>
        call.method === "com.atproto.repo.createRecord"
          ? Response.json(value, { status, headers })
          : undefined,
      ).adapter.send(account, job(), "token", noMedia);
    await expect(answer({ error: "ExpiredToken" }, 400)).rejects.toMatchObject({ code: "expired" });
    await expect(answer({ error: "InvalidRequest" }, 400)).rejects.toMatchObject({
      code: "rejected",
    });
    await expect(
      answer({}, 429, { "ratelimit-reset": String(NOW / 1000 + 600) }),
    ).rejects.toMatchObject({ code: "rate_limit", retryAt: NOW + 600_000 });
  });
});

describe("Bluesky limits", () => {
  it("counts graphemes, and a link only where it is part of the text", () => {
    expect(blueskyContentIssue(job({ text: "👩‍👩‍👧".repeat(100) + "ş".repeat(200) }))).toBeUndefined();
    expect(blueskyContentIssue(job({ text: "ş".repeat(301) }))).toContain("300 characters");
    const link = "https://example.com/uzun";
    expect(blueskyContentIssue(job({ text: "ş".repeat(300), link }))).toBeUndefined();
    expect(
      blueskyContentIssue(
        job({ text: "ş".repeat(300), link, media: [{ kind: "image", uploadId: "a" }] }),
      ),
    ).toContain("300 characters");
  });

  it("refuses more than four images, mixed media, addresses and other operations", () => {
    const image = { kind: "image" as const, uploadId: "a" };
    expect(blueskyContentIssue(job({ media: Array(5).fill(image) }))).toContain("four images");
    expect(
      blueskyContentIssue(job({ media: [image, { kind: "video", uploadId: "v" }] })),
    ).toContain("four images");
    expect(
      blueskyContentIssue(job({ media: [{ kind: "image", url: "https://example.com/a.png" }] })),
    ).toContain("uploaded files");
    expect(blueskyContentIssue(job({}, { kind: "reply" }))).toContain("publish posts");
  });

  it("explains an image over the blob limit before anything is sent", async () => {
    expect(() => blueskyImage(png(10, 10, 2_000_001))).toThrow("2 MB");
    const { adapter, calls } = server();
    await expect(
      adapter.send(
        account,
        job({ media: [{ kind: "image", uploadId: "a" }] }),
        "token",
        files({ a: png(10, 10, 2_000_001) }),
      ),
    ).rejects.toThrow("2 MB");
    expect(calls).toHaveLength(0);
  });

  it("makes sortable 13-character record keys", () => {
    const keys = [recordKey(NOW), recordKey(NOW + 1), recordKey(NOW + 2)];
    for (const key of keys) expect(key).toMatch(/^[2-7a-j][2-7a-z]{12}$/);
    expect([...keys].sort()).toEqual(keys);
  });

  it.each([
    "http://pds.example.com",
    "https://127.0.0.1",
    "https://[::1]",
    "https://localhost",
    "https://pds.internal",
    "https://user:pass@pds.example.com",
    "https://pds.example.com:8443",
    "https://pds.example.com/path",
  ])("refuses the server address %s", (address) => {
    expect(blueskyServiceOrigin(address)).toBeUndefined();
  });
});

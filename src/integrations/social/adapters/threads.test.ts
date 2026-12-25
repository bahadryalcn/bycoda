import { describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../../features/social/model/social";
import { SocialHttp } from "../adapter";
import { threadsTextLength } from "../publishingFormats";
import { createThreadsAdapter, threadsContentIssue } from "./threads";

const NOW = Date.parse("2026-12-25T09:00:00Z");
const account = {
  id: "account",
  platform: "threads",
  platformId: "1001",
  connection: "oauth",
} as SocialAccount;
const job = (payload: Partial<SocialJob["payload"]> = {}, patch: Partial<SocialJob> = {}) =>
  ({
    id: "job",
    kind: "publish",
    attempts: 1,
    payload: { text: "Merhaba dünya", media: [], ...payload },
    ...patch,
  }) as SocialJob;
const image = (name: string, alt?: string) => ({
  kind: "image" as const,
  url: `https://cdn.example.com/${name}.jpg`,
  ...(alt ? { alt } : {}),
});

type Call = { method: string; path: string; query: URLSearchParams; body: Record<string, string> };

/** Answers in the documented shapes; `override` replaces single answers. */
function server(override: (call: Call, calls: Call[]) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  let next = 2000;
  const fetcher = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(raw));
    expect(url.origin).toBe("https://graph.threads.com");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: Object.fromEntries(new URLSearchParams((init?.body as URLSearchParams) ?? "")),
    };
    calls.push(call);
    const answer = override(call, calls);
    if (answer) return answer;
    if (call.query.get("fields") === "status")
      return Response.json({ status: "FINISHED", id: call.path.split("/").at(-1) });
    if (call.query.get("fields") === "permalink")
      return Response.json({ permalink: "https://www.threads.com/@bycoda/post/abc" });
    if (call.path.endsWith("/threads_publish")) return Response.json({ id: "9001" });
    return Response.json({ id: String(next++) });
  });
  const adapter = createThreadsAdapter(
    new SocialHttp(fetcher as typeof fetch, () => NOW),
    () => NOW,
  );
  const publishes = () => calls.filter((call) => call.path.endsWith("/threads_publish"));
  const containers = () => calls.filter((call) => call.path.endsWith("/threads"));
  return { adapter, calls, publishes, containers };
}
const noMedia = async () => {
  throw new Error("Threads reads media from its own address.");
};

describe("Threads publishing", () => {
  it("prepares a text container, saves it and then publishes it", async () => {
    const { adapter, containers, publishes } = server();
    const target = job({ link: "https://example.com/yeni" });
    const checkpoint = vi.fn(async () => undefined);
    await expect(adapter.send(account, target, "token", noMedia, checkpoint)).resolves.toEqual({
      platformId: "9001",
      url: "https://www.threads.com/@bycoda/post/abc",
    });
    expect(containers()).toMatchObject([
      {
        method: "POST",
        path: "/v1.0/1001/threads",
        body: { media_type: "TEXT", text: "Merhaba dünya\nhttps://example.com/yeni" },
      },
    ]);
    expect(publishes()).toMatchObject([
      { path: "/v1.0/1001/threads_publish", body: { creation_id: "2000" } },
    ]);
    expect(checkpoint).toHaveBeenLastCalledWith(
      expect.objectContaining({
        threadsMedia: expect.objectContaining({ containerId: "2000", submitted: true }),
      }),
    );
  });

  it("sends an image, a video and a carousel in their documented forms", async () => {
    const single = server();
    await single.adapter.send(account, job({ media: [image("a", "Kapak")] }), "token", noMedia);
    expect(single.containers()[0]!.body).toEqual({
      media_type: "IMAGE",
      image_url: "https://cdn.example.com/a.jpg",
      alt_text: "Kapak",
      text: "Merhaba dünya",
    });
    const mixed = server();
    await mixed.adapter.send(
      account,
      job({ media: [image("a"), { kind: "video", url: "https://cdn.example.com/b.mp4" }] }),
      "token",
      noMedia,
    );
    expect(mixed.containers().map((call) => call.body)).toEqual([
      { media_type: "IMAGE", image_url: "https://cdn.example.com/a.jpg", is_carousel_item: "true" },
      { media_type: "VIDEO", video_url: "https://cdn.example.com/b.mp4", is_carousel_item: "true" },
      { media_type: "CAROUSEL", children: "2000,2001", text: "Merhaba dünya" },
    ]);
  });

  it("continues a carousel after its last saved item instead of preparing it again", async () => {
    let fail = true;
    const { adapter, containers, publishes } = server((call) =>
      fail && call.body.image_url?.endsWith("b.jpg")
        ? Response.json({ error: { code: 2 } }, { status: 500 })
        : undefined,
    );
    const target = job({ media: [image("a"), image("b")] });
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "processing",
    });
    expect(publishes()).toHaveLength(0);
    expect(target.preparation?.threadsMedia?.childIds).toEqual(["2000"]);
    fail = false;
    await adapter.send(account, target, "token", noMedia);
    expect(containers().filter((call) => call.body.image_url?.endsWith("a.jpg"))).toHaveLength(1);
    expect(publishes()).toHaveLength(1);
  });

  it("waits for media that Threads still reads, and uses the same container after a restart", async () => {
    let status = "IN_PROGRESS";
    const { adapter, containers, publishes } = server((call) =>
      call.query.get("fields") === "status" ? Response.json({ status }) : undefined,
    );
    const target = job({ media: [image("a")] });
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "processing",
      retryAt: NOW + 15_000,
    });
    status = "FINISHED";
    const restarted = structuredClone(target);
    await adapter.send(account, restarted, "token", noMedia);
    expect(containers()).toHaveLength(1);
    expect(publishes()).toHaveLength(1);
  });

  it("starts over with new containers after Threads refused the media", async () => {
    let status = "ERROR";
    const { adapter, containers } = server((call) =>
      call.query.get("fields") === "status" ? Response.json({ status }) : undefined,
    );
    const target = job({ media: [image("a")] });
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "rejected",
    });
    expect(target.preparation?.threadsMedia?.containerId).toBeUndefined();
    status = "FINISHED";
    await adapter.send(account, target, "token", noMedia);
    expect(containers()).toHaveLength(2);
  });

  it("never publishes twice when the answer to the publish call is lost", async () => {
    let lost = true;
    let state = "FINISHED";
    const { adapter, publishes } = server((call) => {
      if (call.query.get("fields") === "status") return Response.json({ status: state });
      if (lost && call.path.endsWith("/threads_publish"))
        return Response.json({ error: { code: 2 } }, { status: 500 });
      return undefined;
    });
    const target = job();
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "unknown",
    });
    lost = false;
    // Not reported as published: neither the check nor another send may publish it.
    await expect(adapter.reconcile!(account, target, "token")).resolves.toBeUndefined();
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "unknown",
    });
    expect(publishes()).toHaveLength(1);
    // Threads answers a second publish of a published container with the existing post.
    state = "PUBLISHED";
    await expect(adapter.reconcile!(account, target, "token")).resolves.toMatchObject({
      platformId: "9001",
    });
  });

  it("refuses preparation that belongs to other content", async () => {
    const { adapter, calls } = server();
    const target = job();
    await adapter.send(account, target, "token", noMedia);
    const before = calls.length;
    target.payload.text = "Başka metin";
    await expect(adapter.send(account, target, "token", noMedia)).rejects.toMatchObject({
      code: "denied",
    });
    expect(calls).toHaveLength(before);
  });

  it("adds the first comment as a reply and refuses any other comment", async () => {
    const { adapter, containers, calls } = server();
    const comment = job({ postId: "9001", text: "Bağlantı burada" }, { kind: "comment" });
    await expect(adapter.send(account, comment, "token", noMedia)).rejects.toMatchObject({
      code: "unsupported",
    });
    expect(calls).toHaveLength(0);
    comment.followUp = {} as NonNullable<SocialJob["followUp"]>;
    await adapter.send(account, comment, "token", noMedia);
    expect(containers()[0]!.body).toEqual({
      media_type: "TEXT",
      text: "Bağlantı burada",
      reply_to_id: "9001",
    });
  });

  it("does not send when the last check before the publish call stops it", async () => {
    const { adapter, publishes } = server();
    const target = job();
    await expect(
      adapter.send(account, target, "token", noMedia, undefined, async () => {
        throw new Error("paused");
      }),
    ).rejects.toThrow("paused");
    expect(publishes()).toHaveLength(0);
    await adapter.send(account, target, "token", noMedia);
    expect(publishes()).toHaveLength(1);
  });

  it("reposts its own post and reads its insights", async () => {
    const { adapter, calls } = server((call) =>
      call.path.endsWith("/insights")
        ? Response.json({
            data: [
              { name: "views", values: [{ value: 120 }] },
              { name: "likes", values: [{ value: 8 }] },
              { name: "replies", values: [{ value: 3 }] },
              { name: "reposts", values: [{ value: 2 }] },
              { name: "quotes", values: [{ value: 1 }] },
            ],
          })
        : undefined,
    );
    await expect(
      adapter.repostOwnPost!(account, "token", "9001", async () => undefined),
    ).resolves.toEqual({ platformId: "repost:9001" });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/v1.0/9001/repost" });
    await expect(adapter.getAnalytics!(account, "token", ["9001"])).resolves.toEqual({
      "9001": { views: 120, likes: 8, comments: 3, shares: 3 },
    });
  });
});

describe("Threads limits", () => {
  it("counts emoji by their UTF-8 bytes and Turkish letters as one", () => {
    expect(threadsTextLength("ığüşöç")).toBe(6);
    expect(threadsTextLength("👋")).toBe(4);
    expect(threadsContentIssue(job({ text: "ş".repeat(500) }))).toBeUndefined();
    expect(threadsContentIssue(job({ text: "ş".repeat(497) + "👋" }))).toContain("500 characters");
  });

  it("names what cannot be published", () => {
    expect(threadsContentIssue(job({ text: "", media: [] }))).toContain("Write a Threads post");
    expect(threadsContentIssue(job({ media: [{ kind: "image", uploadId: "file" }] }))).toContain(
      "public HTTPS",
    );
    expect(
      threadsContentIssue(job({ media: Array.from({ length: 21 }, (_, i) => image(`${i}`)) })),
    ).toContain("up to 20");
    expect(threadsContentIssue(job({}, { kind: "message" }))).toContain("publish posts");
  });
});

import { describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../../features/social/model/social";
import { SocialHttp } from "../adapter";
import {
  createPinterestAdapter,
  parsePinterestPublishOptions,
  pinterestContentIssue,
} from "./pinterest";

const NOW = Date.parse("2026-12-25T09:00:00Z");
const UPLOAD = "https://pinterest-media-upload.s3-accelerate.amazonaws.com/";
const account = {
  id: "account",
  platform: "pinterest",
  platformId: "549755885175",
  connection: "oauth",
} as SocialAccount;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const mp4 = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom"), 0, 0]);
const job = (payload: Partial<SocialJob["payload"]> = {}, patch: Partial<SocialJob> = {}) =>
  ({
    id: "job",
    kind: "publish",
    attempts: 1,
    payload: {
      text: "Güz koleksiyonu",
      link: "https://example.com/guz",
      media: [{ kind: "image", uploadId: "file", alt: "Kırmızı atkı" }],
      pinterest: { boardId: "123", boardName: "Moda", title: "Atkı" },
      ...payload,
    },
    ...patch,
  }) as SocialJob;
const video = () => job({ media: [{ kind: "video", uploadId: "file" }] });

type Call = { method: string; url: URL; init: RequestInit };

function server(override: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const fetcher = vi.fn(async (raw: string | URL | Request, init: RequestInit = {}) => {
    const call = { method: init.method ?? "GET", url: new URL(String(raw)), init };
    calls.push(call);
    const answer = override(call);
    if (answer) return answer;
    const { pathname, origin } = call.url;
    if (`${origin}/` === UPLOAD) return new Response(null, { status: 204 });
    if (pathname === "/v5/media")
      return Response.json(
        {
          media_id: "777",
          media_type: "video",
          upload_url: UPLOAD,
          upload_parameters: { key: "uploads/a", policy: "signed" },
        },
        { status: 201 },
      );
    if (pathname === "/v5/media/777") return Response.json({ status: "succeeded" });
    if (pathname === "/v5/pins") return Response.json({ id: "888" }, { status: 201 });
    throw new Error(`Unexpected ${pathname}`);
  });
  const adapter = createPinterestAdapter(
    new SocialHttp(fetcher as typeof fetch, () => NOW),
    () => NOW,
  );
  const at = (path: string) => calls.filter((call) => call.url.pathname === path);
  return { adapter, calls, at };
}

describe("Pinterest publishing", () => {
  it("creates an image Pin on the chosen board without sending the board name", async () => {
    const { adapter, calls } = server();
    await expect(adapter.send(account, job(), "token", async () => jpeg)).resolves.toEqual({
      platformId: "888",
      url: "https://www.pinterest.com/pin/888/",
    });
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer token");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      board_id: "123",
      title: "Atkı",
      description: "Güz koleksiyonu",
      link: "https://example.com/guz",
      alt_text: "Kırmızı atkı",
      media_source: {
        source_type: "image_base64",
        content_type: "image/jpeg",
        data: btoa(String.fromCharCode(...jpeg)),
      },
    });
  });

  it("uploads a video to the signed address, waits for it and makes one Pin after a restart", async () => {
    let status = "processing";
    const { adapter, at, calls } = server((call) =>
      call.url.pathname === "/v5/media/777" ? Response.json({ status }) : undefined,
    );
    const target = video();
    await expect(adapter.send(account, target, "token", async () => mp4)).rejects.toMatchObject({
      code: "processing",
    });
    const upload = calls.find((call) => call.url.href === UPLOAD)!;
    const form = upload.init.body as FormData;
    expect([...form.keys()]).toEqual(["key", "policy", "file"]);
    expect(new Headers(upload.init.headers).has("authorization")).toBe(false);
    status = "succeeded";
    await adapter.send(account, structuredClone(target), "token", async () => mp4);
    expect(at("/v5/media")).toHaveLength(1);
    expect(at("/v5/pins")).toHaveLength(1);
    expect(JSON.parse(String(at("/v5/pins")[0]!.init.body)).media_source).toEqual({
      source_type: "video_id",
      media_id: "777",
      cover_image_key_frame_time: 1,
    });
  });

  it("starts a new upload after a broken one and never makes a Pin from it", async () => {
    let broken = true;
    const { adapter, at } = server((call) =>
      broken && call.url.href === UPLOAD ? new Response("", { status: 503 }) : undefined,
    );
    const target = video();
    await expect(adapter.send(account, target, "token", async () => mp4)).rejects.toMatchObject({
      code: "processing",
    });
    expect(target.preparation?.pinterestPin?.mediaId).toBeUndefined();
    expect(at("/v5/pins")).toHaveLength(0);
    broken = false;
    await adapter.send(account, target, "token", async () => mp4);
    expect(at("/v5/media")).toHaveLength(2);
    expect(at("/v5/pins")).toHaveLength(1);
  });

  it("refuses an upload address outside the Pinterest storage", async () => {
    const { adapter, calls } = server((call) =>
      call.url.pathname === "/v5/media"
        ? Response.json({
            media_id: "777",
            upload_url: "https://evil.example.com/",
            upload_parameters: {},
          })
        : undefined,
    );
    await expect(adapter.send(account, video(), "token", async () => mp4)).rejects.toMatchObject({
      code: "denied",
    });
    expect(calls).toHaveLength(1);
  });

  it("leaves a Pin without an answer to the owner and never sends it again", async () => {
    const { adapter, at } = server((call) =>
      call.url.pathname === "/v5/pins" ? new Response("", { status: 502 }) : undefined,
    );
    const target = job();
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(adapter.send(account, target, "token", async () => jpeg)).rejects.toMatchObject({
        code: "unknown",
      });
    expect(at("/v5/pins")).toHaveLength(1);
    expect(adapter.reconcile).toBeUndefined();
  });

  it("explains the Trial access limit and allows another try afterwards", async () => {
    let trial = true;
    const { adapter, at } = server((call) =>
      trial && call.url.pathname === "/v5/pins"
        ? Response.json(
            { code: 29, message: "Your application consumer type is not supported" },
            { status: 403 },
          )
        : undefined,
    );
    const target = job();
    await expect(adapter.send(account, target, "token", async () => jpeg)).rejects.toMatchObject({
      code: "denied",
      detail: { reasonCode: "pinterest.trial_access" },
      message: expect.stringContaining("Trial access"),
    });
    trial = false;
    await adapter.send(account, target, "token", async () => jpeg);
    expect(at("/v5/pins")).toHaveLength(2);
  });

  it("reads boards page by page and Pin analytics", async () => {
    const { adapter, calls } = server((call) => {
      if (call.url.pathname === "/v5/boards")
        return Response.json({
          items: [
            { id: "1", name: "Moda", privacy: "PUBLIC" },
            { id: "2", name: "Taslak", privacy: "SECRET" },
            { id: "bad id", name: "x" },
          ],
          bookmark: call.url.searchParams.get("bookmark") ? null : "next-page",
        });
      if (call.url.pathname === "/v5/pins/888/analytics")
        return Response.json({
          all: {
            lifetime_metrics: { TOTAL_COMMENTS: 2, TOTAL_REACTIONS: 9 },
            summary_metrics: { IMPRESSION: 400, SAVE: 12 },
          },
        });
      return undefined;
    });
    await expect(adapter.pinterestBoards!(account, "token")).resolves.toEqual({
      boards: [
        { id: "1", name: "Moda", secret: false },
        { id: "2", name: "Taslak", secret: true },
      ],
      next: "next-page",
    });
    expect((await adapter.pinterestBoards!(account, "token", "next-page")).next).toBeUndefined();
    await expect(adapter.getAnalytics!(account, "token", ["888"])).resolves.toEqual({
      "888": { impressions: 400, likes: 9, comments: 2, shares: 12 },
    });
    const query = calls.at(-1)!.url.searchParams;
    expect([query.get("start_date"), query.get("end_date")]).toEqual(["2026-09-27", "2026-12-25"]);
  });
});

describe("Pinterest limits", () => {
  it("names what a Pin is missing or cannot hold", () => {
    expect(pinterestContentIssue(job())).toBeUndefined();
    expect(pinterestContentIssue(job({ pinterest: undefined }))).toBe("Choose a Pinterest board.");
    expect(pinterestContentIssue(job({ media: [] }))).toContain("one image or one MP4 video");
    expect(pinterestContentIssue(job({ text: "ğ".repeat(801) }))).toContain("800 characters");
    expect(pinterestContentIssue(job({}, { kind: "comment" }))).toContain("Pins only");
  });

  it("accepts only the stored options", () => {
    expect(parsePinterestPublishOptions({ boardId: "1", title: " Atkı " })).toEqual({
      boardId: "1",
      title: "Atkı",
    });
    expect(() => parsePinterestPublishOptions({ boardId: "../1" })).toThrow("board");
    expect(() => parsePinterestPublishOptions({ boardId: "1", token: "x" })).toThrow("Unknown");
    expect(() => parsePinterestPublishOptions({ boardId: "1", title: "a".repeat(101) })).toThrow(
      "100",
    );
  });
});

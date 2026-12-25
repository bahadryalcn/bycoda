import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import type { SocialCampaign, SocialJob } from "../../../src/features/social/model/social";
import { SocialHttp } from "../../../src/integrations/social/adapter";
import { createThreadsAdapter } from "../../../src/integrations/social/adapters/threads";
import { cleanups, fixture, owner, runCleanups } from "../social-test-support";
import { SocialTransport } from "../social-transport";

const BASE = "https://media.example";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 16]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 0, 0]),
]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("....webm....")]);

afterEach(async () => {
  vi.unstubAllEnvs();
  await runCleanups();
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function uploadVideo(s: Fixture, bytes: Buffer) {
  const { uploadId } = await s.social.uploadVideo(owner, { mode: "begin", size: bytes.length });
  await s.social.uploadVideo(owner, {
    mode: "chunk",
    uploadId,
    offset: 0,
    base64: bytes.toString("base64"),
  });
  await s.social.uploadVideo(owner, { mode: "finish", uploadId });
  return uploadId;
}

const createPost = (s: Fixture, accounts: { id: string }[], media: object[]) =>
  s.call<SocialCampaign>("campaigns.create", {
    name: "One file",
    projectIds: [s.a.id],
    variants: accounts.map(({ id }) => ({
      accountId: id,
      text: "Hello",
      scheduledAt: s.clock.value,
      media,
      factIds: [],
    })),
  });

/** Reads a public address the way a platform does. */
async function download(s: Fixture, address: string, method = "GET") {
  const transport = new SocialTransport(s.social);
  const server = createServer((request, response) => void transport.http(request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { pathname, search } = new URL(address);
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${pathname}${search}`, { method });
    return {
      status: response.status,
      type: response.headers.get("content-type"),
      length: Number(response.headers.get("content-length")),
      bytes: Buffer.from(await response.arrayBuffer()),
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

it("sends one uploaded file to Bluesky as a file and to Threads by address", async () => {
  vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", BASE);
  const s = await fixture();
  let container = "IN_PROGRESS";
  const posted: { path: string; image: string | null }[] = [];
  const fetcher = async (raw: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(raw));
    if (init?.method === "POST")
      posted.push({
        path: url.pathname,
        image: new URLSearchParams(String(init.body)).get("image_url"),
      });
    if (url.searchParams.get("fields") === "status") return Response.json({ status: container });
    if (url.searchParams.get("fields") === "permalink") return Response.json({});
    return Response.json({ id: url.pathname.endsWith("/threads_publish") ? "9001" : "2000" });
  };
  const now = () => s.clock.value;
  s.adapters.threads = createThreadsAdapter(new SocialHttp(fetcher as typeof fetch, now), now);
  const threads = await s.account("threads");
  const bluesky = await s.account("bluesky");
  await s.store.db
    .prepare(
      "UPDATE social_records SET value=json_set(value,'$.platformId','1001') WHERE kind='account' AND id=?",
    )
    .run(threads.id);
  const { uploadId } = await s.social.uploadImage(owner, PNG);
  const post = await createPost(s, [threads, bluesky], [{ kind: "image", uploadId }]);
  await s.call("campaigns.approve", { id: post.id });
  const jobs = await s.call<SocialJob[]>("campaigns.schedule", { id: post.id });
  const read = (accountId: string) =>
    s.call<SocialJob>("jobs.status", { id: jobs.find((job) => job.accountId === accountId)!.id });
  await s.enable();
  await s.social.tick();
  await s.social.tick();

  expect((await read(bluesky.id)).status).toBe("succeeded");
  expect(s.send.mock.calls[0]![1].payload.media).toEqual([{ kind: "image", uploadId }]);

  const address = posted[0]!.image!;
  expect(address).toMatch(new RegExp(`^${BASE}/social/media/${uploadId}\\?`));
  const file = await download(s, address);
  expect(file).toMatchObject({ status: 200, type: "image/png" });
  expect(file.bytes.equals(Buffer.from(PNG, "base64"))).toBe(true);

  // The address differs at every attempt, is never stored, and the container is still reused.
  expect(await read(threads.id)).toMatchObject({
    status: "queued",
    payload: { media: [{ kind: "image", uploadId }] },
  });
  expect(JSON.stringify(await read(threads.id))).not.toContain(BASE);
  container = "FINISHED";
  s.clock.value += 60_000;
  await s.social.tick();
  expect(await read(threads.id)).toMatchObject({ status: "succeeded", platformId: "9001" });
  expect(posted.map(({ path }) => path)).toEqual([
    "/v1.0/1001/threads",
    "/v1.0/1001/threads_publish",
  ]);
});

it("names the missing public address before anything is scheduled", async () => {
  vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", undefined);
  const s = await fixture();
  const accounts = [await s.account("threads"), await s.account("instagram")];
  const { uploadId } = await s.social.uploadImage(owner, PNG);
  expect((await s.social.snapshot(owner)).publicMediaUploads).toBe(false);
  for (const account of accounts) {
    const post = await createPost(s, [account], [{ kind: "image", uploadId }]);
    await s.call("campaigns.approve", { id: post.id });
    await expect(s.call("campaigns.schedule", { id: post.id })).rejects.toThrow(
      "BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL",
    );
  }
  vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", BASE);
  expect((await s.social.snapshot(owner)).publicMediaUploads).toBe(true);
});

it("gives Instagram an uploaded MP4 video and refuses a WebM file when the post is saved", async () => {
  vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", BASE);
  const s = await fixture();
  cleanups.push(() => s.social.stop());
  const instagram = await s.account("instagram");
  const webm = await uploadVideo(s, WEBM);
  await expect(createPost(s, [instagram], [{ kind: "video", uploadId: webm }])).rejects.toThrow(
    "MP4",
  );
  const uploadId = await uploadVideo(s, MP4);
  const post = await createPost(s, [instagram], [{ kind: "video", uploadId }]);
  await s.call("campaigns.approve", { id: post.id });
  await s.call("campaigns.schedule", { id: post.id });
  await s.enable();
  await s.social.tick();
  const address = s.send.mock.calls[0]![1].payload.media[0]!.url!;
  expect(await download(s, address)).toMatchObject({ status: 200, type: "video/mp4" });
  expect(await download(s, address, "HEAD")).toMatchObject({
    status: 200,
    type: "video/mp4",
    length: MP4.length,
  });
  expect((await download(s, address.replace(/token=./, "token=x"))).status).toBe(404);
});

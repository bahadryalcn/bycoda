import { afterEach, it, expect, vi } from "vitest";
import { fixture, owner, runCleanups } from "../social-test-support";
import { SocialHttp } from "../../../src/integrations/social/adapter";
import { createYouTubeAdapter } from "../../../src/integrations/social/youtube";
import type { SocialDraft } from "../../../src/features/social/model/social";
import type { YouTubeOperation } from "../../../src/features/social/model/youtubeManagement";
afterEach(async () => {
  vi.unstubAllEnvs();
  await runCleanups();
});
const read = "programs.media-preview";
it("inspects the exact banner and dispatches the explicit branding clears to YouTube", async () => {
  const f = await fixture(),
    channelId = "UC" + "d".repeat(22);
  const channel = {
    id: channelId,
    snippet: { title: "Channel" },
    brandingSettings: { channel: { description: "Keep me", keywords: "Archive" } },
  };
  const fetcher = vi.fn<typeof fetch>(async (_input, opts) =>
    Response.json(
      opts?.method === "POST"
        ? { url: "https://example.com/banner" }
        : opts?.method === "PUT"
          ? channel
          : { items: [channel] },
    ),
  );
  vi.spyOn(f.social, "adapterFor").mockReturnValue(
    createYouTubeAdapter(new SocialHttp(fetcher), () => f.clock.value),
  );
  const account = await f.account("youtube"),
    accountId = account.id;
  await f.social.put("account", accountId, {
    ...(await f.social.account(accountId)),
    platformId: channelId,
  });
  await f.enable();
  const ai = (await f.session()).principal;
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const { uploadId } = await f.social.uploadImage(owner, png);
  const patch = { bannerUploadId: uploadId, country: "TR", description: "", keywords: "" };
  const op = await f.call<YouTubeOperation>(
    "youtube.changes.request",
    { accountId, action: "youtube.channel.update", input: { patch } },
    ai,
    crypto.randomUUID(),
  );
  expect(op.input.patch).toEqual(patch);
  const input = { accountId, youtubeOperationId: op.id, uploadId };
  await expect(f.call(read, input, ai)).rejects.toThrow();
  const info = await f.call<{ version: string }>(read, input);
  const chunk = { ...input, version: info.version, offset: 0 };
  await expect(f.call(read, chunk)).resolves.toMatchObject({ data: png });
  for (const mismatch of [
    { accountId: "wrong" },
    { youtubeOperationId: "wrong" },
    { uploadId: "unrelated" },
    { version: "stale" },
  ])
    await expect(f.call(read, { ...chunk, ...mismatch })).rejects.toThrow();
  await expect(
    f.call("youtube.operation.approve", { id: op.id, accountId, confirm: true }),
  ).resolves.toMatchObject({ status: "done" });
  const sent = fetcher.mock.calls.find(([, opts]) => opts?.method === "POST")![1]!.body;
  expect(Buffer.from(sent as Uint8Array).toString("base64")).toBe(png);
  expect(
    JSON.parse(String(fetcher.mock.calls.find(([, opts]) => opts?.method === "PUT")![1]!.body))
      .brandingSettings.channel,
  ).toMatchObject({ country: "TR", description: "", keywords: "" });
  await expect(f.call(read, input)).rejects.toThrow();
});
it.each([
  ["document", "%PDF-1.7\ncontents\n%%EOF", "application/pdf"],
  ["audio", "RIFF1234WAVEaudio", "audio/wav"],
  ["video", "0000ftypisomvideo", "video/mp4"],
  ["audio", "0000ftypisomvideo", "video/mp4"],
] as const)(
  "reads private %s replies only from their own draft before and after restart (case %#)",
  async (kind, data, mime) => {
    vi.stubEnv("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL", "https://media.example");
    const s = await fixture(),
      thread = await s.thread(await s.account("instagram"));
    const source = Buffer.from(data),
      lookup = { instagramAttachmentThreadId: thread.id, instagramAttachmentKind: kind };
    const { uploadId } = await s.social.uploadVideo(owner, {
      ...lookup,
      mode: "begin",
      size: source.length,
    });
    await s.social.uploadVideo(owner, {
      ...lookup,
      mode: "chunk",
      uploadId,
      offset: 0,
      base64: source.toString("base64"),
    });
    await s.social.uploadVideo(owner, { ...lookup, mode: "finish", uploadId });
    const draft = await s.call<SocialDraft>("replies.draft", {
      threadId: thread.id,
      text: "",
      media: [{ kind, uploadId }],
    });
    const input = { accountId: draft.accountId, draftId: draft.id, uploadId };
    const info = await s.call<{ version: string; mime: string }>(read, input);
    expect(info.mime).toBe(mime);
    expect(draft.media).toMatchObject([{ kind, uploadId }]);
    if (mime === "video/mp4") expect(info).toMatchObject({ name: "attachment.mp4" });
    const chunk = { ...input, version: info.version, offset: 0 };
    await expect(s.call(read, chunk)).resolves.toMatchObject({ data: source.toString("base64") });
    await s.approveDraft(draft.id);
    await s.restart();
    await expect(s.call(read, chunk)).resolves.toMatchObject({ data: source.toString("base64") });
    for (const mismatch of [
      { accountId: "wrong" },
      { draftId: "wrong" },
      { uploadId: "unrelated" },
      { version: "stale" },
    ])
      await expect(s.call(read, { ...chunk, ...mismatch })).rejects.toThrow();
  },
);

// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { youtubeFiles } from "../../model/publishPayload";
import type { SocialClient } from "../../model/socialClient";
import { YouTubeApproval } from "../accounts/youtube/YouTubeApproval";
import { ReplyAttachment } from "../inbox/ReplyAttachment";
const open = vi.hoisted(() =>
  vi.fn(async (_info: unknown, read: (n: number) => Promise<unknown>) => {
    await read(0);
  }),
);
vi.mock("../../../../platform/tauri/fs/openAttachmentCopy", () => ({ openAttachmentCopy: open }));
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
  vi.clearAllMocks();
});
function fixture() {
  const request = vi.fn(async (_action: string, data: Record<string, unknown>) => {
    if (data.uploadId === "bad") throw Error("unavailable");
    if (data.offset === 0) return { data: "YWJj", length: 3, offset: 0 };
    return { name: "attachment.png", size: 3, mime: "image/png", version: "v3" };
  });
  const client = { request } as unknown as SocialClient;
  const cache = new QueryClient();
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  cleanups.push(() => {
    act(() => root.unmount());
    node.remove();
    cache.clear();
  });
  const render = async (child: React.ReactNode) =>
    act(async () => {
      root.render(createElement(QueryClientProvider, { client: cache }, child));
    });
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
  return { client, render, request, button };
}
it("includes YouTube thumbnails, every community image, videos and both channel images", () => {
  const files = youtubeFiles({
    uploadId: "thumb",
    imageUploadIds: ["first", "second"],
    videoUploadId: "clip",
    patch: { avatarUploadId: "avatar", bannerUploadId: "banner" },
  });
  expect(files.map(({ item }) => [item.kind, item.uploadId])).toEqual([
    ["image", "thumb"],
    ["image", "first"],
    ["image", "second"],
    ["video", "clip"],
    ["image", "avatar"],
    ["image", "banner"],
  ]);
});
it("binds YouTube file inspection to every upload, operation and account and allows cancelling unreadable files", async () => {
  const { client, render, request, button } = fixture();
  const onApprove = vi.fn(),
    onCancel = vi.fn();
  const show = (id: string, accountId: string, banner: string) =>
    render(
      createElement(YouTubeApproval, {
        accountName: "Owner",
        operation: {
          id,
          accountId,
          action: "youtube.channel.update",
          input: { patch: { avatarUploadId: "avatar", bannerUploadId: banner } },
        },
        busy: false,
        client,
        onApprove,
        onCancel,
      }),
    );
  let release!: () => void;
  const hold = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  let held = hold();
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (action, data) => {
    if (data.uploadId === "banner" || data.uploadId === "replacement") await held;
    return original(action, data);
  });
  await show("op", "a", "banner");
  const approve = () => button("Approve YouTube operation");
  const loaded = async (label: string) =>
    act(async () => {
      document.querySelector('img[alt="' + label + '"]')!.dispatchEvent(new Event("load"));
    });
  await vi.waitFor(() => expect(document.querySelectorAll("img[alt]")).toHaveLength(1));
  await loaded("Avatar");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  release();
  await vi.waitFor(() => expect(document.querySelectorAll("img[alt]")).toHaveLength(2));
  await loaded("Banner");
  expect(approve().getAttribute("aria-disabled")).not.toBe("true");
  for (const [id, accountId, banner] of [
    ["next", "a", "banner"],
    ["next", "b", "banner"],
    ["next", "b", "replacement"],
  ]) {
    held = hold();
    await show(id, accountId, banner);
    expect(approve().getAttribute("aria-disabled")).toBe("true");
    release();
    await vi.waitFor(() => expect(document.querySelectorAll("img[alt]")).toHaveLength(2));
    await loaded("Avatar");
    await loaded("Banner");
    expect(request).toHaveBeenCalledWith("programs.media-preview", {
      youtubeOperationId: id,
      accountId,
      uploadId: banner,
      version: "v3",
      offset: 0,
    });
    expect(approve().getAttribute("aria-disabled")).not.toBe("true");
  }
  await show("next", "b", "bad");
  await act(async () => approve().click());
  expect(onApprove).not.toHaveBeenCalled();
  await act(async () => button("Cancel").click());
  expect(onCancel).toHaveBeenCalledOnce();
});
it.each(["video", "document", "audio"] as const)(
  "inspects an upload-only %s on a reviewed reply with its draft and version",
  async (kind) => {
    const { client, render, request, button } = fixture();
    const inspect = vi.fn();
    await render(
      createElement(ReplyAttachment, {
        media: { kind, uploadId: "private" },
        client,
        index: 0,
        draftId: "draft",
        accountId: "ig",
        inspect,
      }),
    );
    expect(document.body.textContent).toContain(
      kind === "audio" ? "Audio" : kind === "video" ? "Video" : "Document",
    );
    expect(inspect).not.toHaveBeenCalled();
    await act(async () => button("Open file").click());
    expect(request).toHaveBeenCalledWith("programs.media-preview", {
      draftId: "draft",
      accountId: "ig",
      uploadId: "private",
      offset: 0,
      version: "v3",
    });
    expect(inspect).toHaveBeenCalledWith(true);
  },
);

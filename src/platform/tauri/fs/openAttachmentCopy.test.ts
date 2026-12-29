import { afterEach, expect, it, vi } from "vitest";
import { openAttachmentCopy } from "./openAttachmentCopy";
const invoke = vi.hoisted(() =>
  vi.fn(async (command: string, _args: unknown) =>
    command === "finish_remote_file_copy" ? "/local/attachment.pdf" : "id",
  ),
);
const open = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../fs", () => ({ openPathWithDefaultApp: open }));
afterEach(() => vi.clearAllMocks());
const info = { name: "outside.exe", mime: "application/pdf", size: 3, version: "v1" };
it("opens the completed local copy under a trusted extension", async () => {
  const read = vi.fn(async () => ({ offset: 0, length: 3, data: "YWJj" }));
  await openAttachmentCopy(info, read, new AbortController().signal);
  expect(invoke).toHaveBeenCalledWith(
    "begin_remote_file_copy",
    expect.objectContaining({ name: "attachment.pdf" }),
  );
  expect(invoke).toHaveBeenCalledWith("append_remote_file_copy", {
    id: "id",
    offset: 0,
    data: "YWJj",
  });
  expect(open).toHaveBeenCalledWith("/local/attachment.pdf");
});
it.each([
  ["audio/mp4", "mp4"],
  ["video/mp4", "mp4"],
  ["audio/wav", "wav"],
  ["audio/aac", "aac"],
  ["video/quicktime", "mov"],
  ["video/x-msvideo", "avi"],
  ["video/ogg", "ogv"],
])("uses a fixed local extension for %s", async (mime, ext) => {
  await openAttachmentCopy(
    { ...info, mime },
    async () => ({ offset: 0, length: 3, data: "YWJj" }),
    new AbortController().signal,
  );
  expect(invoke).toHaveBeenCalledWith(
    "begin_remote_file_copy",
    expect.objectContaining({ name: "attachment." + ext }),
  );
});
it("never opens partial or unsupported files", async () => {
  const read = vi.fn(async () => {
    throw Error("File changed");
  });
  await expect(
    openAttachmentCopy(
      { ...info, mime: "application/octet-stream" },
      read,
      new AbortController().signal,
    ),
  ).rejects.toThrow("Unsupported");
  expect(invoke).not.toHaveBeenCalled();
  await expect(openAttachmentCopy(info, read, new AbortController().signal)).rejects.toThrow(
    "File changed",
  );
  expect(invoke).toHaveBeenCalledWith("cancel_remote_file_copy", { id: "id" });
  expect(open).not.toHaveBeenCalled();
});

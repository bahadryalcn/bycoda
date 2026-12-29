import { afterEach, expect, it, vi } from "vitest";
import { openAttachmentCopy } from "./openAttachmentCopy";
const invoke = vi.hoisted(() =>
  vi.fn(async (command: string, _args?: unknown): Promise<string | undefined> =>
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

it("retries transient finish failures with one chunk read and cancels on abort or final failure", async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => ({ offset: 0, length: 3, data: "YWJj" }));
    let finishCalls = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "begin_remote_file_copy") return "att-1";
      if (command === "finish_remote_file_copy") {
        finishCalls++;
        if (finishCalls === 1) throw new Error("transient manifest error");
        return "/local/attachment.pdf";
      }
      return undefined;
    });

    const pending = openAttachmentCopy(info, read, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(300);
    await pending;
    expect(read).toHaveBeenCalledTimes(1);
    expect(finishCalls).toBe(2);
    expect(open).toHaveBeenCalledWith("/local/attachment.pdf");
    expect(invoke).not.toHaveBeenCalledWith("cancel_remote_file_copy", expect.anything());

    // Final failure after bounded retries cancels and never opens.
    vi.clearAllMocks();
    finishCalls = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "begin_remote_file_copy") return "att-fail";
      if (command === "finish_remote_file_copy") {
        finishCalls++;
        throw new Error("disk busy");
      }
      return undefined;
    });
    const failing = openAttachmentCopy(info, read, new AbortController().signal);
    const caught = failing.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(5000);
    expect(String(await caught)).toContain("disk busy");
    expect(read).toHaveBeenCalledTimes(1);
    expect(finishCalls).toBe(4);
    expect(invoke).toHaveBeenCalledWith("cancel_remote_file_copy", { id: "att-fail" });
    expect(open).not.toHaveBeenCalled();

    // Abort during finish retry cancels immediately.
    vi.clearAllMocks();
    const controller = new AbortController();
    invoke.mockImplementation(async (command: string) => {
      if (command === "begin_remote_file_copy") return "att-abort";
      if (command === "finish_remote_file_copy") {
        queueMicrotask(() => controller.abort());
        throw new Error("disk busy");
      }
      return undefined;
    });
    await expect(openAttachmentCopy(info, read, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(invoke).toHaveBeenCalledWith("cancel_remote_file_copy", { id: "att-abort" });
    expect(open).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

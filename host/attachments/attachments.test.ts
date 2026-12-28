import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmdirSync,
  rmSync,
  readFileSync,
  truncateSync,
  realpathSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { initUsageLedgerTables } from "../usage/ledger-schema";
import {
  writeAttachmentChunk,
  attachmentUploadStatus,
  readAttachmentChunk,
  attachmentPath,
  ATTACHMENT_MISSING_MESSAGE,
  FILE_NOT_IN_CONVERSATION_MESSAGE,
  FILE_GONE_MESSAGE,
  transcriptNamesPath,
  MAX_REMOTE_ATTACHMENT_BYTES,
  MAX_REMOTE_FILE_BYTES,
  MAX_REMOTE_PREVIEW_BYTES,
  parseRemoteAttachments,
  collectAttachmentGarbage,
  resolveAttachments,
} from "./attachments";
import { HostDomainRefusalError } from "../domains/context";
import { attachmentMissingOnHost } from "../../src/features/connections/model/remoteAttachmentPreviews";
import { createHash, randomUUID } from "node:crypto";
import { runWithRequestTrace, startRequestTrace } from "../diagnostics/request-trace";
const cleanups: Array<() => void | Promise<void>> = [];
it.skipIf(process.platform !== "win32")(
  "serializes UUID case aliases before accepting a conflicting retry",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "remote-upload-alias-"));
    const store = new HostStore(join(directory, "host.db"));
    cleanups.push(async () => {
      await store.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const replies = await Promise.allSettled([
      writeAttachmentChunk(store, {
        id,
        offset: 0,
        size: 6,
        data: Buffer.from("before").toString("base64"),
      }),
      writeAttachmentChunk(store, {
        id: id.toUpperCase(),
        offset: 0,
        size: 6,
        data: Buffer.from("after!").toString("base64"),
      }),
    ]);
    expect(replies[0].status).toBe("fulfilled");
    expect(replies[1].status).toBe("rejected");
    if (replies[1].status === "rejected")
      expect(String(replies[1].reason)).toContain("does not match");
    expect(readFileSync(attachmentPath(store, id), "utf8")).toBe("before");
  },
);
it("reports a durable offset and prefix hash after a host store reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "remote-resume-test-"));
  const path = join(directory, "host.db");
  const store = new HostStore(path);
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await writeAttachmentChunk(store, {
    id,
    offset: 0,
    size: 6,
    data: Buffer.from("abc").toString("base64"),
  });
  await store.close();
  const reopened = new HostStore(path);
  cleanups.push(async () => {
    await reopened.close();
    rmSync(directory, { recursive: true, force: true });
  });
  expect(await attachmentUploadStatus(reopened, { id, size: 6 })).toEqual({
    offset: 3,
    hash: createHash("sha256").update("abc").digest("hex"),
  });
  expect(
    await writeAttachmentChunk(reopened, {
      id,
      offset: 3,
      size: 6,
      data: Buffer.from("def").toString("base64"),
    }),
  ).toEqual({ offset: 6 });
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanups.splice(0).forEach(async (cleanup) => await cleanup());
});
it("reads non-image files only after session acceptance and ignores client-supplied paths", async () => {
  const { store, id } = fixture();
  const bytes = Buffer.from("# Saved note\n");
  await writeAttachmentChunk(store, {
    id,
    size: bytes.length,
    offset: 0,
    data: bytes.toString("base64"),
  });
  vi.spyOn(store, "session").mockImplementation(
    (sessionId) =>
      ({
        session: {
          blocks:
            sessionId === "owner"
              ? [
                  {
                    attachments: [
                      {
                        id,
                        name: "note.md",
                        kind: "file",
                        mimeType: "text/markdown",
                        size: bytes.length,
                      },
                    ],
                  },
                ]
              : [],
        },
      }) as ReturnType<HostStore["session"]>,
  );
  const read = await readAttachmentChunk(store, {
    sessionId: "owner",
    id,
    offset: 0,
    path: "C:/private/secret",
  });
  expect(Buffer.from(read.data, "base64")).toEqual(bytes);
  await expect(readAttachmentChunk(store, { sessionId: "other", id, offset: 0 })).rejects.toThrow(
    "not found",
  );
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", id: "../secret", offset: 0 }),
  ).rejects.toThrow("not found");
});
it("loads the session once per download and again when a download restarts", async () => {
  const { store, id } = fixture();
  const bytes = Buffer.alloc(1_200_000, 7);
  await writeAttachmentChunk(store, {
    id,
    size: bytes.length,
    offset: 0,
    data: bytes.subarray(0, 300_000).toString("base64"),
  });
  for (let offset = 300_000; offset < bytes.length; offset += 300_000)
    await writeAttachmentChunk(store, {
      id,
      size: bytes.length,
      offset,
      data: bytes.subarray(offset, offset + 300_000).toString("base64"),
    });
  const sessionFor = vi.fn(
    async () =>
      ({
        session: {
          blocks: [
            {
              attachments: [
                { id, name: "a.bin", kind: "file", mimeType: "x/y", size: bytes.length },
              ],
            },
          ],
        },
      }) as unknown as Awaited<ReturnType<HostStore["session"]>>,
  );
  let offset = 0;
  while (offset < bytes.length) {
    const chunk = await readAttachmentChunk(store, { sessionId: "s", id, offset }, sessionFor);
    offset = chunk.offset;
  }
  expect(sessionFor).toHaveBeenCalledTimes(1);
  await readAttachmentChunk(store, { sessionId: "s", id, offset: 0 }, sessionFor);
  expect(sessionFor).toHaveBeenCalledTimes(2);
  await expect(
    readAttachmentChunk(
      store,
      { sessionId: "other", id, offset: 3 },
      async () =>
        ({
          session: { blocks: [] },
        }) as unknown as Awaited<ReturnType<HostStore["session"]>>,
    ),
  ).rejects.toThrow("not found");
});
it("reads a generated image from the path its session recorded, within metadata size bounds", async () => {
  const { store } = fixture();
  // The desktop app keeps its generated images outside this store; the session names the file.
  const path = join(store.attachmentDir, "..", "generated-image.png");
  writeFileSync(path, "png");
  const image = { path, name: "generated.png", mimeType: "image/png", size: 3 };
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ id: "generated", image }] },
  } as ReturnType<HostStore["session"]>);
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", id: "generated", offset: 0 }),
  ).resolves.toMatchObject({ data: Buffer.from("png").toString("base64") });
  image.size = 4;
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", id: "generated", offset: 0 }),
  ).rejects.toThrow("incomplete");
  image.size = MAX_REMOTE_PREVIEW_BYTES + 1;
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", id: "generated", offset: 0 }),
  ).rejects.toThrow("size");
});
it("reads a desktop attachment from its recorded path when the store holds no copy", async () => {
  const { store } = fixture();
  const path = join(store.attachmentDir, "..", "desktop-temp-image.png");
  writeFileSync(path, "image");
  const file = {
    id: randomUUID(),
    name: "image.png",
    kind: "image",
    mimeType: "image/png",
    size: 5,
    path,
  };
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ attachments: [file] }] },
  } as unknown as ReturnType<HostStore["session"]>);
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", id: file.id, offset: 0 }),
  ).resolves.toMatchObject({
    data: Buffer.from("image").toString("base64"),
  });
  // A relative recorded path is never resolved against the host's working directory.
  const relative = { ...file, id: randomUUID(), path: "desktop-temp-image.png" };
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ attachments: [relative] }] },
  } as unknown as ReturnType<HostStore["session"]>);
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", id: relative.id, offset: 0 }),
  ).rejects.toThrow(ATTACHMENT_MISSING_MESSAGE);
});
it.each([
  ["demo.gif", 32],
  ["demo.mp4", 600],
  ["backup.zip", 600],
])("reads large named files in bounded chunks: %s", async (name, megabytes) => {
  const { store, directory } = fixture();
  const path = join(directory, name);
  writeFileSync(path, "GIF89a");
  const size = megabytes * 1024 * 1024;
  truncateSync(path, size);
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ id: "a", role: "assistant", text: path }] },
  } as unknown as ReturnType<HostStore["session"]>);
  const input = { sessionId: "owner", path, offset: 0 };
  await expect(readAttachmentChunk(store, input)).resolves.toMatchObject({ size, offset: 524286 });
  if (name.endsWith(".gif"))
    await expect(
      readAttachmentChunk(store, { ...input, imagePreview: true }),
    ).resolves.toMatchObject({ size, mimeType: "image/gif" });
  truncateSync(path, MAX_REMOTE_FILE_BYTES + 1);
  await expect(readAttachmentChunk(store, input)).rejects.toThrow("too large");
});

it("reads a file outside every project only when the conversation names it", async () => {
  const { store, directory } = fixture();
  const path = join(directory, "report.html");
  writeFileSync(path, "<p>report</p>");
  const named = { id: "a", role: "assistant", text: `Saved the report to ${path}` };
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [named] },
  } as unknown as ReturnType<HostStore["session"]>);
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", path, offset: 0 }),
  ).resolves.toEqual({
    data: Buffer.from("<p>report</p>").toString("base64"),
    offset: 13,
    size: 13,
  });
  // Another file in the same folder is not named, so it is refused before anything is read.
  const other = join(directory, "secret.txt");
  writeFileSync(other, "secret");
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", path: other, offset: 0 }),
  ).rejects.toThrow(FILE_NOT_IN_CONVERSATION_MESSAGE);
  // Relative paths and folders are never served.
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", path: "report.html", offset: 0 }),
  ).rejects.toThrow("Invalid file path");
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ id: "b", role: "assistant", text: `Look in ${directory}` }] },
  } as unknown as ReturnType<HostStore["session"]>);
  await expect(
    readAttachmentChunk(store, { sessionId: "owner", path: directory, offset: 0 }),
  ).rejects.toThrow("Not a file");
});

it.each(["managed", "session"] as const)(
  "opens a named file from the project when its %s worktree is gone",
  async (kind) => {
    const { store, directory } = fixture();
    const cwd = join(directory, "project");
    const worktree = join(
      directory,
      kind === "session" ? "custom-worktrees" : "project-worktrees",
      "task",
    );
    const original = join(worktree, "report.md");
    const fallback = join(cwd, "report.md");
    mkdirSync(cwd);
    writeFileSync(fallback, "report");
    vi.spyOn(store, "project").mockResolvedValue({ cwd } as Awaited<
      ReturnType<HostStore["project"]>
    >);
    const session = {
      projectId: "project",
      session: {
        worktreeCwd: kind === "session" ? worktree : undefined,
        blocks: [{ id: "a", role: "assistant", text: original }],
      },
    };
    vi.spyOn(store, "session").mockResolvedValue(
      session as Awaited<ReturnType<HostStore["session"]>>,
    );
    const read = () =>
      readAttachmentChunk(store, { sessionId: "owner", path: original, offset: 0 });
    await expect(read()).resolves.toMatchObject({
      data: Buffer.from("report").toString("base64"),
      size: 6,
      // The product serves the resolved path; the temp root may be a symlink or a short name.
      servedPath: realpathSync.native(fallback),
    });
    mkdirSync(worktree, { recursive: true });
    await expect(read()).rejects.toMatchObject({ message: FILE_GONE_MESSAGE, retryable: false });
    rmdirSync(worktree);
    const elsewhere = join(directory, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "secret.md"), "outside");
    symlinkSync(elsewhere, join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
    const escaped = join(worktree, "linked", "secret.md");
    session.session.blocks = [{ id: "b", role: "assistant", text: escaped }];
    await expect(
      readAttachmentChunk(store, { sessionId: "owner", path: escaped, offset: 0 }),
    ).rejects.toThrow(FILE_GONE_MESSAGE);
  },
);

it("pins a referenced image stream to the file inspected by the Host", async () => {
  const { store, directory } = fixture();
  const path = join(directory, "shot.jpg");
  writeFileSync(path, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ role: "assistant", text: `Saved ${path}` }] },
  } as unknown as ReturnType<HostStore["session"]>);
  const request = { sessionId: "owner", path, offset: 0, imagePreview: true };
  const info = await readAttachmentChunk(store, request);
  expect(info).toMatchObject({ size: 4, mimeType: "image/jpeg", version: expect.any(String) });
  const range = {
    ...request,
    version: "version" in info ? info.version : undefined,
    offset: 1,
    length: 2,
  };
  await expect(readAttachmentChunk(store, range)).resolves.toMatchObject({
    offset: 1,
    length: 2,
    data: "2P8=",
  });
  writeFileSync(path, Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00]));
  await expect(readAttachmentChunk(store, range)).rejects.toThrow(
    "The image changed during preview",
  );
  writeFileSync(path, "<html>Not an image</html>");
  await expect(readAttachmentChunk(store, request)).rejects.toThrow("Unsupported image data");
});
it("matches a named Windows path whatever its separators", () => {
  const blocks = [
    { id: "t", role: "tool", text: "", tool: { detail: "Saved C:\\Users\\me\\shot.png\nDone" } },
  ] as never;
  expect(transcriptNamesPath(blocks, "C:\\Users\\me\\shot.png")).toBe(true);
  expect(transcriptNamesPath(blocks, "C:/Users/me/shot.png")).toBe(true);
  expect(transcriptNamesPath(blocks, "C:/Users/me/other.png")).toBe(false);
  const linked = [
    { id: "l", role: "assistant", text: "[shot](file:///C:/Users/me/My%20Shots/a.png#L1)" },
  ] as never;
  expect(transcriptNamesPath(linked, "C:/Users/me/My Shots/a.png")).toBe(true);
  const leadingSlash = [
    { id: "s", role: "assistant", text: "[report](/C:/Users/me/Temp/benchmark.md)" },
  ] as never;
  expect(transcriptNamesPath(leadingSlash, "C:/Users/me/Temp/benchmark.md")).toBe(true);
  const msys = [
    { id: "m", role: "assistant", text: "Generated `/g/Users/me/Temp/benchmark.md` for review." },
  ] as never;
  expect(transcriptNamesPath(msys, "G:/Users/me/Temp/benchmark.md")).toBe(true);
  expect(transcriptNamesPath(msys, "G:/Users/me/Temp/other.md")).toBe(false);
  const msysPrefix = [
    { id: "p", role: "assistant", text: "Saved under /backup/g/Users/me/Temp/benchmark.md." },
  ] as never;
  expect(transcriptNamesPath(msysPrefix, "G:/Users/me/Temp/benchmark.md")).toBe(false);
});
it("matches a file URL and a partly encoded link to the same file", () => {
  const name = "Şükrü Işık - Gerekçeli İtiraz (2)_v1.editor.pdf";
  const spaces = name.replaceAll(" ", "%20");
  const block = (text: string) => [{ id: "a", role: "assistant", text }] as never;
  for (const root of ["/Users/me/Desktop", "C:/Users/me/Desktop"]) {
    const url = root.startsWith("/") ? `file://${root}` : `file:///${root}`;
    const full = encodeURI(name);
    const lowerHex = full.replace(/%../g, (escape) => escape.toLowerCase());
    for (const written of [name, spaces, full, lowerHex]) {
      expect(transcriptNamesPath(block(`[belge](${url}/${written})`), `${root}/${name}`)).toBe(
        true,
      );
      expect(transcriptNamesPath(block(`[belge](${root}/${written})`), `${root}/${name}`)).toBe(
        true,
      );
    }
    const parens = spaces.replace("(", "%28").replace(")", "%29");
    expect(transcriptNamesPath(block(`[belge](${url}/${parens})`), `${root}/${name}`)).toBe(true);
  }
  expect(
    transcriptNamesPath(block("[a](file://localhost/Users/me/a.pdf)"), "/Users/me/a.pdf"),
  ).toBe(true);
  // The whole-name rule holds for encoded text and file URLs too.
  const other = block("[a](file:///home/me/a%20b.pdf%20old) and file:///backup/etc/shadow");
  expect(transcriptNamesPath(other, "/home/me/a b.pdf")).toBe(false);
  expect(transcriptNamesPath(other, "/home/me/a")).toBe(false);
  expect(transcriptNamesPath(other, "/etc/shadow")).toBe(false);
});
it("opens an encoded plain path when no file has that literal name", async () => {
  const { store, directory } = fixture();
  const folder = directory.replace(/\\/g, "/");
  const encoded = `${folder}/Şükrü%20Işık.pdf`;
  writeFileSync(join(directory, "Şükrü Işık.pdf"), "decoded");
  const escaped = `${folder}/sub/%2e%2e/%2e%2e/secret.pdf`;
  vi.spyOn(store, "session").mockReturnValue({
    session: {
      blocks: [{ id: "a", role: "assistant", text: `[belge](${encoded}) [b](${escaped})` }],
    },
  } as unknown as ReturnType<HostStore["session"]>);
  const read = (path: string) =>
    readAttachmentChunk(store, { sessionId: "owner", path, offset: 0 });
  // `servedPath` stays absent: clients read it as "opened from the main project".
  await expect(read(encoded)).resolves.toEqual({
    data: Buffer.from("decoded").toString("base64"),
    offset: 7,
    size: 7,
  });
  await expect(read(escaped)).rejects.toThrow(FILE_GONE_MESSAGE);
  // A file whose real name contains the escape still wins.
  writeFileSync(join(directory, "Şükrü%20Işık.pdf"), "literal");
  await expect(read(encoded)).resolves.toMatchObject({
    data: Buffer.from("literal").toString("base64"),
  });
});
it("reads a Windows referenced file even when the client sends a leading-slash drive path", async () => {
  if (process.platform !== "win32") return;
  const { store, directory } = fixture();
  const filePath = join(directory, "benchmark.md");
  writeFileSync(filePath, "# Benchmark\n");
  const leadingSlashPath = `/${filePath.replace(/\\/g, "/")}`;
  vi.spyOn(store, "session").mockReturnValue({
    session: {
      blocks: [{ id: "a", role: "assistant", text: `[benchmark.md](${leadingSlashPath})` }],
    },
  } as unknown as ReturnType<HostStore["session"]>);
  const chunk = await readAttachmentChunk(store, {
    sessionId: "owner",
    path: leadingSlashPath,
    offset: 0,
  });
  expect(Buffer.from(chunk.data, "base64").toString("utf8")).toBe("# Benchmark\n");
});
it("never treats part of a named path as naming another file", () => {
  const blocks = [
    {
      id: "a",
      role: "assistant",
      text: "Public key: /home/me/.ssh/id_rsa.pub, sample `/app/.env.example`.",
    },
    {
      id: "b",
      role: "assistant",
      text: "Copied to /home/me/backup/etc/shadow and see /srv/site/ for the rest.",
    },
  ] as never;
  expect(transcriptNamesPath(blocks, "/home/me/.ssh/id_rsa")).toBe(false);
  expect(transcriptNamesPath(blocks, "/app/.env")).toBe(false);
  expect(transcriptNamesPath(blocks, "/etc/shadow")).toBe(false);
  expect(transcriptNamesPath(blocks, "/srv/site")).toBe(false);
  // The whole names still match, including before sentence punctuation.
  expect(transcriptNamesPath(blocks, "/home/me/.ssh/id_rsa.pub")).toBe(true);
  expect(transcriptNamesPath(blocks, "/app/.env.example")).toBe(true);
  expect(transcriptNamesPath(blocks, "/home/me/backup/etc/shadow")).toBe(true);
});
it("refuses to read a session attachment whose file is absent instead of surfacing ENOENT", async () => {
  const { store, id } = fixture();
  const file = { id, name: "shot.png", kind: "image", mimeType: "image/png", size: 4 };
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ attachments: [file] }] },
  } as unknown as ReturnType<HostStore["session"]>);
  const read = () =>
    readAttachmentChunk(store, { sessionId: "owner", id, offset: 0 }).catch(
      (error: unknown) => error,
    );
  const missing = await read();
  expect(missing).toBeInstanceOf(HostDomainRefusalError);
  expect(missing).toMatchObject({
    category: "validation",
    retryable: false,
    delivery: "not-sent",
    message: ATTACHMENT_MISSING_MESSAGE,
  });
  expect((missing as { code: string }).code).not.toBe("ENOENT");
  // The desktop recognises the refusal by this wording.
  expect(attachmentMissingOnHost(missing)).toBe(true);
  expect(attachmentMissingOnHost(String((missing as Error).message))).toBe(true);
  // A file that exists with the wrong size is a different, possibly transient, failure.
  await writeAttachmentChunk(store, {
    id,
    size: 2,
    offset: 0,
    data: Buffer.from("ab").toString("base64"),
  });
  const incomplete = await read();
  expect(incomplete).not.toBeInstanceOf(HostDomainRefusalError);
  expect(attachmentMissingOnHost(incomplete)).toBe(false);
});

it("correlates and deduplicates a missing attachment observed after upload without logging its identity", async () => {
  const { store } = fixture();
  const id = randomUUID();
  const file = { id, name: "private-shot.png", kind: "image", mimeType: "image/png", size: 4 };
  vi.spyOn(store, "session").mockReturnValue({
    session: { blocks: [{ attachments: [file] }] },
  } as unknown as ReturnType<HostStore["session"]>);
  await writeAttachmentChunk(store, { id, size: 4, offset: 0, data: "YWJjZA==" });
  rmSync(attachmentPath(store, id));
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const trace = startRequestTrace("ws");
  try {
    for (const offset of [0, 1]) {
      await expect(
        runWithRequestTrace(trace, () =>
          readAttachmentChunk(store, { sessionId: "private-session", id, offset }),
        ),
      ).rejects.toThrow(ATTACHMENT_MISSING_MESSAGE);
    }
    const lines = write.mock.calls
      .map(([value]) => String(value))
      .filter((value) => value.includes("attachment bytes missing"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ref=[0-9a-f]{16} .*chunk=first lastObserved=upload-complete/);
    expect(lines[0]).toContain(`traceId=${trace.id}`);
    expect(lines[0]).not.toContain("private-session");
    expect(lines[0]).not.toContain(file.name);
    expect(lines[0]).not.toContain(id);
  } finally {
    write.mockRestore();
  }
});
it("accepts ordered chunks and an identical retry while rejecting changes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "remote-upload-test-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const chunk = (offset: number, data: string) =>
    writeAttachmentChunk(store, {
      id,
      offset,
      size: 6,
      data: Buffer.from(data).toString("base64"),
    });
  expect(await chunk(0, "abc")).toEqual({ offset: 3 });
  expect(await chunk(0, "abc")).toEqual({ offset: 3 });
  await expect(chunk(0, "xyz")).rejects.toThrow("does not match");
  await expect(chunk(4, "ef")).rejects.toThrow("out of order");
  expect(await chunk(3, "def")).toEqual({ offset: 6 });
  await expect(
    writeAttachmentChunk(store, {
      id: "../escape",
      offset: 0,
      size: 1,
      data: "YQ==",
    }),
  ).rejects.toThrow("Invalid attachment ID");
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "remote-attachment-async-test-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, store, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
}
it("serializes simultaneous identical retries, status and later chunks without poisoning the queue", async () => {
  const { store, id } = fixture();
  const chunk = (offset: number, text: string) =>
    writeAttachmentChunk(store, {
      id,
      offset,
      size: 6,
      data: Buffer.from(text).toString("base64"),
    });
  const first = chunk(0, "abc");
  const retry = chunk(0, "abc");
  const mismatch = expect(chunk(0, "xyz")).rejects.toThrow("does not match");
  const status = attachmentUploadStatus(store, { id, size: 6 });
  const last = chunk(3, "def");
  expect(await first).toEqual({ offset: 3 });
  expect(await retry).toEqual({ offset: 3 });
  await mismatch;
  expect(await status).toEqual({
    offset: 3,
    hash: createHash("sha256").update("abc").digest("hex"),
  });
  expect(await last).toEqual({ offset: 6 });
  expect(readFileSync(attachmentPath(store, id)).toString()).toBe("abcdef");
});
it("streams a large prefix and bounds concurrent session image reads", async () => {
  const { store, id } = fixture();
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 2, 91);
  const session = {
    session: {
      blocks: [
        {
          attachments: [
            {
              id,
              name: "image",
              kind: "image",
              mimeType: "image/png",
              size: bytes.length,
            },
          ],
        },
      ],
    },
  } as ReturnType<HostStore["session"]>;
  vi.spyOn(store, "session").mockImplementation((sessionId) => {
    if (sessionId !== "allowed")
      return { session: { blocks: [] } } as ReturnType<HostStore["session"]>;
    return session;
  });
  const uploads = [];
  for (let offset = 0; offset < bytes.length; offset += 512 * 1024) {
    uploads.push(
      writeAttachmentChunk(store, {
        id,
        offset,
        size: bytes.length,
        data: bytes.subarray(offset, offset + 512 * 1024).toString("base64"),
      }),
    );
  }
  const status = attachmentUploadStatus(store, { id, size: bytes.length });
  const firstRead = readAttachmentChunk(store, { sessionId: "allowed", id, offset: 0 });
  await Promise.all(uploads);
  expect(await status).toEqual({
    offset: bytes.length,
    hash: createHash("sha256").update(bytes).digest("hex"),
  });
  const first = await firstRead;
  expect(Buffer.from(first.data, "base64")).toEqual(bytes.subarray(0, 524286));
  expect(first.offset).toBe(524286);
  const last = await readAttachmentChunk(store, {
    sessionId: "allowed",
    id,
    offset: bytes.length - 2,
  });
  expect(last).toEqual({
    data: bytes.subarray(-2).toString("base64"),
    offset: bytes.length,
    size: bytes.length,
  });
  await expect(readAttachmentChunk(store, { sessionId: "other", id, offset: 0 })).rejects.toThrow(
    "not found",
  );
  await expect(
    readAttachmentChunk(store, { sessionId: "allowed", id, offset: bytes.length + 1 }),
  ).rejects.toThrow("offset");
});
it("accepts an empty attachment and rejects declared-size, path and chunk limit violations", async () => {
  const { store, id } = fixture();
  expect(await attachmentUploadStatus(store, { id, size: 0 })).toEqual({ offset: 0 });
  expect(await writeAttachmentChunk(store, { id, offset: 0, size: 0, data: "" })).toEqual({
    offset: 0,
  });
  expect(await attachmentUploadStatus(store, { id, size: 0 })).toEqual({
    offset: 0,
    hash: createHash("sha256").update("").digest("hex"),
  });
  await expect(
    writeAttachmentChunk(store, { id, offset: 0, size: 0, data: "YQ==" }),
  ).rejects.toThrow("size");
  await expect(attachmentUploadStatus(store, { id: "../escape", size: 0 })).rejects.toThrow("ID");
  await expect(
    attachmentUploadStatus(store, { id, size: MAX_REMOTE_ATTACHMENT_BYTES + 1 }),
  ).rejects.toThrow("size");
  await expect(
    writeAttachmentChunk(store, {
      id,
      offset: 0,
      size: MAX_REMOTE_ATTACHMENT_BYTES,
      data: Buffer.alloc(512 * 1024 + 1).toString("base64"),
    }),
  ).rejects.toThrow("size");
  writeFileSync(attachmentPath(store, id), "abcdef");
  await expect(attachmentUploadStatus(store, { id, size: 5 })).rejects.toThrow("size mismatch");
  await expect(
    writeAttachmentChunk(store, { id, offset: 0, size: 5, data: "YWJj" }),
  ).rejects.toThrow("size mismatch");
});
it("finishes and resolves a 100 MiB Word upload but refuses one extra byte", async () => {
  const { store } = fixture();
  const id = randomUUID();
  const size = 100 * 1024 * 1024;
  const ref = {
    id,
    size,
    name: "report.docx",
    kind: "file",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
  await writeAttachmentChunk(store, { id, size, offset: 0, data: "UA==" });
  truncateSync(attachmentPath(store, id), size - 1);
  await expect(
    writeAttachmentChunk(store, { id, size, offset: size - 1, data: "Sw==" }),
  ).resolves.toMatchObject({ offset: size });
  await expect(resolveAttachments(store, parseRemoteAttachments([ref]))).resolves.toMatchObject([
    ref,
  ]);
  expect(() => parseRemoteAttachments([{ ...ref, size: size + 1 }])).toThrow("Invalid attachment");
  await expect(attachmentUploadStatus(store, { id, size: size + 1 })).rejects.toThrow("size");
});

it("collects old orphans only with complete references and preserves queue, other consumers and current uploads", async () => {
  const directory = mkdtempSync(join(tmpdir(), "attachment-gc-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ids = [
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  ];
  for (const id of ids)
    await writeAttachmentChunk(store, {
      id,
      offset: 0,
      size: 6,
      data: Buffer.from("abc").toString("base64"),
    });
  await store.db.exec("CREATE TABLE gc_other_consumer (payload TEXT)");
  await store.db
    .prepare("INSERT INTO gc_other_consumer VALUES (?)")
    .run(JSON.stringify({ attachment: ids[1] }));
  const { SessionQueues } = await import("../sessions/session-queue");
  new SessionQueues(store.db);
  await store.db
    .prepare("INSERT INTO session_queues VALUES (?, ?)")
    .run("session", JSON.stringify({ messages: [{ attachments: [{ id: ids[2] }] }] }));
  const future = Date.now() + 8 * 24 * 60 * 60 * 1000;
  expect(await collectAttachmentGarbage(store, () => undefined, future)).toEqual([]);
  expect(await collectAttachmentGarbage(store, () => new Set([ids[3]]), future)).toEqual([ids[0]]);
  for (const id of ids.slice(1))
    expect(readFileSync(attachmentPath(store, id), "utf8")).toBe("abc");
  const current = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const upload = writeAttachmentChunk(store, {
    id: current,
    offset: 0,
    size: 6,
    data: Buffer.from("abc").toString("base64"),
  });
  await collectAttachmentGarbage(store, () => new Set(ids), Date.now());
  await upload;
  expect(readFileSync(attachmentPath(store, current), "utf8")).toBe("abc");
});
it("resolves send references asynchronously and keeps the size and ID authority", async () => {
  const directory = mkdtempSync(join(tmpdir(), "remote-resolve-test-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  await writeAttachmentChunk(store, {
    id,
    offset: 0,
    size: 3,
    data: Buffer.from("abc").toString("base64"),
  });
  const ref = { id, name: "note.txt", mimeType: "text/plain", kind: "file" as const, size: 3 };
  const pending = resolveAttachments(store, [ref]);
  expect(pending).toBeInstanceOf(Promise);
  await expect(pending).resolves.toEqual([{ ...ref, path: attachmentPath(store, id) }]);
  await expect(resolveAttachments(store, [{ ...ref, size: 4 }])).rejects.toThrow(
    "Attachment note.txt is incomplete",
  );
  await expect(resolveAttachments(store, [{ ...ref, id: "not-a-uuid" }])).rejects.toThrow(
    "Invalid attachment ID",
  );
});

it("ends a reference pass without reading tables once every candidate is in use", async () => {
  const directory = mkdtempSync(join(tmpdir(), "attachment-gc-used-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ids = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"];
  for (const id of ids)
    await writeAttachmentChunk(store, {
      id,
      offset: 0,
      size: 6,
      data: Buffer.from("abc").toString("base64"),
    });
  const prepare = vi.spyOn(store.db, "prepare");
  const future = Date.now() + 8 * 24 * 60 * 60 * 1000;
  const resume = {};
  expect(
    await collectAttachmentGarbage(
      store,
      () => new Set(ids),
      future,
      undefined,
      new Set(ids),
      undefined,
      undefined,
      resume,
    ),
  ).toEqual([]);
  expect(prepare.mock.calls.some(([sql]) => /SELECT .*\* FROM "/.test(String(sql)))).toBe(false);
  expect(resume).toEqual({ pending: false, scan: undefined });
  for (const id of ids) expect(readFileSync(attachmentPath(store, id), "utf8")).toBe("abc");
});

it("keeps a file only a running turn's unsaved state names, without rewriting its conversation", async () => {
  // Folding every journal held the database for 63 s on a 1.4 GB one while 30 requests waited.
  const directory = mkdtempSync(join(tmpdir(), "attachment-gc-journal-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const used = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const orphan = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  for (const id of [used, orphan])
    await writeAttachmentChunk(store, {
      id,
      offset: 0,
      size: 3,
      data: Buffer.from("abc").toString("base64"),
    });
  const project = await store.addProject("/gc", "GC");
  const base = await store.save(
    {
      projectId: project.id,
      revision: 1,
      status: "running",
      updatedAt: 100,
      session: {
        id: "running",
        cwd: "/tmp",
        title: "running",
        harness: "codex",
        model: "codex:test",
        runtimeMode: "supervised",
        blocks: [{ id: "a", role: "assistant", text: "before" }],
      },
    } as HostSession,
    {},
  );
  const block = { ...base.session.blocks[0], text: `see ${used}` };
  await store.save(
    { ...base, revision: 2, session: { ...base.session, blocks: [block] } },
    { edited: [block.id] },
    { deferred: true, blockChanges: new Map([[block.id, block]]) },
  );
  const journaled = async () =>
    (await store.db.prepare("SELECT session_id FROM session_journal").all()).length;
  const resume: Parameters<typeof collectAttachmentGarbage>[7] = {};
  let removed: string[];
  // A slow machine needs more than one slice; only the last one deletes.
  do
    removed = await collectAttachmentGarbage(
      store,
      () => new Set<string>(),
      Date.now() + 8 * 24 * 60 * 60 * 1000,
      undefined,
      new Set([used, orphan]),
      undefined,
      undefined,
      resume,
    );
  while (resume.pending);
  expect(removed).toEqual([orphan]);
  expect(readFileSync(attachmentPath(store, used), "utf8")).toBe("abc");
  expect(await journaled()).toBe(1);
});

it("reads running turns before conversations, so a turn that settles mid-pass keeps its files", async () => {
  const directory = mkdtempSync(join(tmpdir(), "attachment-gc-order-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const prepare = vi.spyOn(store.db, "prepare");
  const resume: Parameters<typeof collectAttachmentGarbage>[7] = {};
  do
    await collectAttachmentGarbage(
      store,
      () => new Set<string>(),
      Date.now() + 8 * 24 * 60 * 60 * 1000,
      undefined,
      new Set([id]),
      undefined,
      undefined,
      resume,
    );
  while (resume.pending);
  const tables = prepare.mock.calls.flatMap(
    ([sql]) => /"__attachment_scan_rowid", \* FROM "(\w+)"/.exec(String(sql))?.[1] ?? [],
  );
  expect(tables.slice(0, 2).sort()).toEqual(["session_journal", "session_journal_blocks"]);
  expect(tables).toContain("sessions");
});

it("expands fast ledger pages and preserves a reference on the last page", async () => {
  const directory = mkdtempSync(join(tmpdir(), "attachment-ledger-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await writeAttachmentChunk(store, {
    id,
    offset: 0,
    size: 6,
    data: Buffer.from("abc").toString("base64"),
  });
  await initUsageLedgerTables(store.db);
  await store.db
    .prepare(`INSERT INTO usage_events
    (event_key, source, slot, timestamp_ms, provider, account_id, account_label, account_kind,
     model, project, session_id, actor_kind, title, updated_at)
    VALUES (?, 'cli', 1, 1, 'codex', 'work', 'Work', 'work', 'model', 'project', 'session', 'user', ?, 1)`)
    .runMany(Array.from({ length: 700 }, (_, i) => [String(i), i === 699 ? id : "usage"]));
  const prepare = vi.spyOn(store.db, "prepare");
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    const removed = await collectAttachmentGarbage(
      store,
      () => new Set<string>(),
      Date.now() + 8 * 86400000,
      undefined,
      new Set([id]),
      undefined,
      undefined,
      {},
    );
    expect(removed).toEqual([]);
    const pages = prepare.mock.calls.filter(([sql]) => sql.includes('FROM "usage_events"'));
    expect(pages).toHaveLength(8);
    expect(readFileSync(attachmentPath(store, id)).toString()).toBe("abc");
  } finally {
    clock.mockRestore();
  }
});

it("pages large rows in small queries and skips the derived search index", async () => {
  // 25 session snapshots per query took 1 s in one worker request on a 700 MB database.
  const directory = mkdtempSync(join(tmpdir(), "attachment-gc-large-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await writeAttachmentChunk(store, {
    id,
    offset: 0,
    size: 6,
    data: Buffer.from("abc").toString("base64"),
  });
  await store.db.scope(async () => {
    await store.db.exec(
      `CREATE TABLE big_rows (value TEXT);
       CREATE VIRTUAL TABLE IF NOT EXISTS session_search_fts USING fts5(text, session_id UNINDEXED, block_id UNINDEXED, role UNINDEXED, tokenize='trigram')`,
    );
    await store.db
      .prepare("INSERT INTO big_rows VALUES (?)")
      .runMany(Array.from({ length: 30 }, () => ["x".repeat(2 * 1024 * 1024)]));
  });
  const dataVersion = vi.spyOn(store.db, "dataVersion");
  const readScope = vi.spyOn(store.db, "readScope");
  const prepare = vi.spyOn(store.db, "prepare");
  const future = Date.now() + 8 * 24 * 60 * 60 * 1000;
  const resume: Parameters<typeof collectAttachmentGarbage>[7] = {};
  do
    await collectAttachmentGarbage(
      store,
      () => new Set<string>(),
      future,
      undefined,
      new Set([id]),
      undefined,
      undefined,
      resume,
    );
  while (resume.pending);
  const paged = prepare.mock.calls.map(([sql]) => String(sql));
  const limits = paged
    .filter((sql) => sql.includes('FROM "big_rows"'))
    .map((sql) => Number(/LIMIT (\d+)/.exec(sql)?.[1]));
  expect(dataVersion).toHaveBeenCalledBefore(readScope);
  expect(limits[0]).toBeLessThanOrEqual(4);
  expect(Math.min(...limits)).toBeLessThan(25);
  expect(paged.some((sql) => sql.includes("session_search_fts"))).toBe(false);
  expect(paged.some((sql) => sql.includes("session_search_docs"))).toBe(false);
  expect(paged.some((sql) => sql.includes("assistant_messages_search"))).toBe(false);
  // 60 MB of rows: under a second locally, but a loaded Windows CI runner needed more than 30 s.
}, 120_000);

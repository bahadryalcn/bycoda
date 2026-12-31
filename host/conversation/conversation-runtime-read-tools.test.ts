import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostStore } from "../store";
import { attachmentPath, writeAttachmentChunk } from "../attachments/attachments";
import { ConversationRuntimeReadTools } from "./conversation-runtime-read-tools";
import { splitToolResult } from "../assistant/management/assistant-turn-evidence";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, stat: vi.fn(actual.stat) };
});

const closes: (() => void)[] = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
});
async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-runtime-read-"));
  const store = new HostStore(join(directory, "host.db"));
  closes.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject(directory, "Project");
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const foreignId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const bytes = Buffer.from("abcdefghijklmnopqrstuvwxyz");
  await writeAttachmentChunk(store, {
    id,
    offset: 0,
    size: bytes.length,
    data: bytes.toString("base64"),
  });
  await writeAttachmentChunk(store, {
    id: foreignId,
    offset: 0,
    size: 7,
    data: Buffer.from("private").toString("base64"),
  });
  const session = {
    projectId: project.id,
    session: {
      blocks: [
        {
          id: "message",
          attachments: [
            {
              id,
              name: "C:\\private\\upload.txt",
              mimeType: "text/plain",
              kind: "file",
              size: bytes.length,
              path: "C:\\private\\upload.txt",
              data: "private-inline",
              browserAnnotation: { secret: "private" },
            },
          ],
        },
        {
          id: "generated",
          image: {
            path: attachmentPath(store, id),
            name: "Generated.png",
            mimeType: "image/png",
            size: bytes.length,
            data: "private-inline",
          },
        },
        {
          id: "local",
          attachments: [
            {
              id: "local-ref",
              name: "local.png",
              mimeType: "image/png",
              kind: "image",
              size: 3,
              path: "C:\\private\\local.png",
            },
          ],
        },
      ],
    },
  };
  vi.spyOn(store, "session").mockImplementation((sessionId) => {
    if (sessionId !== "caller") throw new Error("Other-session lookup forbidden");
    return session as ReturnType<HostStore["session"]>;
  });
  const limits = {
    state: vi.fn(() => ({
      maxRunningTasks: 2,
      dailyAgentMinutes: 60,
      usedMinutes: 30,
      limitReached: false,
      credentials: "private",
    })),
  };
  const shells = vi.fn(() => ({
    profiles: [
      {
        id: "shell",
        name: "Shell",
        kind: "bash",
        path: "C:\\private\\shell.exe",
        credentials: "private",
      },
    ],
    defaultId: "shell",
    chosenId: "shell",
  }));
  const tools = new ConversationRuntimeReadTools(store, limits, shells);
  const principal = {
    kind: "session" as const,
    projectId: project.id,
    sessionId: "caller",
    provider: "codex",
  };
  let authorized = true;
  return {
    tools,
    principal,
    session,
    store,
    id,
    foreignId,
    bytes,
    limits,
    shells,
    call: async (action: Parameters<typeof tools.call>[0], input: Record<string, unknown> = {}) =>
      await tools.call(action, input, principal, () => authorized),
    revoke: () => {
      authorized = false;
    },
  };
}

describe("runtime read conversation tools", () => {
  it("names the media type of what it reads", async () => {
    const { call, id } = await setup();
    expect(await call("attachments.read", { id })).toMatchObject({
      name: "upload.txt",
      mimeType: "text/plain",
      encoding: "base64",
    });
    expect(await call("attachments.read", { id, sessionId: "caller" })).toMatchObject({ id });
  });

  describe("for the operator, which has no focused session", () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(900_000, 7),
    ]);
    async function room(image: { bytes: Buffer; mimeType: string; size?: number }) {
      const f = await setup();
      const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      for (let offset = 0; offset < image.bytes.length; offset += 512 * 1024)
        await writeAttachmentChunk(f.store, {
          id,
          offset,
          size: image.bytes.length,
          data: image.bytes.subarray(offset, offset + 512 * 1024).toString("base64"),
        });
      f.session.session.blocks[2]!.attachments = [
        {
          id,
          name: "photo",
          mimeType: image.mimeType,
          kind: "image",
          size: image.size ?? image.bytes.length,
          path: "",
        },
      ];
      const { projectId } = f.principal;
      const principal = { kind: "assistant-thread" as const, threadId: "room", projectId };
      return {
        ...f,
        read: (input: Record<string, unknown> = {}, seesImages = true) =>
          f.tools.call(
            "attachments.read",
            { id, sessionId: "caller", ...input },
            principal as never,
            () => true,
            seesImages,
          ),
        list: (input: Record<string, unknown>) =>
          f.tools.call("attachments.list", input, principal as never, () => true),
      };
    }
    it("reads a named session of the call's project and no other", async () => {
      const f = await room({ bytes: png, mimeType: "image/png" });
      expect(await f.list({ sessionId: "caller" })).toMatchObject({ total: 3 });
      expect(await f.read({ id: f.id })).toMatchObject({
        mimeType: "text/plain",
        nextOffset: null,
      });
      await expect(f.list({})).rejects.toThrow("sessionId");
      await expect(f.read({ id: f.foreignId })).rejects.toThrow("not found");
      f.session.projectId = "other";
      await expect(f.read()).rejects.toThrow("another project");
    });
    it("hands a picture over whole, with the type its bytes have", async () => {
      const f = await room({ bytes: png, mimeType: "image/jpeg" });
      const shown = (await f.read()) as { data: string };
      expect(shown).toMatchObject({ mimeType: "image/png", size: png.length });
      expect(Buffer.from(shown.data, "base64").equals(png)).toBe(true);
      // The turn takes the picture out of the result, so no history or saved state holds it.
      const { value, image } = splitToolResult(shown, "attachments.read");
      expect(image).toBe(shown.data);
      expect(JSON.stringify(value)).not.toContain(shown.data.slice(0, 100));
    });
    it.each([
      ["a model that sees none", { bytes: png, mimeType: "image/png" }, false],
      ["an unsupported type", { bytes: Buffer.from("GIF89a....."), mimeType: "image/gif" }, true],
      ["a false picture", { bytes: Buffer.from("not a picture"), mimeType: "image/png" }, true],
    ])("never hands part of a picture to %s", async (_name, image, seesImages) => {
      const f = await room(image);
      const result = await f.read({}, seesImages);
      expect(result).toMatchObject({ name: "photo", image: "not available" });
      expect(result).not.toHaveProperty("data");
    });
    it("refuses a picture above the preview size before reading it", async () => {
      const f = await room({ bytes: png, mimeType: "image/png", size: 5 * 1024 * 1024 });
      expect(await f.read()).toMatchObject({ image: "not available", size: 5 * 1024 * 1024 });
    });
  });

  it("does not advertise missing host attachment bytes as readable", async () => {
    const { call, store, id } = await setup();
    unlinkSync(attachmentPath(store, id));
    const list = (await call("attachments.list")) as { items: { readable: boolean }[] };
    expect(list.items).toHaveLength(3);
    expect(list.items.every((item) => !item.readable)).toBe(true);
  });
  it("returns only aggregate allowlisted host limits and public shell metadata", async () => {
    const { call } = await setup();
    expect(await call("host.limits.status")).toEqual({
      scope: "host-scheduler",
      maxRunningTasks: 2,
      dailyAgentMinutes: 60,
      usedMinutes: 30,
      limitReached: false,
    });
    expect(await call("shell.profiles")).toEqual({
      profiles: [{ id: "shell", name: "Shell", kind: "bash" }],
      defaultId: "shell",
      chosenId: "shell",
    });
  });

  it("lists only transcript metadata and never emits raw paths, annotations or inline bytes", async () => {
    const { call } = await setup();
    const list = await call("attachments.list", { limit: 1 });
    expect(list).toMatchObject({
      total: 3,
      nextOffset: 1,
      items: [{ name: "upload.txt", readable: true }],
    });
    expect(JSON.stringify(list)).not.toContain("private");
    expect(await call("attachments.list", { offset: 2 })).toMatchObject({
      items: [{ id: "local-ref", readable: false }],
    });
  });

  it("probes host storage only for the attachments on the returned page", async () => {
    const { call } = await setup();
    vi.mocked(stat).mockClear();
    const page = (await call("attachments.list", { limit: 1 })) as {
      items: { readable: boolean }[];
      total: number;
    };
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.readable).toBe(true);
    expect(stat).toHaveBeenCalledTimes(1);
    vi.mocked(stat).mockClear();
    await call("attachments.list", { offset: 2 });
    expect(stat).toHaveBeenCalledTimes(0);
  });

  it("reuses accepted-session attachment reads with bounded exact byte pagination", async () => {
    const { call, id, bytes } = await setup();
    const first = (await call("attachments.read", { id, maxBytes: 6 })) as {
      data: string;
      nextOffset: number;
    };
    expect(Buffer.from(first.data, "base64")).toEqual(bytes.subarray(0, 6));
    expect(first.nextOffset).toBe(6);
    const last = await call("attachments.read", { id, offset: 24, maxBytes: 6 });
    expect(last).toMatchObject({
      data: bytes.subarray(24).toString("base64"),
      nextOffset: null,
      size: bytes.length,
    });
    expect(await call("attachments.read", { id: "generated", maxBytes: 3 })).toMatchObject({
      data: bytes.subarray(0, 3).toString("base64"),
    });
  });

  it("rejects other-session IDs, session/path overrides, project mismatch and revoked authority", async () => {
    const { call, id, foreignId, session, revoke, limits } = await setup();
    await expect(call("attachments.read", { id: foreignId })).rejects.toThrow("not found");
    await expect(call("attachments.read", { id, sessionId: "other" })).rejects.toThrow("protected");
    await expect(call("attachments.read", { id, path: "C:\\private" })).rejects.toThrow(
      "protected",
    );
    session.projectId = "other";
    await expect(call("attachments.list")).rejects.toThrow("another project");
    revoke();
    await expect(call("host.limits.status")).rejects.toThrow("revoked");
    expect(limits.state).not.toHaveBeenCalled();
  });

  it("rechecks authority after asynchronous attachment reads", async () => {
    const { store, principal } = await setup();
    let authorized = true;
    const read = vi.fn(async () => {
      authorized = false;
      return { data: "YWJj", offset: 3, size: 3 };
    });
    const tools = new ConversationRuntimeReadTools(store, { state: vi.fn() }, undefined, read);
    await expect(
      tools.call("attachments.read", { id: "attachment" }, principal, () => authorized),
    ).rejects.toThrow("revoked");
  });
});

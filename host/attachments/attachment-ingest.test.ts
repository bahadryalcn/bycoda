import { afterEach, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { attachmentPath, collectAttachmentGarbage, readAttachmentChunk } from "./attachments";
import { ingestRecordedAttachments } from "./attachment-ingest";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "attachment-ingest-"));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  // The desktop's temp folder that the OS may clean.
  const outside = join(directory, "Temp", "bycoda-attachments");
  mkdirSync(outside, { recursive: true });
  return { directory, store, outside };
}

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

it("copies a recorded desktop file into the store so it outlives the recorded path", async () => {
  const { store, outside } = fixture();
  const path = join(outside, "1-2-image.png");
  writeFileSync(path, "pixels");
  const file = { id: ID, name: "image.png", kind: "image", mimeType: "image/png", size: 6, path };
  expect(await ingestRecordedAttachments(store, [{ attachments: [file] }])).toEqual([ID]);
  expect(readFileSync(attachmentPath(store, ID), "utf8")).toBe("pixels");
  rmSync(path);
  const sessionFor = async () =>
    ({ session: { blocks: [{ attachments: [file] }] } }) as unknown as Awaited<
      ReturnType<HostStore["session"]>
    >;
  const chunk = await readAttachmentChunk(store, { sessionId: "s", id: ID, offset: 0 }, sessionFor);
  expect(Buffer.from(chunk.data, "base64").toString()).toBe("pixels");
  // Already held: nothing is copied again.
  writeFileSync(path, "pixels");
  expect(await ingestRecordedAttachments(store, [{ attachments: [file] }])).toEqual([]);
});

it("leaves a changed, missing, foreign-ID or store-held file alone", async () => {
  const { store, outside } = fixture();
  const changed = join(outside, "changed.png");
  writeFileSync(changed, "longer than recorded");
  const blocks = [
    {
      attachments: [
        { id: ID, size: 6, path: changed },
        { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", size: 6, path: join(outside, "gone.png") },
        { id: "not-a-uuid", size: 20, path: changed },
        { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", size: 20, path: "relative.png" },
        {
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          size: 3,
          path: attachmentPath(store, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
        },
      ],
    },
  ];
  expect(await ingestRecordedAttachments(store, blocks)).toEqual([]);
  expect(existsSync(store.attachmentDir) ? readdirSync(store.attachmentDir) : []).toEqual([]);
});

it("copies on the first read from a recorded path", async () => {
  const { store, outside } = fixture();
  const path = join(outside, "picked.txt");
  writeFileSync(path, "abc");
  const file = { id: ID, name: "picked.txt", kind: "file", mimeType: "text/plain", size: 3, path };
  const sessionFor = async () =>
    ({ session: { blocks: [{ attachments: [file] }] } }) as unknown as Awaited<
      ReturnType<HostStore["session"]>
    >;
  await readAttachmentChunk(store, { sessionId: "s", id: ID, offset: 0 }, sessionFor);
  await vi.waitFor(() => expect(readFileSync(attachmentPath(store, ID), "utf8")).toBe("abc"));
});

it("keeps an ingested copy through collection while a session names it", async () => {
  const { directory, store, outside } = fixture();
  const path = join(outside, "1-2-image.png");
  writeFileSync(path, "pixels");
  const project = join(directory, "project");
  mkdirSync(project);
  const { id: projectId } = await store.addProject(project, "project");
  const file = {
    id: ID,
    name: "image.png",
    kind: "image" as const,
    mimeType: "image/png",
    size: 6,
    path,
  };
  await store.save(
    {
      session: {
        id: "imported",
        harness: "codex",
        model: "codex:test",
        modelSettings: {},
        runtimeMode: "supervised",
        title: "Imported",
        cwd: project,
        blocks: [{ id: "u1", role: "user", text: "look", attachments: [file] }],
      },
      projectId,
      revision: 1,
      status: "idle",
      updatedAt: 1,
    },
    { type: "seed" },
  );
  expect(await ingestRecordedAttachments(store, [{ attachments: [file] }])).toEqual([ID]);
  const future = Date.now() + 30 * 24 * 60 * 60 * 1000;
  // Even named as a candidate, the session reference keeps it.
  expect(
    await collectAttachmentGarbage(store, () => new Set(), future, undefined, new Set([ID])),
  ).toEqual([]);
  expect(await collectAttachmentGarbage(store, () => new Set(), future)).toEqual([]);
  expect(readFileSync(attachmentPath(store, ID), "utf8")).toBe("pixels");
});

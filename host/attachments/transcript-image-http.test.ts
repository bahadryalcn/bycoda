import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  readAttachmentChunk,
  resolveReferencedFileForStream,
  resolveSessionAttachmentForStream,
} from "./attachments";
import { createTranscriptImageHandler, TranscriptImageGrants } from "./transcript-image-http";
import { HostStore } from "../store";

const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);
const PRINCIPAL_A = createHash("sha256").update(TOKEN_A).digest("hex");
const PRINCIPAL_B = createHash("sha256").update(TOKEN_B).digest("hex");

function pngBytes(extraBytes = 0): Buffer {
  const header = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  if (extraBytes <= 0) return header;
  const payload = Buffer.alloc(extraBytes);
  for (let index = 0; index < extraBytes; index++) payload[index] = (index * 31) & 0xff;
  return Buffer.concat([header, payload]);
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function startFixture(options?: {
  proofOk?: () => boolean;
  revoked?: () => boolean;
  sessionBlocks?: () => Array<{ text?: string }>;
  projectFile?: (path: string, principalId: string) => Promise<{ version: string }>;
}) {
  const directory = mkdtempSync(join(tmpdir(), "transcript-image-http-"));
  const store = new HostStore(join(directory, "host.db"));
  const grants = new TranscriptImageGrants();
  const imagePath = join(directory, "chart.png");
  const initial = pngBytes(140 * 1024); // > 2 stream chunks
  writeFileSync(imagePath, initial);

  let blocks: Array<{ text?: string }> = [{ text: `Rendered ${imagePath}` }];
  const sessionView = async (sessionId: string): Promise<HostSession> => {
    if (sessionId !== "s1") throw new Error("Session not found");
    return {
      session: {
        blocks: options?.sessionBlocks ? options.sessionBlocks() : blocks,
      },
    } as unknown as HostSession;
  };
  const authenticate = async (token: string) => {
    if (options?.revoked?.()) return null;
    if (token === TOKEN_A) return PRINCIPAL_A;
    if (token === TOKEN_B) return PRINCIPAL_B;
    return null;
  };
  const handler = createTranscriptImageHandler({
    grants,
    authenticate,
    sessionFor: async (sessionId) => await sessionView(sessionId),
    proof: async () =>
      options?.proofOk && !options.proofOk()
        ? { ok: false, reason: "invalid-proof" }
        : { ok: true },
    projectFile: options?.projectFile,
  });
  const server: Server = createServer((req, res) => {
    void handler(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  cleanups.push(async () => {
    grants.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const inspect = async (token = TOKEN_A) => {
    const principalId = createHash("sha256").update(token).digest("hex");
    return (await readAttachmentChunk(
      store,
      { sessionId: "s1", path: imagePath, offset: 0, imagePreview: true },
      sessionView,
      (info) => grants.issue({ ...info, principalId }),
    )) as {
      size: number;
      version: string;
      mimeType: string;
      offset: number;
      data: string;
      streamPath?: string;
    };
  };

  return {
    baseUrl,
    store,
    sessionView,
    imagePath,
    initial,
    grants,
    inspect,
    setBlocks: (next: Array<{ text?: string }>) => {
      blocks = next;
    },
  };
}

describe("transcript image binary HTTP streaming", () => {
  it("issues a grant on inspect and streams exact multi-chunk binary bytes with security headers", async () => {
    const f = await startFixture();
    const meta = await f.inspect();
    expect(meta.mimeType).toBe("image/png");
    expect(meta.size).toBe(f.initial.length);
    expect(meta.streamPath).toMatch(/^\/transcript-image\/[A-Za-z0-9_-]{32,128}$/);

    const head = await fetch(`${f.baseUrl}${meta.streamPath}`, {
      method: "HEAD",
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("image/png");
    expect(head.headers.get("content-length")).toBe(String(f.initial.length));
    expect(head.headers.get("cache-control")).toBe("private, no-store");
    expect(head.headers.get("x-content-type-options")).toBe("nosniff");
    expect(head.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(head.headers.get("referrer-policy")).toBe("no-referrer");
    const etag = head.headers.get("etag");
    expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    const notModified = await fetch(`${f.baseUrl}${meta.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}`, "If-None-Match": etag! },
    });
    expect(notModified.status).toBe(304);

    const response = await fetch(`${f.baseUrl}${meta.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(response.status).toBe(200);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(f.initial)).toBe(true);
  });

  it("enforces principal binding, origin rejection, DPoP proof and revocation", async () => {
    let proofOk = true;
    let revoked = false;
    const f = await startFixture({
      proofOk: () => proofOk,
      revoked: () => revoked,
    });
    const meta = await f.inspect(TOKEN_A);
    const url = `${f.baseUrl}${meta.streamPath}`;

    // Wrong principal cannot read another device's grant.
    const wrongPrincipal = await fetch(url, {
      headers: { Authorization: `Bearer ${TOKEN_B}` },
    });
    expect(wrongPrincipal.status).toBe(404);

    // Browser Origin is rejected.
    const withOrigin = await fetch(url, {
      headers: { Authorization: `Bearer ${TOKEN_A}`, Origin: "https://evil.example" },
    });
    expect(withOrigin.status).toBe(403);

    // Query parameters and non-GET/HEAD methods are rejected.
    const withQuery = await fetch(`${url}?download=1`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(withQuery.status).toBe(400);
    const post = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(post.status).toBe(403);

    // Failed DPoP proof returns 401.
    proofOk = false;
    const badProof = await fetch(url, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(badProof.status).toBe(401);
    proofOk = true;

    // Revoked device returns 401.
    revoked = true;
    const revokedRes = await fetch(url, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(revokedRes.status).toBe(401);
  });

  it("rechecks transcript membership at disclosure time and rejects mutated files with 409", async () => {
    const f = await startFixture();
    const first = await f.inspect();

    // Removing the path from the transcript immediately invalidates the grant.
    f.setBlocks([{ text: "No images here anymore" }]);
    const rewound = await fetch(`${f.baseUrl}${first.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(rewound.status).toBe(404);

    // Restore transcript reference, re-issue grant, then mutate the file on disk.
    f.setBlocks([{ text: `Rendered ${f.imagePath}` }]);
    const second = await f.inspect();
    writeFileSync(f.imagePath, pngBytes(1024));
    const mutated = await fetch(`${f.baseUrl}${second.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(mutated.status).toBe(409);
  });

  it("deduplicates identical grants and evicts the oldest entry at capacity", () => {
    let clock = 1_000;
    const grants = new TranscriptImageGrants({ now: () => clock, ttlMs: 10_000, maxGrants: 2 });
    cleanups.push(() => grants.close());

    const base = {
      principalId: PRINCIPAL_A,
      sessionId: "s1",
      rawPath: "/tmp/a.png",
      resolvedPath: "/tmp/a.png",
      version: "v1",
      size: 16,
      mimeType: "image/png",
    };
    const first = grants.issue(base)!;
    clock += 100;
    const same = grants.issue(base)!;
    expect(same.grantId).toBe(first.grantId);

    clock += 100;
    const second = grants.issue({ ...base, rawPath: "/tmp/b.png", resolvedPath: "/tmp/b.png" })!;
    clock += 100;
    const third = grants.issue({ ...base, rawPath: "/tmp/c.png", resolvedPath: "/tmp/c.png" })!;

    expect(grants.lookup(PRINCIPAL_A, first.grantId)).toBeUndefined();
    expect(grants.lookup(PRINCIPAL_A, second.grantId)).toBeDefined();
    expect(grants.lookup(PRINCIPAL_A, third.grantId)).toBeDefined();

    grants.invalidateSession("s1");
    expect(grants.lookup(PRINCIPAL_A, second.grantId)).toBeUndefined();
    expect(grants.lookup(PRINCIPAL_A, third.grantId)).toBeUndefined();
  });

  it("streams id-based session attachments (image and binary octet-stream) and rechecks session membership", async () => {
    const f = await startFixture();
    const attId = "11111111-1111-4111-8111-111111111111";
    const pdfPath = join(join(f.imagePath, ".."), "report.pdf");
    const pdfBytes = Buffer.from("%PDF-1.7 binary fixture payload");
    writeFileSync(pdfPath, pdfBytes);

    f.setBlocks([
      {
        attachments: [
          {
            id: attId,
            name: "chart.png",
            mimeType: "image/png",
            kind: "image",
            size: f.initial.length,
            path: f.imagePath,
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            name: "report.pdf",
            mimeType: "application/pdf",
            kind: "file",
            size: pdfBytes.length,
            path: pdfPath,
          },
        ],
      } as unknown as { text?: string },
    ]);

    const directory = join(f.imagePath, "..");
    const tempStore = new HostStore(join(directory, "att-stream.db"));
    cleanups.push(async () => await tempStore.close());
    const sessionFor = async (sessionId: string) => {
      if (sessionId !== "s1") throw new Error("Session not found");
      return {
        session: {
          blocks: [
            {
              attachments: [
                {
                  id: attId,
                  name: "chart.png",
                  mimeType: "image/png",
                  kind: "image",
                  size: f.initial.length,
                  path: f.imagePath,
                },
                {
                  id: "22222222-2222-4222-8222-222222222222",
                  name: "report.pdf",
                  mimeType: "application/pdf",
                  kind: "file",
                  size: pdfBytes.length,
                  path: pdfPath,
                },
              ],
            },
          ],
        },
      } as unknown as HostSession;
    };

    const imgInfo = (await resolveSessionAttachmentForStream(
      tempStore,
      { sessionId: "s1", id: attId },
      sessionFor,
    ))!;
    expect(imgInfo.mimeType).toBe("image/png");
    const imgGrant = f.grants.issue({ kind: "attachment", principalId: PRINCIPAL_A, ...imgInfo })!;

    const imgRes = await fetch(`${f.baseUrl}${imgGrant.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await imgRes.arrayBuffer()).equals(f.initial)).toBe(true);

    const pdfInfo = (await resolveSessionAttachmentForStream(
      tempStore,
      { sessionId: "s1", id: "22222222-2222-4222-8222-222222222222" },
      sessionFor,
    ))!;
    expect(pdfInfo.mimeType).toBe("application/octet-stream");
    const pdfGrant = f.grants.issue({ kind: "attachment", principalId: PRINCIPAL_A, ...pdfInfo })!;

    const pdfRes = await fetch(`${f.baseUrl}${pdfGrant.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(Buffer.from(await pdfRes.arrayBuffer()).equals(pdfBytes)).toBe(true);

    // Removing the attachment from session blocks immediately revokes access.
    f.setBlocks([{ text: "cleared" }]);
    const revokedRes = await fetch(`${f.baseUrl}${imgGrant.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(revokedRes.status).toBe(404);
  });

  it("streams a video the conversation names as raw bytes until the conversation stops naming it", async () => {
    const f = await startFixture();
    const path = join(f.imagePath, "..", "clip.mp4");
    const bytes = Buffer.alloc(24 * 1024 * 1024, 7);
    writeFileSync(path, bytes);
    const resolveClip = () =>
      resolveReferencedFileForStream(f.store, { sessionId: "s1", path }, f.sessionView);
    await expect(resolveClip()).rejects.toThrow();

    f.setBlocks([{ text: `Saved ${path}` }]);
    const info = await resolveClip();
    const grant = f.grants.issue({
      kind: "file",
      principalId: PRINCIPAL_A,
      mimeType: "application/octet-stream",
      ...info,
    })!;
    const read = (token = TOKEN_A) =>
      fetch(`${f.baseUrl}${grant.streamPath}`, { headers: { Authorization: `Bearer ${token}` } });
    const reply = await read();
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toBe("application/octet-stream");
    expect(Buffer.from(await reply.arrayBuffer()).equals(bytes)).toBe(true);
    expect((await read(TOKEN_B)).status).toBe(404);

    f.setBlocks([{ text: "cleared" }]);
    expect((await read()).status).toBe(404);
  });

  it("streams a project file only while this device may read that same file", async () => {
    let refuse = false;
    let version = "";
    const asked: string[][] = [];
    const f = await startFixture({
      projectFile: async (path, principalId) => {
        asked.push([path, principalId]);
        if (refuse) throw new Error("Path is outside this machine’s projects");
        return { version };
      },
    });
    f.setBlocks([{ text: `Saved ${f.imagePath}` }]);
    const file = await resolveReferencedFileForStream(
      f.store,
      { sessionId: "s1", path: f.imagePath },
      f.sessionView,
    );
    const issue = () =>
      f.grants.issue({
        kind: "project",
        principalId: PRINCIPAL_A,
        sessionId: "",
        rawPath: f.imagePath,
        resolvedPath: file.resolvedPath,
        version: file.version,
        size: file.size,
        mimeType: "application/octet-stream",
      })!;
    const read = async () =>
      await fetch(`${f.baseUrl}${issue().streamPath}`, {
        headers: { Authorization: `Bearer ${TOKEN_A}` },
      });
    version = file.version;
    const reply = await read();
    expect(reply.status).toBe(200);
    expect(Buffer.from(await reply.arrayBuffer()).equals(f.initial)).toBe(true);
    expect(asked).toEqual([[f.imagePath, PRINCIPAL_A]]);

    version = "another-file";
    expect((await read()).status).toBe(409);
    refuse = true;
    expect((await read()).status).toBe(404);
  });

  it("stops a long stream when the device is revoked while it runs", async () => {
    let revoked = false;
    const f = await startFixture({ revoked: () => revoked });
    const path = join(f.imagePath, "..", "long.mp4");
    const size = 160 * 1024 * 1024;
    writeFileSync(path, "");
    truncateSync(path, size);
    f.setBlocks([{ text: `Saved ${path}` }]);
    const info = await resolveReferencedFileForStream(
      f.store,
      { sessionId: "s1", path },
      f.sessionView,
    );
    const grant = f.grants.issue({
      kind: "file",
      principalId: PRINCIPAL_A,
      mimeType: "application/octet-stream",
      ...info,
    })!;
    const reply = await fetch(`${f.baseUrl}${grant.streamPath}`, {
      headers: { Authorization: `Bearer ${TOKEN_A}` },
    });
    expect(reply.status).toBe(200);
    const reader = reply.body!.getReader();
    let received = (await reader.read()).value!.length;
    revoked = true;
    await expect(
      (async () => {
        for (;;) {
          const part = await reader.read();
          if (part.done) return;
          received += part.value.length;
        }
      })(),
    ).rejects.toThrow();
    expect(received).toBeLessThan(size / 2);
  });
});

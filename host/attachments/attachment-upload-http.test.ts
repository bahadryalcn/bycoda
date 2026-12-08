import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostStore } from "../store";
import { attachmentPath, MAX_REMOTE_ATTACHMENT_BYTES } from "./attachments";
import { AttachmentUploadGrants, createAttachmentUploadHandler } from "./attachment-upload-http";

const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);
const PRINCIPAL_A = createHash("sha256").update(TOKEN_A).digest("hex");
const PRINCIPAL_B = createHash("sha256").update(TOKEN_B).digest("hex");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function startFixture(options?: { proofOk?: () => boolean; revoked?: () => boolean }) {
  const directory = mkdtempSync(join(tmpdir(), "attachment-upload-http-"));
  const store = new HostStore(join(directory, "host.db"));
  const grants = new AttachmentUploadGrants();
  const uploadedOffsets: number[] = [];
  let disarmed = false;

  const authenticate = async (token: string) => {
    if (options?.revoked?.()) return null;
    if (token === TOKEN_A) return PRINCIPAL_A;
    if (token === TOKEN_B) return PRINCIPAL_B;
    return null;
  };
  const handler = createAttachmentUploadHandler({
    grants,
    store,
    authenticate,
    proof: async () =>
      options?.proofOk && !options.proofOk()
        ? { ok: false, reason: "invalid-proof" }
        : { ok: true },
    attachmentOwnership: {
      touch: async () => {},
      uploaded: async (_params, offset) => {
        uploadedOffsets.push(offset);
      },
    },
  });

  const server: Server = createServer((req, res) => {
    void handler(req, res, () => {
      disarmed = true;
    }).then((handled) => {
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

  return {
    baseUrl,
    store,
    grants,
    uploadedOffsets,
    wasDisarmed: () => disarmed,
  };
}

describe("binary attachment HTTP upload", () => {
  it("streams raw binary bytes to disk and enforces single-use grants", async () => {
    const f = await startFixture();
    const id = randomUUID();
    const payload = Buffer.alloc(180 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 19 + 7) & 0xff;

    const issued = f.grants.issue({
      principalId: PRINCIPAL_A,
      attachmentId: id,
      size: payload.length,
      ownershipParams: { id, size: payload.length },
    })!;
    expect(issued.uploadPath).toMatch(/^\/attachment-upload\/[A-Za-z0-9_-]{32,128}$/);

    const response = await fetch(`${f.baseUrl}${issued.uploadPath}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ offset: payload.length });
    expect(f.wasDisarmed()).toBe(true);
    expect(f.uploadedOffsets).toEqual([payload.length]);
    expect(readFileSync(attachmentPath(f.store, id)).equals(payload)).toBe(true);

    // Replaying the same single-use grant fails with 404.
    const replay = await fetch(`${f.baseUrl}${issued.uploadPath}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(replay.status).toBe(404);
  });

  it("enforces principal binding, DPoP proof, origin, content-type, size match, and revocation", async () => {
    let proofOk = true;
    let revoked = false;
    const f = await startFixture({
      proofOk: () => proofOk,
      revoked: () => revoked,
    });
    const id = randomUUID();
    const payload = Buffer.from("hello binary world");
    const issued = f.grants.issue({
      principalId: PRINCIPAL_A,
      attachmentId: id,
      size: payload.length,
      ownershipParams: { id, size: payload.length },
    })!;
    const url = `${f.baseUrl}${issued.uploadPath}`;

    // Wrong principal gets 404 without consuming the grant.
    const wrongPrincipal = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_B}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(wrongPrincipal.status).toBe(404);

    // Browser Origin is rejected.
    const withOrigin = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        Origin: "https://evil.example",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(withOrigin.status).toBe(403);

    // Wrong Content-Type is rejected.
    const wrongMime = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/json",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(wrongMime.status).toBe(415);

    // Content-Length mismatch does not consume grant and returns 400.
    const wrongSize = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": "3",
      },
      body: Buffer.from("abc"),
    });
    expect(wrongSize.status).toBe(400);

    // Failed DPoP proof returns 401.
    proofOk = false;
    const badProof = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(badProof.status).toBe(401);
    proofOk = true;

    // Revoked device returns 401.
    revoked = true;
    const revokedRes = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(revokedRes.status).toBe(401);
    revoked = false;

    // Grant was not consumed by failed checks, so valid upload still succeeds.
    const ok = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(ok.status).toBe(200);
    expect(readFileSync(attachmentPath(f.store, id)).equals(payload)).toBe(true);
  });

  it("verifies retry byte integrity against existing partial or complete files", async () => {
    const f = await startFixture();
    const id = randomUUID();
    const payload = Buffer.from("0123456789abcdef");
    mkdirSync(f.store.attachmentDir, { recursive: true });
    writeFileSync(attachmentPath(f.store, id), payload.subarray(0, 6));

    // Retry with mismatched prefix fails with 409 and preserves existing bytes.
    const badGrant = f.grants.issue({
      principalId: PRINCIPAL_A,
      attachmentId: id,
      size: payload.length,
      ownershipParams: { id, size: payload.length },
    })!;
    const mismatch = await fetch(`${f.baseUrl}${badGrant.uploadPath}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: Buffer.from("XXXXXX6789abcdef"),
    });
    expect(mismatch.status).toBe(409);

    // Retry with matching prefix completes atomically.
    const goodGrant = f.grants.issue({
      principalId: PRINCIPAL_A,
      attachmentId: id,
      size: payload.length,
      ownershipParams: { id, size: payload.length },
    })!;
    const ok = await fetch(`${f.baseUrl}${goodGrant.uploadPath}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN_A}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
    expect(ok.status).toBe(200);
    expect(readFileSync(attachmentPath(f.store, id)).equals(payload)).toBe(true);
  });

  it("rejects issuing grants above MAX_REMOTE_ATTACHMENT_BYTES", () => {
    const grants = new AttachmentUploadGrants();
    cleanups.push(() => grants.close());
    expect(
      grants.issue({
        principalId: PRINCIPAL_A,
        attachmentId: randomUUID(),
        size: MAX_REMOTE_ATTACHMENT_BYTES + 1,
        ownershipParams: {},
      }),
    ).toBeUndefined();
  });
});

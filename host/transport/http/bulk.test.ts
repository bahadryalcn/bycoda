import { normalizeJsonWire, readNormalizedJsonWire } from "../normalized-wire";
import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createServer, get, type IncomingHttpHeaders } from "node:http";
import { gunzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { BulkDescriptorSchema, type JsonValue } from "../../../src/shared/model/host-contracts";
import { createHostBulkHandler, HostBulkTransfers } from "./bulk";

const pools: HostBulkTransfers[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const pool of pools.splice(0)) pool.close();
});
function fixture(options: ConstructorParameters<typeof HostBulkTransfers>[0]["limits"] = {}) {
  let now = 1000;
  const pool = new HostBulkTransfers({
    environmentId: "environment",
    now: () => now,
    limits: { chunkBytes: 16, ...options },
  });
  pools.push(pool);
  const retain = (principal: string, resource: string, value: JsonValue) => {
    const lease = pool.begin(principal, resource);
    try {
      return BulkDescriptorSchema.parse(
        (pool.encode(lease, value, 1) as Record<string, unknown>).$bulk,
      );
    } finally {
      pool.release(lease);
    }
  };
  return {
    pool,
    retain,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("reconstructs immutable UTF-8 JSON through exact bounded chunks and a content hash", () => {
  const { pool, retain } = fixture();
  const value = { text: "Türkçe 🙂".repeat(40) };
  const descriptor = retain("owner", "session:s", value);
  const chunks = [];
  for (let offset = 0; offset < descriptor.totalBytes; offset += descriptor.chunkBytes) {
    const chunk = pool.chunk("owner", descriptor.transferId, offset);
    expect(chunk.length).toBeLessThanOrEqual(descriptor.chunkBytes);
    chunks.push(chunk);
  }
  const result = Buffer.concat(chunks);
  expect(JSON.parse(result.toString())).toEqual(value);
  expect(createHash("sha256").update(result).digest("hex")).toBe(descriptor.sha256);
  pool.chunk("owner", descriptor.transferId, 0).fill(0);
  expect(pool.chunk("owner", descriptor.transferId, 0).toString()).toContain("text");
});

it("keeps every transfer of a phone that opens all its project lists at once", () => {
  const { pool, retain, advance } = fixture();
  // Thirty-two project streams plus a chat and its reads; the phone downloads two at a time.
  const waiting = Array.from({ length: 40 }, (_, index) => {
    advance(1);
    return retain("phone", `project:p${index}`, { text: `${index}`.repeat(40) });
  });
  for (const descriptor of waiting)
    expect(pool.chunk("phone", descriptor.transferId, 0).length).toBeGreaterThan(0);
});

it("renews a transfer that is handed out again and reports one that is gone", () => {
  const { pool, retain, advance } = fixture({ maxTransfers: 2, ttlMs: 100 });
  const again = retain("owner", "one", { text: "a".repeat(20) });
  for (let offset = 0; offset < again.totalBytes; offset += again.chunkBytes)
    pool.chunk("owner", again.transferId, offset);
  advance(90);
  const other = retain("owner", "two", { text: "b".repeat(20) });
  advance(1);
  expect(pool.renew(again.transferId)).toBe(true);
  advance(50);
  // Neither its first idle window nor its finished first download takes it from the new reader.
  retain("owner", "three", { text: "c".repeat(20) });
  expect(pool.chunk("owner", again.transferId, 0).length).toBeGreaterThan(0);
  expect(pool.renew(other.transferId)).toBe(false);
  advance(200);
  expect(pool.renew(again.transferId)).toBe(false);
});

it("evicts a downloaded transfer before one that is still waiting for its reader", () => {
  const { pool, retain, advance } = fixture({ maxTransfers: 2 });
  const waiting = retain("owner", "one", { text: "a".repeat(20) });
  advance(1);
  const downloaded = retain("owner", "two", { text: "b".repeat(20) });
  for (let offset = 0; offset < downloaded.totalBytes; offset += downloaded.chunkBytes)
    pool.chunk("owner", downloaded.transferId, offset);
  advance(1);
  retain("owner", "three", { text: "c".repeat(20) });
  expect(pool.chunk("owner", waiting.transferId, 0).length).toBeGreaterThan(0);
  expect(() => pool.chunk("owner", downloaded.transferId, 0)).toThrow("unavailable");
});

it("isolates device scope and rejects foreign/unaligned offsets without revealing content", () => {
  const { pool, retain } = fixture();
  const descriptor = retain("owner", "session:s", { text: "private".repeat(20) });
  expect(() => pool.chunk("other", descriptor.transferId, 0)).toThrow("unavailable");
  for (const offset of [-1, 1, NaN, Number.MAX_SAFE_INTEGER + 1, descriptor.totalBytes])
    expect(() => pool.chunk("owner", descriptor.transferId, offset)).toThrow();
});

it("deletion purges retained snapshots and invalidates a read lease before its late capture", () => {
  const { pool, retain } = fixture();
  const descriptor = retain("owner", "session:s", { private: "old" });
  const late = pool.begin("owner", "session:s");
  const unrelated = retain("owner", "session:t", { keep: "draft" });
  pool.invalidate("session:s");
  expect(() => pool.encode(late, { private: "late" }, 999)).toThrow("context changed");
  expect(() => pool.chunk("owner", descriptor.transferId, 0)).toThrow("unavailable");
  expect(pool.chunk("owner", unrelated.transferId, 0).length).toBeGreaterThan(0);
});

it("reuses identical scoped content, expires snapshots and bounds retained/admitted work", () => {
  const { pool, retain, advance } = fixture({ maxTransfers: 2, maxLeases: 1, ttlMs: 100 });
  const first = retain("owner", "one", { value: 1 });
  expect(retain("owner", "one", { value: 1 })).toEqual(first);
  advance(1);
  retain("owner", "two", { value: 2 });
  advance(1);
  const third = retain("owner", "three", { value: 3 });
  expect(() => pool.chunk("owner", first.transferId, 0)).toThrow("unavailable");
  const held = pool.begin("owner", "held");
  expect(() => pool.begin("owner", "overflow")).toThrow("busy");
  pool.release(held);
  advance(100);
  expect(() => pool.chunk("owner", third.transferId, 0)).toThrow("unavailable");
  expect(retain("owner", "three", { value: 3 }).transferId).not.toBe(third.transferId);
});

it("keeps a transfer alive past its first deadline while chunks are read, within the hard cap", () => {
  const { pool, retain, advance } = fixture({ ttlMs: 100, maxLifetimeMs: 250 });
  const descriptor = retain("owner", "one", { text: "a".repeat(60) });
  expect(descriptor.expiresAt).toBe(1250);
  expect(descriptor.totalBytes).toBeGreaterThan(descriptor.chunkBytes * 4);
  // A client checking the descriptor before every read can keep reading past the initial idle window.
  for (let index = 0; index < 4; index++) {
    advance(60);
    expect(1060 + index * 60).toBeLessThan(descriptor.expiresAt);
    expect(
      pool.chunk("owner", descriptor.transferId, index * descriptor.chunkBytes).length,
    ).toBeGreaterThan(0);
  }
  // At the advertised hard deadline, the last read is still within the idle window.
  advance(10);
  expect(() => pool.chunk("owner", descriptor.transferId, 4 * descriptor.chunkBytes)).toThrow(
    "unavailable",
  );
});

it("reclaims an abandoned transfer and ignores unauthorized reads when sliding expiry", () => {
  const { pool, retain, advance } = fixture({ ttlMs: 100, maxLifetimeMs: 10_000 });
  const descriptor = retain("owner", "one", { text: "a".repeat(60) });
  advance(90);
  expect(() => pool.chunk("other", descriptor.transferId, 0)).toThrow("unavailable");
  advance(20);
  expect(() => pool.chunk("owner", descriptor.transferId, 0)).toThrow("unavailable");
  const second = retain("owner", "two", { text: "b".repeat(60) });
  pool.chunk("owner", second.transferId, 0);
  advance(100);
  expect(() => pool.chunk("owner", second.transferId, second.chunkBytes)).toThrow("unavailable");
});

it("never evicts a transfer that is still being downloaded and caps the overflow", () => {
  const { pool, retain, advance } = fixture({ maxTransfers: 1, ttlMs: 100_000 });
  const first = retain("owner", "one", { text: "a".repeat(60) });
  expect(first.totalBytes).toBeGreaterThan(first.chunkBytes);
  pool.chunk("owner", first.transferId, 0);
  advance(1);
  const second = retain("owner", "two", { text: "b".repeat(60) });
  expect(pool.chunk("owner", first.transferId, first.chunkBytes).length).toBeGreaterThan(0);
  expect(pool.chunk("owner", second.transferId, 0).length).toBeGreaterThan(0);
  // A third pinned transfer reaches twice the slot count.
  expect(() => retain("owner", "three", { text: "c".repeat(60) })).toThrow("capacity is busy");
  // A finished download frees its slot.
  for (let offset = 0; offset < first.totalBytes; offset += first.chunkBytes)
    pool.chunk("owner", first.transferId, offset);
  retain("owner", "three", { text: "c".repeat(60) });
  expect(() => pool.chunk("owner", first.transferId, 0)).toThrow("unavailable");
});

it("fails bounded oversized content and closed/released contexts before retaining a result", () => {
  const { pool } = fixture({ maxSnapshotBytes: 32 });
  const lease = pool.begin("owner", "session");
  expect(() => pool.encode(lease, "x".repeat(100), 1)).toThrow("budget");
  pool.release(lease);
  expect(() => pool.encode(lease, { small: true }, 100)).toThrow("context changed");
  pool.close();
  expect(() => pool.begin("owner", "session")).toThrow("unavailable");
});

it("protects real HTTP chunk reads against Origin, scope replacement, expiry and revoke races", async () => {
  const { pool, retain } = fixture();
  const descriptor = retain("owner", "session", { text: "private-data".repeat(20) });
  const token = "A".repeat(43);
  let authCalls = 0;
  let revokeAt = Infinity;
  const handler = createHostBulkHandler({
    transfers: pool,
    authenticate: async (value) => {
      authCalls++;
      return value === token && authCalls < revokeAt ? "owner" : null;
    },
  });
  const server = createServer((request, response) => {
    void handler(request, response).then((handled) => {
      if (!handled) response.writeHead(404).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ws-bulk/${descriptor.transferId}?offset=0`;
  const headers = { Authorization: `Bearer ${token}` };
  expect((await fetch(url)).status).toBe(401);
  expect(
    (await fetch(url, { headers: { ...headers, Origin: "https://other.invalid" } })).status,
  ).toBe(403);
  expect((await fetch(`${url}&offset=1`, { headers })).status).toBe(400);
  const good = await fetch(url, { headers });
  expect(good.status).toBe(200);
  expect(good.headers.get("cache-control")).toBe("no-store");
  expect((await good.arrayBuffer()).byteLength).toBe(descriptor.chunkBytes);
  expect(authCalls).toBe(1);
  revokeAt = authCalls + 1;
  expect((await fetch(url, { headers })).status).toBe(401);
  revokeAt = Infinity;
  pool.invalidate("session");
  expect((await fetch(url, { headers })).status).toBe(404);
});

// #1843: a client may ask for a span of whole chunks per request; one without it is unchanged.
it("serves a span of whole chunks, clamped, and one chunk without a span", async () => {
  const { pool, retain } = fixture();
  const descriptor = retain("owner", "session", { text: "private-data".repeat(20) });
  const token = "A".repeat(43);
  const handler = createHostBulkHandler({
    transfers: pool,
    authenticate: async () => "owner",
  });
  const server = createServer((request, response) => {
    void handler(request, response).then((handled) => {
      if (!handled) response.writeHead(404).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ws-bulk/${descriptor.transferId}`;
  const headers = { Authorization: `Bearer ${token}` };
  const size = async (query: string) => {
    const reply = await fetch(`${base}?${query}`, { headers });
    return reply.status === 200 ? (await reply.arrayBuffer()).byteLength : reply.status;
  };
  expect(descriptor.chunkBytes).toBe(16);
  expect(await size("offset=0")).toBe(16);
  expect(await size("offset=0&span=64")).toBe(64);
  // Rounded down to whole chunks, never below one, and cut at the end of the payload.
  expect(await size("offset=16&span=40")).toBe(32);
  expect(await size("offset=16&span=3")).toBe(16);
  const tail = Math.floor((descriptor.totalBytes - 1) / 16) * 16;
  expect(await size(`offset=${tail}&span=1048576`)).toBe(descriptor.totalBytes - tail);
  expect(await size("offset=8&span=64")).toBe(409);
  expect(await size("offset=0&span=0")).toBe(400);
  expect(await size("offset=0&span=64&span=64")).toBe(400);
});

/** One raw request, so the encoded bytes and headers stay visible. */
function rawGet(url: string, headers: Record<string, string>) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>(
    (resolve, reject) => {
      get(url, { headers }, (reply) => {
        const parts: Buffer[] = [];
        reply.on("data", (part: Buffer) => parts.push(part));
        reply.on("end", () =>
          resolve({
            status: reply.statusCode!,
            headers: reply.headers,
            body: Buffer.concat(parts),
          }),
        );
        reply.on("error", reject);
      }).on("error", reject);
    },
  );
}

it("compresses a chunk only for a client that accepts gzip and only when it gets smaller", async () => {
  const { pool, retain } = fixture({ chunkBytes: 8192 });
  const text = retain("owner", "session", { text: "private-data".repeat(2050) });
  let allowed = true;
  const handler = createHostBulkHandler({ transfers: pool, authenticate: async () => "owner" });
  const lease = pool.begin("owner", "guarded");
  pool.retainAuthority(lease, async () => allowed);
  const guarded = BulkDescriptorSchema.parse(
    (pool.encode(lease, { text: "guarded".repeat(3000) }, 1) as Record<string, unknown>).$bulk,
  );
  const server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const read = (id: string, encoding?: string, offset = 0) =>
    rawGet(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/ws-bulk/${id}?offset=${offset}&span=16384`,
      {
        Authorization: `Bearer ${"A".repeat(43)}`,
        ...(encoding ? { "Accept-Encoding": encoding } : {}),
      },
    );
  const plain = await read(text.transferId);
  expect(plain.headers["content-encoding"]).toBeUndefined();
  expect(plain.body.length).toBe(16_384);
  const packed = await read(text.transferId, "gzip, deflate, br");
  expect(packed.headers["content-encoding"]).toBe("gzip");
  expect(packed.headers["content-length"]).toBe(String(packed.body.length));
  expect(packed.body.length).toBeLessThan(2000);
  expect(gunzipSync(packed.body).equals(plain.body)).toBe(true);
  for (const refused of ["identity", "gzip;q=0", "x-gzipped", "br"])
    expect((await read(text.transferId, refused)).headers["content-encoding"]).toBeUndefined();
  // The last bytes are too few to gain anything.
  const last = Math.floor((text.totalBytes - 1) / 8192) * 8192;
  expect(text.totalBytes - last).toBeLessThan(100);
  const tail = await read(text.transferId, "gzip", last);
  expect(tail.headers["content-encoding"]).toBeUndefined();
  expect(tail.body.length).toBe(text.totalBytes - last);
  expect((await read(guarded.transferId, "gzip")).status).toBe(200);
  allowed = false;
  expect((await read(guarded.transferId, "gzip")).status).toBe(404);
});

it("refuses a chunk whose transfer was withdrawn while it was being compressed", async () => {
  const { pool, retain } = fixture({ chunkBytes: 8192 });
  const descriptor = retain("owner", "session", { text: "private-data".repeat(3000) });
  const written: Buffer[] = [];
  await expect(
    pool.writeAuthorizedChunk(
      "owner",
      descriptor.transferId,
      0,
      async () => true,
      (chunk) => written.push(chunk),
      true,
      undefined,
      async (chunk) => {
        pool.invalidate("session");
        return chunk;
      },
    ),
  ).rejects.toMatchObject({ status: 404 });
  expect(written).toEqual([]);
});

it("keeps guarded copies distinct across original authorities and blocks expiry during an awaited authorization", async () => {
  const { pool } = fixture();
  let live = true;
  const original = async () => live;
  const retain = (check: () => Promise<boolean>) => {
    const lease = pool.begin("owner", "preview");
    pool.retainAuthority(lease, check);
    try {
      return BulkDescriptorSchema.parse(
        (pool.encode(lease, { frame: "private".repeat(100) }, 1) as any).$bulk,
      );
    } finally {
      pool.release(lease);
    }
  };
  const first = retain(original);
  expect(retain(original)).toEqual(first);
  const second = retain(async () => true);
  expect(second.transferId).not.toBe(first.transferId);
  expect(() => pool.chunk("owner", first.transferId, 0)).toThrow("retained authority");
  const writes: Buffer[] = [];
  await pool.writeAuthorizedChunk(
    "owner",
    first.transferId,
    0,
    async () => true,
    (chunk) => writes.push(chunk),
  );
  expect(writes).toHaveLength(1);
  await expect(
    pool.writeAuthorizedChunk(
      "owner",
      first.transferId,
      0,
      async () => {
        await Promise.resolve();
        live = false;
        return true;
      },
      (chunk) => writes.push(chunk),
    ),
  ).rejects.toThrow("unavailable");
  expect(writes).toHaveLength(1);
  await pool.writeAuthorizedChunk(
    "owner",
    second.transferId,
    0,
    async () => true,
    (chunk) => writes.push(chunk),
  );
  expect(writes).toHaveLength(2);
});
it("checks deletion again after an original result guard awaits and before writing retained bytes", async () => {
  const { pool } = fixture(),
    lease = pool.begin("owner", "preview");
  pool.retainAuthority(lease, async () => {
    await Promise.resolve();
    pool.invalidate("preview");
    return true;
  });
  const descriptor = BulkDescriptorSchema.parse(
    (pool.encode(lease, { frame: "private".repeat(100) }, 1) as any).$bulk,
  );
  pool.release(lease);
  let written = false;
  await expect(
    pool.writeAuthorizedChunk(
      "owner",
      descriptor.transferId,
      0,
      async () => true,
      () => {
        written = true;
      },
    ),
  ).rejects.toThrow("unavailable");
  expect(written).toBe(false);
});

it("rechecks the actual fetch principal after original authority awaits and the original deadline after fetch authorization awaits", async () => {
  const { pool } = fixture(),
    lease = pool.begin("owner", "preview");
  let principal = true,
    original = true,
    phase = "principal";
  pool.retainAuthority(lease, async () => {
    await Promise.resolve();
    if (phase === "principal") principal = false;
    return original;
  });
  const descriptor = BulkDescriptorSchema.parse(
    (pool.encode(lease, { frame: "private".repeat(100) }, 1) as any).$bulk,
  );
  pool.release(lease);
  let writes = 0;
  await expect(
    pool.writeAuthorizedChunk(
      "owner",
      descriptor.transferId,
      0,
      async () => principal,
      () => {
        writes++;
      },
    ),
  ).rejects.toThrow("unavailable");
  phase = "expiry";
  principal = true;
  let calls = 0;
  await expect(
    pool.writeAuthorizedChunk(
      "owner",
      descriptor.transferId,
      0,
      async () => {
        calls++;
        await Promise.resolve();
        if (calls === 2) original = false;
        return principal;
      },
      () => {
        writes++;
      },
    ),
  ).rejects.toThrow("unavailable");
  expect(writes).toBe(0);
});

it.each(["guard", "body"])(
  "retains evicted snapshot byte and job charges through awaited %s settlement",
  async (phase) => {
    const { pool, retain } = fixture({
      maxBytes: 80,
      maxSnapshotBytes: 80,
      maxTransfers: 1,
      maxLeases: 1,
    });
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>((done) => {
        release = done;
      }),
      started = new Promise<void>((done) => {
        entered = done;
      });
    const lease = pool.begin("owner", "first");
    pool.retainAuthority(lease, async () => {
      if (phase === "guard") {
        entered();
        await held;
      }
      return true;
    });
    const descriptor = BulkDescriptorSchema.parse(
      (pool.encode(lease, { text: "x".repeat(50) }, 1) as any).$bulk,
    );
    pool.release(lease);
    const pending = pool.writeAuthorizedChunk(
      "owner",
      descriptor.transferId,
      0,
      async () => true,
      async () => {
        if (phase === "body") {
          entered();
          await held;
        }
      },
    );
    await started;
    await expect(
      pool.writeAuthorizedChunk(
        "owner",
        descriptor.transferId,
        0,
        async () => true,
        () => {},
      ),
    ).rejects.toThrow("admission is busy");
    pool.invalidate("first");
    expect(() => retain("owner", "next", { text: "y".repeat(50) })).toThrow("capacity is busy");
    release();
    if (phase === "guard") await expect(pending).rejects.toThrow("unavailable");
    else await pending; // Already admitted body settles; revocation cannot unsend it.
    expect(retain("owner", "next", { text: "y".repeat(50) }).totalBytes).toBeGreaterThan(50);
  },
);

it("retains exact normalized bytes for bulk hash/chunks and rechecks original lease", () => {
  const { pool } = fixture();
  const capture = normalizeJsonWire({ text: "雪😀".repeat(100) });
  const expected = Buffer.from(readNormalizedJsonWire(capture).serialized);
  const lease = pool.begin("device", "exact-resource");
  const value = pool.encodeNormalized(lease, capture, 1) as { $bulk: unknown };
  const descriptor = BulkDescriptorSchema.parse(value.$bulk);
  expect(descriptor.totalBytes).toBe(expected.length);
  expect(descriptor.sha256).toBe(createHash("sha256").update(expected).digest("hex"));
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < expected.length; offset += descriptor.chunkBytes)
    chunks.push(pool.chunk("device", descriptor.transferId, offset));
  expect(Buffer.concat(chunks)).toEqual(expected);
  pool.release(lease);
  expect(() => pool.encodeNormalized(lease, capture, 1)).toThrow("Transfer context changed");
});

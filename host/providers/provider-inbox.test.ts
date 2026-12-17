import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StoreDatabase } from "../store-db";
import { ProviderInboxBridge } from "./provider-inbox";
import type { RemoteInboxOperation } from "../../src/features/inbox/model/remoteInbox";
const databases: StoreDatabase[] = [];
const tempDirs: string[] = [];
const read: RemoteInboxOperation = { action: "providers" };
const write: RemoteInboxOperation = {
  action: "comment",
  item: {
    provider: "github",
    kind: "issue",
    number: 1,
    repo: "owner/repo",
    projectPath: "/project",
  },
  cwd: "/project",
  body: "A comment",
};
function setup() {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  let time = 100000;
  const bridge = new ProviderInboxBridge(db, () => time);
  return {
    db,
    bridge,
    advance: (ms: number) => {
      time += ms;
    },
    now: () => time,
  };
}
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
describe("desktop provider inbox job bridge", () => {
  it("dispatches messages once to a local desktop and keeps text out of job storage", async () => {
    const { bridge, db, now } = setup();
    const beat = { version: 1, messaging: true };
    const operation = {
      action: "message-reply",
      accountId: "acct",
      accountRevision: 1,
      threadId: "channel",
      body: "private message text",
    } as const;
    await bridge.beat("remote", "desktop", beat);
    await expect(bridge.request("phone", "send", operation)).rejects.toThrow(/desktop/);
    await bridge.beat("pc", "desktop", beat, true);
    const { id } = await bridge.request("phone", "send", operation);
    expect((await bridge.beat("remote", "desktop", beat)).jobs).toEqual([]);
    expect((await bridge.beat("pc", "desktop", beat, true)).jobs).toMatchObject([
      { id, operation },
    ]);
    expect((await bridge.request("phone", "send", operation)).id).toBe(id);
    const result = { message: { body: "private reply content" } };
    await bridge.beat("pc", "desktop", { ...beat, replies: [{ id, result }] }, true);
    expect((await bridge.result("phone", "send")).result).toEqual(result);
    await expect(bridge.result("other", "send")).rejects.toThrow();
    const rows = await db.scope(
      async () => await db.prepare("SELECT * FROM remote_inbox_jobs").all(),
    );
    expect(JSON.stringify(rows)).not.toMatch(/private message text|private reply content/);
    const restarted = new ProviderInboxBridge(db, now);
    expect((await restarted.result("phone", "send")).state).toBe("uncertain");
  });
  it("returns Jira board priority only to the requesting client", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    const receipt = await bridge.request("client", "jira-priority", {
      action: "jira-board-read",
      cwd: "/project",
      boardId: 7,
      scope: "board",
    });
    await bridge.beat("native", "desktop", { version: 1 });
    const result = { page: { issues: [{ identifier: "ENG-7", priority: "High" }] } };
    await bridge.beat("native", "desktop", { version: 1, replies: [{ id: receipt.id, result }] });
    expect((await bridge.result("client", "jira-priority")).result).toEqual(result);
    await expect(bridge.result("other", "jira-priority")).rejects.toThrow();
  });
  it("prunes the job table once per request instead of again for availability (#813)", async () => {
    const { bridge, db } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    await bridge.request("client", "first", read);
    const prepare = vi.spyOn(db, "prepare");
    await bridge.request("client", "second", read);
    const expiryDeletes = prepare.mock.calls.filter(([sql]) =>
      String(sql).includes("DELETE FROM remote_inbox_jobs WHERE expires<?"),
    );
    prepare.mockRestore();
    expect(expiryDeletes).toHaveLength(1);
  });
  it("delivers the requesting device name with a job and omits it when unknown", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    await bridge.request("client", "named", write, `  ${"d".repeat(200)}  `);
    await bridge.request("client", "unnamed", read);
    const { jobs } = await bridge.beat("native", "desktop", { version: 1 });
    expect(jobs[0]).toMatchObject({ operation: write, requestedBy: "d".repeat(160) });
    expect("requestedBy" in jobs[1]).toBe(false);
  });
  it.each([21000, 121000])(
    "stores same-client late success after %i ms before acknowledging",
    async (elapsed) => {
      const { bridge, advance } = setup();
      await bridge.beat("native", "desktop", { version: 1 });
      const receipt = await bridge.request("client", "review-late", write);
      await bridge.beat("native", "desktop", { version: 1 });
      advance(elapsed);
      expect((await bridge.result("client", "review-late")).state).toBe("uncertain");
      const result = { url: "https://example.invalid/review/1" };
      expect(
        (
          await bridge.beat("other-owner", "desktop", {
            version: 1,
            replies: [{ id: receipt.id, result }],
          })
        ).acked,
      ).toEqual([]);
      expect(
        (
          await bridge.beat("native", "other-desktop", {
            version: 1,
            replies: [{ id: receipt.id, result }],
          })
        ).acked,
      ).toEqual([]);
      const reply = { version: 1, replies: [{ id: receipt.id, result }] };
      expect(await bridge.beat("native", "desktop", reply)).toEqual({
        jobs: [],
        acked: [receipt.id],
      });
      expect(await bridge.result("client", "review-late")).toEqual({
        id: receipt.id,
        state: "completed",
        result,
      });
      expect(
        (
          await bridge.beat("native", "desktop", {
            version: 1,
            replies: [{ id: receipt.id, result: "duplicate cannot replace result" }],
          })
        ).acked,
      ).toEqual([receipt.id]);
      expect((await bridge.result("client", "review-late")).result).toEqual(result);
    },
  );
  it("retains a successful write reply after host restart without redispatch", async () => {
    const { bridge, db, now } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    const receipt = await bridge.request("client", "review-restart", write);
    await bridge.beat("native", "desktop", { version: 1 });
    const restarted = new ProviderInboxBridge(db, now);
    expect(
      await restarted.beat("native", "desktop", {
        version: 1,
        replies: [{ id: receipt.id, result: { url: "https://example.invalid/review/2" } }],
      }),
    ).toEqual({ jobs: [], acked: [receipt.id] });
    expect(await restarted.result("client", "review-restart")).toMatchObject({
      state: "completed",
      result: { url: "https://example.invalid/review/2" },
    });
  });
  it("reports unavailable instead of inventing an empty inbox when desktop is absent", async () => {
    const { bridge } = setup();
    expect(await bridge.availability()).toMatchObject({ available: false });
    await expect((async () => await bridge.request("client", "read-1", read))()).rejects.toThrow(
      "Open the updated",
    );
    await bridge.beat("native", "desktop", { version: 1 });
    expect(await bridge.availability()).toEqual({ available: true });
  });
  it("deduplicates device request IDs and rejects a changed payload under the same ID", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    const receipt = await bridge.request("client", "request-1", read);
    expect(await bridge.request("client", "request-1", read)).toEqual(receipt);
    await expect(
      (async () => await bridge.request("client", "request-1", write))(),
    ).rejects.toThrow("another operation");
    await expect((async () => await bridge.result("other-client", "request-1"))()).rejects.toThrow(
      "not found",
    );
  });
  it("claims each job to one desktop client and accepts results only from that client", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "window-a", { version: 1 });
    const receipt = await bridge.request("client", "request-1", read);
    expect(
      (await bridge.beat("native", "window-a", { version: 1 })).jobs.map((job) => job.id),
    ).toEqual([receipt.id]);
    expect(
      await bridge.beat("native", "window-b", {
        version: 1,
        replies: [{ id: receipt.id, result: ["forged"] }],
      }),
    ).toEqual({ jobs: [], acked: [] });
    expect((await bridge.result("client", "request-1")).state).toBe("running");
    expect(
      (
        await bridge.beat("native", "window-a", {
          version: 1,
          replies: [{ id: receipt.id, result: ["real"] }],
        })
      ).acked,
    ).toEqual([receipt.id]);
    expect(await bridge.result("client", "request-1")).toMatchObject({
      state: "completed",
      result: ["real"],
    });
  });
  it("caps a native client at six simultaneous provider jobs and refills freed slots", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    for (let index = 0; index < 9; index++) await bridge.request("client", `read-${index}`, read);
    const first = await bridge.beat("native", "desktop", { version: 1 });
    expect(first.jobs).toHaveLength(6);
    expect((await bridge.beat("native", "desktop", { version: 1 })).jobs).toHaveLength(0);
    const second = await bridge.beat("native", "desktop", {
      version: 1,
      replies: first.jobs.slice(0, 2).map((job) => ({ id: job.id, result: { ok: true } })),
    });
    expect(second.acked).toEqual(first.jobs.slice(0, 2).map((job) => job.id));
    expect(second.jobs).toHaveLength(2);
  });
  it("drops a queued list the same device replaced, keeping other reads and other devices", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    const list = (search: string): RemoteInboxOperation => ({
      action: "list",
      projects: [{ path: "/project" }],
      query: { assignedToMe: false, state: "open", search },
    });
    await bridge.request("client", "providers", read);
    await bridge.request("client", "list-a", list("a"));
    await bridge.request("other", "list-other", list("a"));
    await bridge.request("client", "list-ab", list("ab"));
    expect(await bridge.result("client", "list-a")).toMatchObject({ state: "failed" });
    expect((await bridge.result("client", "list-ab")).state).toBe("queued");
    expect((await bridge.result("other", "list-other")).state).toBe("queued");
    expect((await bridge.result("client", "providers")).state).toBe("queued");
  });
  it("marks a dispatched send uncertain after disconnect and never reclaims it", async () => {
    const { bridge, advance } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    const receipt = await bridge.request("client", "send-1", write);
    await bridge.beat("native", "desktop", { version: 1 });
    advance(21000);
    expect((await bridge.result("client", "send-1")).state).toBe("uncertain");
    expect((await bridge.beat("native", "desktop", { version: 1 })).jobs).toHaveLength(0);
    expect(await bridge.request("client", "send-1", write)).toMatchObject({
      id: receipt.id,
      state: "uncertain",
    });
  });
  it("preserves uncertain write receipts across host restart without replay", async () => {
    const { bridge, db, now } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    await bridge.request("client", "send-1", write);
    await bridge.beat("native", "desktop", { version: 1 });
    const restarted = new ProviderInboxBridge(db, now);
    expect((await restarted.result("client", "send-1")).state).toBe("uncertain");
    expect((await restarted.beat("native", "desktop", { version: 1 })).jobs).toHaveLength(0);
  });
  it("expires an unstarted send rather than publishing later when the desktop returns", async () => {
    const { bridge, advance } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    await bridge.request("client", "send-1", write);
    advance(61000);
    expect((await bridge.beat("native", "desktop", { version: 1 })).jobs).toHaveLength(0);
    expect((await bridge.result("client", "send-1")).state).toBe("failed");
  });
  it("redacts native authentication errors and treats rejected sends conservatively", async () => {
    const { bridge } = setup();
    await bridge.beat("native", "desktop", { version: 1 });
    const receipt = await bridge.request("client", "send-1", write);
    await bridge.beat("native", "desktop", { version: 1 });
    await bridge.beat("native", "desktop", {
      version: 1,
      replies: [
        {
          id: receipt.id,
          error: "Bearer private-key token=private-key https://host?access_token=private-key",
        },
      ],
    });
    const result = await bridge.result("client", "send-1");
    expect(result.state).toBe("uncertain");
    expect(result.error).not.toContain("private-key");
  });
  it("answers an idle heartbeat beside a held writer queue without stalling", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-inbox-beat-"));
    tempDirs.push(dir);
    const db = new StoreDatabase(join(dir, "host.db"));
    databases.push(db);
    await db.scope(() => db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000"));
    const bridge = new ProviderInboxBridge(db, () => 100_000);
    await bridge.ready;

    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writer = db.scope(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    try {
      const outcome = await Promise.race([
        bridge.beat("native", "desktop", { version: 1 }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("idle inbox beat waited behind writer")), 1_000),
        ),
      ]);
      expect(outcome).toEqual({ jobs: [], acked: [] });
    } finally {
      release.resolve();
      await writer;
    }
  });
  it("avoids repeated SQLite reads on idle heartbeats and wakes on request or expiry", async () => {
    const { bridge, db, advance } = setup();
    await bridge.ready;
    // Empty table: repeated idle heartbeats do zero SQLite reads.
    const prepare = vi.spyOn(db, "prepare");
    for (let i = 0; i < 10; i++) {
      advance(5_000);
      expect(await bridge.beat("native", "desktop", { version: 1 })).toEqual({
        jobs: [],
        acked: [],
      });
    }
    expect(prepare).not.toHaveBeenCalled();

    // New request wakes the very next beat and delivers the job.
    const receipt = await bridge.request("client", "idle-wake", read);
    const delivered = await bridge.beat("native", "desktop", { version: 1 });
    expect(delivered.jobs.map((job) => job.id)).toEqual([receipt.id]);
    await bridge.beat("native", "desktop", {
      version: 1,
      replies: [{ id: receipt.id, result: { ok: true } }],
    });

    // Completed non-expired receipts still allow zero-read idle heartbeats until expiry.
    prepare.mockClear();
    for (let i = 0; i < 10; i++) {
      advance(5_000);
      expect(await bridge.beat("native", "desktop", { version: 1 })).toEqual({
        jobs: [],
        acked: [],
      });
    }
    expect(prepare).not.toHaveBeenCalled();

    // Once the receipt's 15-minute expiry passes, the next beat prunes it.
    advance(15 * 60_000);
    await bridge.beat("native", "desktop", { version: 1 });
    expect(
      prepare.mock.calls.some(([sql]) =>
        String(sql).includes("DELETE FROM remote_inbox_jobs WHERE expires<?"),
      ),
    ).toBe(true);
    await expect(bridge.result("client", "idle-wake")).rejects.toThrow(/not found or expired/i);
  });
});

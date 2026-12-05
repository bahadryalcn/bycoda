// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { request as nodeRequest } from "node:http";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { createHostServer } from "../server";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  loadRemoteBlock,
  loadRemoteSession,
} from "../../src/features/connections/model/connections";

// The desktop's native client (src-tauri/src/remote.rs) rejects responses over
// 16 MiB. This routes the real renderer sync code through the real host server
// with the same cap and the same strict JSON rules.
const DESKTOP_LIMIT = 16 * 1024 * 1024;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const desktop = vi.hoisted(() => ({
  url: "",
  token: "",
  environmentId: "",
  methods: [] as string[],
  largest: 0,
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: async (_command: string, input: { method: string; params: unknown }) => {
    // Only host requests travel to the server; provider helpers such as the
    // social bridge have no host-side answer in this desktop-only fixture.
    if (_command !== "remote_request") return null;
    desktop.methods.push(input.method);
    // This simulates the native IPC HTTP client, so browser CORS is not its
    // authority boundary. Keep the real Host socket and exact response bytes.
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      const request = nodeRequest(
        desktop.url,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${desktop.token}` },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          response.once("end", () => resolve(Buffer.concat(chunks)));
          response.once("error", reject);
        },
      );
      request.once("error", reject);
      request.setTimeout(30_000, () => request.destroy(new Error("Native fixture HTTP deadline")));
      request.end(
        JSON.stringify({
          version: 1,
          environmentId: desktop.environmentId,
          method: input.method,
          params: input.params,
        }),
      );
    });
    desktop.largest = Math.max(desktop.largest, bytes.length);
    if (bytes.length > DESKTOP_LIMIT) throw "Host response is too large";
    const text = bytes.toString("utf8");
    const value = JSON.parse(text) as { result?: unknown; error?: string };
    if (value.error) throw `Host rejected request: ${value.error}`;
    const data = (value.result as { data?: unknown })?.data;
    if (typeof data === "string" && LONE_SURROGATE.test(data)) throw "Invalid host response";
    return value.result;
  },
}));

// Each test moves tens of megabytes through a real server.
const LARGE = 60_000;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-large-sync-"));
  const store = new HostStore(join(directory, "host.db"));
  let turn: SendTurnInput | undefined;
  let finish = () => {};
  const engine = new HostEngine(store, {
    codex: {
      send: async (input) => {
        turn = input;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      stop: async () => finish(),
      cancel: async () => finish(),
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  await engine.ready;
  // The project folder sits beside the Host data, not around it: Host storage inside a
  // workspace is covered by the turn-history tests.
  const workspace = join(directory, "project");
  mkdirSync(workspace);
  const project = await engine.openProject(workspace);
  const server = await createHostServer(engine, ["codex"]);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  desktop.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  desktop.token = (await store.issueDevice("Laptop")).token;
  desktop.environmentId = store.environmentId;
  desktop.methods = [];
  desktop.largest = 0;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { sessionId } = await engine.command({
    type: "create",
    // This non-Git fixture exercises transport sizing in its selected checkout.
    workspaceMode: "current",
    commandId: "create",
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  return {
    store,
    engine,
    sessionId,
    turn: () => turn!,
    finish: () => finish(),
  };
}

const visible = (value: HostSession) => {
  const { blockRevisions: _, ...rest } = value;
  return rest;
};

// Quotes, backslashes, newlines and control characters expand when a piece is
// embedded as a JSON string; emoji must never be split between pieces.
const text = (size: number, seed: string) =>
  `${seed} "quoted" \\path\\ \u0001 naïve 🚀\n`.repeat(Math.ceil(size / 40)).slice(0, size);

it(
  "reopens and updates a session whose transcript exceeds 16 MiB",
  async () => {
    const s = await setup();
    const created = await s.store.session(s.sessionId);
    await s.store.transaction(
      async () =>
        await s.store.save(
          {
            ...created,
            revision: created.revision + 1,
            session: {
              ...created.session,
              blocks: [
                ...Array.from({ length: 40 }, (_, index) => ({
                  id: `history-${index}`,
                  role: "assistant" as const,
                  text: text(600_000, `turn ${index}`),
                })),
                // One block alone is larger than the desktop's response cap.
                {
                  id: "huge",
                  role: "tool" as const,
                  text: text(17_500_000, "log"),
                },
              ],
            },
          },
          { type: "fixture" },
        ),
    );
    const full = await s.store.session(s.sessionId);
    expect(Buffer.byteLength(JSON.stringify(visible(full)))).toBeGreaterThan(DESKTOP_LIMIT * 2);

    const reopened = await loadRemoteSession("machine", s.sessionId, undefined, {
      pages: true,
      partialHistory: true,
    });
    expect(reopened.revision).toBe(full.revision);
    expect(reopened.history).toMatchObject({
      revision: full.revision,
      totalBlocks: 41,
    });
    expect(reopened.history?.before).toBeGreaterThan(0);
    expect(reopened.session.blocks.map((block) => block.id)).toEqual(
      full.session.blocks.slice(reopened.history!.before).map((block) => block.id),
    );
    expect(reopened.session.blocks.at(-1)?.remoteContent?.revision).toBe(full.revision);
    expect(
      reopened.session.blocks
        .slice(0, -1)
        .every(
          (block) =>
            block.remoteContent === undefined &&
            block.text === full.session.blocks.find((entry) => entry.id === block.id)?.text,
        ),
    ).toBe(true);
    expect(reopened.session.blocks.at(-1)?.text.length).toBeLessThan(64 * 1024);
    expect(
      desktop.methods.filter((m) => m === "sessions.page" || m === "sessions.syncChunk").length,
    ).toBeGreaterThan(0);
    expect(desktop.largest).toBeLessThanOrEqual(DESKTOP_LIMIT);

    const fullBlock = await loadRemoteBlock("machine", s.sessionId, "huge", reopened.revision);
    expect(fullBlock?.text).toBe(full.session.blocks.at(-1)?.text);
    expect(desktop.largest).toBeLessThanOrEqual(DESKTOP_LIMIT);

    // A follow-up turn streams into the large session; only new blocks move.
    desktop.methods = [];
    desktop.largest = 0;
    const sent = await s.engine.command({
      type: "send",
      commandId: "follow-up",
      sessionId: s.sessionId,
      text: "Summarize the log",
    });
    await vi.waitFor(() => expect(s.turn()).toBeTruthy());
    s.turn().onEvent({ type: "message.delta", text: "Summary" });
    s.finish();
    await s.engine.waitForRun(s.sessionId, sent.runId);
    expect((await s.store.session(s.sessionId)).status).toBe("idle");
    const updated = await loadRemoteSession("machine", s.sessionId, reopened, {
      partialHistory: true,
    });
    const latest = await s.store.session(s.sessionId);
    expect(updated.revision).toBe(latest.revision);
    expect(updated.session.blocks.map((block) => block.id)).toEqual(
      latest.session.blocks.slice(updated.history?.before ?? 0).map((block) => block.id),
    );
    expect(updated.session.blocks.at(-1)?.text).toBe("Summary");
    expect(desktop.methods).toEqual(["sessions.sync"]);
    expect(desktop.largest).toBeLessThan(64 * 1024);
  },
  LARGE,
);

it(
  "streams a changed block larger than 16 MiB as a bounded delta",
  async () => {
    const s = await setup();
    const base = await loadRemoteSession("machine", s.sessionId);
    const current = await s.store.session(s.sessionId);
    await s.store.transaction(
      async () =>
        await s.store.save(
          {
            ...current,
            revision: current.revision + 1,
            session: {
              ...current.session,
              blocks: [{ id: "huge", role: "tool", text: text(17_000_000, "out") }],
            },
          },
          { type: "fixture" },
        ),
    );
    desktop.methods = [];
    const next = await loadRemoteSession("machine", s.sessionId, base);
    expect(next).toEqual({
      ...visible(await s.store.session(s.sessionId)),
      sourceEpoch: base.sourceEpoch,
    });
    expect(desktop.methods[0]).toBe("sessions.sync");
    expect(desktop.methods).toContain("sessions.syncChunk");
    expect(desktop.largest).toBeLessThanOrEqual(DESKTOP_LIMIT);
  },
  LARGE,
);

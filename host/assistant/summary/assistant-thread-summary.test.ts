import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as realDelay } from "node:timers/promises";
import { HostStore } from "../../store";
import { HostAssistant, type AssistantPorts } from "../service";
import { HostAssistantThreadSummaries } from "./assistant-thread-summary";
import { assistantDomain } from "../../domains/assistant/service";
import { AssistantTextPreflightError } from "../core/assistant-text-budget";
import { monotonicNow } from "../../../src/shared/lib/time/timestamps";
import {
  AssistantResponseValidationSchema,
  type AssistantMessage,
} from "../../../src/shared/model/host-contracts/assistant";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const execution = {
  harness: "codex",
  model: "fake-summary-test",
  modelSettings: {},
  runtimeMode: "supervised",
  maxRunMinutes: 60,
};
async function fixture(
  options: {
    project?: boolean;
    visible?: () => Promise<boolean>;
    nothingHidden?: () => Promise<boolean>;
    generate?: NonNullable<AssistantPorts["summarize"]>;
    reply?: AssistantPorts["reply"];
    qualified?: boolean;
  } = {},
) {
  const folder = mkdtempSync(join(tmpdir(), "assistant-summary-")),
    path = join(folder, "host.db");
  let store = new HostStore(path);
  // Fake clocks also drive the database reply deadline, and several tests jump past it.
  store.db.boundaryDeadlineMs = 24 * 60 * 60_000;
  await store.ready;
  const project = await store.addProject(folder, "Actual summary project");
  let now = Date.UTC(2026, 10, 2, 12),
    calls: Parameters<NonNullable<AssistantPorts["summarize"]>>[0][] = [];
  const ports: AssistantPorts = {
    ...(options.reply ? { reply: options.reply } : {}),
    now: () => now,
    listProjects: async () =>
      (await store.projects()).map((p) => ({ id: p.id, path: p.cwd, name: p.name })),
    ...(options.visible ? { manualProjectVisible: async () => options.visible!() } : {}),
    ...(options.nothingHidden ? { roomNothingHidden: options.nothingHidden } : {}),
    ...(options.qualified
      ? {
          roomProjectProofsValid: async (proofs: { projectId: string; cwd: string }[]) =>
            (
              await Promise.all(
                proofs.map(
                  async (proof) => (await store.project(proof.projectId)).cwd === proof.cwd,
                ),
              )
            ).every(Boolean),
          roomAccountProofsValid: async (
            _threadId: string,
            proofs: { accountId: string; version: string }[],
          ) =>
            proofs.every((proof) => proof.accountId === "account" && proof.version === "grant-v1"),
          withSummarySourceDisclosure: async <T>(
            _threadId: string,
            projectProofs: { projectId: string; cwd: string }[],
            _accountProofs: { accountId: string; version: string }[],
            effect: (valid: () => boolean) => Promise<T>,
          ) => store.withProjectIdentityRead(projectProofs, effect),
        }
      : {}),
    summarize: async (input) => {
      calls.push(input);
      return options.generate
        ? options.generate(input)
        : { text: `Verified summary ${calls.length}`, tokens: 17 };
    },
  };
  let service = new HostAssistant(store, ports);
  await service.ready;
  const request = (input: unknown) =>
    assistantDomain(service, store)(input, {
      principalId: "actual-summary-owner",
      authorized: async () => true,
    });
  let profile = (await request({ op: "snapshot" })).snapshot!.profile;
  await request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: {
      name: "Test assistant",
      enabled: true,
      setupComplete: true,
      autonomy: "report",
      dailyTokenBudget: 1000000,
      execution,
      summaryRefreshMessages: 20,
    },
  });
  const thread = (
    await request({ op: "threads.open", ...(options.project ? { projectId: project.id } : {}) })
  ).thread!;
  let seq = 0;
  const append = async (
    text = `Exact accepted message ${seq + 1}`,
    role: "user" | "assistant" = "user",
  ) =>
    (
      await request({
        op: "threads.append",
        threadId: thread.id,
        role,
        via: "voice",
        text,
        idempotencyKey: `message-${++seq}`,
      })
    ).message!;
  const summary = () =>
    (service as unknown as { threadSummaries: HostAssistantThreadSummaries }).threadSummaries;
  const current = async () => {
    const response = await request({ op: "threads.messages", threadId: thread.id });
    expect(AssistantResponseValidationSchema.safeParse(response).success).toBe(true);
    return response.thread!;
  };
  cleanup.push(async () => {
    await service.close();
    await store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return {
    request,
    append,
    current,
    calls,
    ports,
    thread,
    project,
    summary,
    get store() {
      return store;
    },
    get service() {
      return service;
    },
    advance(ms: number) {
      now += ms;
    },
    fill: async (count = 20) => {
      for (let i = 0; i < count; i++) await append();
    },
    restart: async () => {
      await service.close();
      await store.close();
      store = new HostStore(path);
      await store.ready;
      service = new HostAssistant(store, ports);
      await service.ready;
    },
    patch: async (patch: unknown) => {
      profile = (await request({ op: "snapshot" })).snapshot!.profile;
      return request({ op: "profile.update", expectedVersion: profile.version, patch });
    },
  };
}

it("persists exact source identities for qualified project summaries and rejects a later retarget", async () => {
  const f = await fixture({ project: true, visible: async () => true, qualified: true });
  await f.fill();
  await f.summary().drain();
  const first = await f.current();
  expect(first.summaryProof?.projectIds).toEqual([f.project.id]);
  expect(await f.summary().sourceProofs(f.thread.id, first.summaryProof!.id)).toEqual({
    projectProofs: [{ projectId: f.project.id, cwd: f.project.cwd }],
    accountProofs: [],
  });
  await f.store.withProjectIdentityWrite(() =>
    f.store.db
      .prepare("UPDATE projects SET cwd=? WHERE id=?")
      .run(`${f.project.cwd}-new`, f.project.id)
      .then(() => undefined),
  );
  const saved = await f.summary().sourceProofs(f.thread.id, first.summaryProof!.id);
  await expect(
    f.store.withProjectIdentityRead(saved!.projectProofs, async () => {}),
  ).rejects.toThrow("project identity changed");
  expect(await f.current()).toMatchObject({ summary: "", summaryState: { status: "blocked" } });
});
it("persists account grant versions in qualified summary artifacts", async () => {
  const f = await fixture({ qualified: true });
  vi.spyOn(
    f.service as unknown as {
      messageAccountProofs: () => Promise<{ accountId: string; version: string }[]>;
    },
    "messageAccountProofs",
  ).mockResolvedValue([{ accountId: "account", version: "grant-v1" }]);
  await f.fill();
  await f.summary().drain();
  const thread = await f.current();
  expect(await f.summary().sourceProofs(f.thread.id, thread.summaryProof!.id)).toEqual({
    projectProofs: [],
    accountProofs: [{ accountId: "account", version: "grant-v1" }],
  });
});
it("holds the project identity through the physical summary provider and rechecks it at commit", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await fixture({
    project: true,
    visible: async () => true,
    qualified: true,
    generate: async () => {
      entered();
      await gate;
      return { text: "Old project summary", tokens: 10 };
    },
  });
  await f.fill();
  const running = f.summary().drain();
  await started;
  let changed = false;
  const writer = f.store.withProjectIdentityWrite(async () => {
    await f.store.db
      .prepare("UPDATE projects SET cwd=? WHERE id=?")
      .run(`${f.project.cwd}-new`, f.project.id);
    changed = true;
  });
  await Promise.resolve();
  expect(changed).toBe(false);
  release();
  await writer;
  await running;
  expect((await f.current()).summary).toBe("");
});

/** Marks chosen messages the way a request marks an answer that cannot name its projects. */
function unproven(f: Awaited<ReturnType<typeof fixture>>, texts: Set<string>) {
  type Scope = { messageProjectScope(message: AssistantMessage): Promise<AssistantMessage> };
  const service = f.service as unknown as Scope;
  const original = service.messageProjectScope.bind(service);
  vi.spyOn(service, "messageProjectScope").mockImplementation(async (message) => {
    if (!texts.has(message.text)) return original(message);
    const { projectIds: _projects, ...rest } = await original(message);
    return { ...rest, visibilityProjectIds: [], unverifiedToolContext: true };
  });
}
it("keeps unproven answers in a fuller summary that only the operator reads", async () => {
  let open = true;
  const f = await fixture({ nothingHidden: async () => open });
  unproven(f, new Set(["Exact accepted message 25"]));
  await f.fill(20);
  await f.summary().drain();
  const shown = await f.current();
  await f.fill(40);
  await f.summary().drain();
  await f.summary().drain();
  expect(f.calls[1].messages.map((m) => m.text)).toContain("Exact accepted message 25");
  // The next one continues from it, also when its own messages are all proven.
  expect(f.calls[2].thread.summary).toBe("Verified summary 2");
  expect(await f.summary().open(f.thread.id)).toMatchObject({
    text: "Verified summary 3",
    unproven: true,
  });
  // Clients show it as a proof of its projects, so they keep the last one that is.
  expect(await f.current()).toMatchObject({
    summary: "Verified summary 1",
    summaryProof: shown.summaryProof,
  });
  expect(
    await f.summary().proof(f.thread.id, "", (await f.summary().open(f.thread.id))!.id),
  ).toBeUndefined();

  open = false;
  await f.fill(1);
  await f.summary().drain();
  const without = f.calls.at(-1)!;
  expect(without.thread.summary).toBe("Verified summary 1");
  expect(without.messages.map((m) => m.text)).not.toContain("Exact accepted message 25");
  expect((await f.current()).summary).toBe("Verified summary 4");
});
it("reads a left out answer into the fuller summary once nothing is hidden any more", async () => {
  let open = false;
  const f = await fixture({ nothingHidden: async () => open });
  unproven(f, new Set(["Exact accepted message 5"]));
  await f.fill(20);
  await f.summary().drain();
  expect(f.calls[0].messages).toHaveLength(19);
  expect(await f.summary().open(f.thread.id)).toBeUndefined();
  open = true;
  await f.fill(1);
  await f.summary().drain();
  expect(f.calls[1].messages.map((m) => m.text)).toContain("Exact accepted message 5");
  expect(await f.summary().open(f.thread.id)).toMatchObject({ unproven: true });
});
it("does not summarize an unproven answer when a project was hidden after the batch was read", async () => {
  let reads = 0;
  const f = await fixture({ nothingHidden: async () => ++reads === 1 });
  unproven(f, new Set(["Exact accepted message 5"]));
  await f.fill(20);
  reads = 0;
  await f.summary().drain();
  expect(f.calls).toHaveLength(0);
  expect((await f.current()).summaryState?.status).toBe("blocked");
});

it("summarizes oldest complete batches automatically, retains earlier facts and returns canonical proof on reads", async () => {
  const f = await fixture();
  await f.fill(40);
  expect(f.calls).toHaveLength(0);
  await f.summary().drain();
  const first = await f.current();
  expect(first.summaryProof).toMatchObject({
    version: 1,
    messageCount: 20,
    projectIds: [],
    inputTruncated: false,
    omittedMessages: 0,
  });
  expect(f.calls[0].messages.map((m) => m.text)).toEqual(
    Array.from({ length: 20 }, (_, i) => `Exact accepted message ${i + 1}`),
  );
  await f.summary().drain();
  expect(f.calls).toHaveLength(2);
  expect(f.calls[1].thread.summary).toBe(first.summary);
  expect(f.calls[1].messages[0].text).toBe("Exact accepted message 21");
  expect((await f.current()).summaryProof?.messageCount).toBe(40);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(34);
});

it("keeps Voice acceptance and refresh ACK independent of a slow summary and Stop aborts its separate lane", async () => {
  let entered!: () => void;
  const ready = new Promise<void>((r) => (entered = r));
  const f = await fixture({
    generate: (input) =>
      new Promise((_, reject) => {
        entered();
        input.signal.addEventListener("abort", () => reject(new Error("interrupted")), {
          once: true,
        });
      }),
  });
  await f.fill();
  const running = f.summary().drain();
  await ready;
  const accepted = await f.append("Accepted while summary is working");
  expect(accepted.text).toContain("Accepted while");
  const ack = await f.request({
    op: "threads.summary.refresh",
    threadId: f.thread.id,
    requestId: "during-working",
  });
  expect(ack.thread?.id).toBe(f.thread.id);
  await f.request({ op: "pauseAll" });
  await running;
  expect((await f.current()).summaryProof).toBeUndefined();
  expect((await f.current()).summaryState?.status).toBe("blocked");
});

it("refuses unknown message scope, unverified prior summary and missing fresh project privacy before provider entry", async () => {
  const unknown = await fixture();
  await unknown.fill(19);
  await unknown.append("Legacy assistant speech", "assistant");
  await unknown.summary().drain();
  expect(unknown.calls).toHaveLength(0);
  expect((await unknown.current()).summaryState?.status).toBe("blocked");
  const project = await fixture({ project: true });
  await project.fill();
  await project.summary().drain();
  expect(project.calls).toHaveLength(0);
  expect((await project.current()).summaryState?.message).toContain("privacy");
  const legacy = await fixture();
  await legacy.fill();
  const thread = await legacy.current();
  await legacy.service.request(
    {
      op: "threads.summary",
      threadId: thread.id,
      expectedVersion: thread.version,
      summary: "Unproven prior model text",
    },
    "assistant",
  );
  await legacy.summary().drain();
  expect(legacy.calls).toHaveLength(0);
});

it("checks fresh project privacy again after reservation immediately before the actual model", async () => {
  let reads = 0;
  const f = await fixture({ project: true, visible: async () => ++reads < 2 });
  await f.fill();
  await f.summary().drain();
  expect(f.calls).toHaveLength(0);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(0);
  expect((await f.current()).summaryProof).toBeUndefined();
});

it("refuses a source cleared during model execution and keeps known measured cost without creating an artifact", async () => {
  let release!: (value: { text: string; tokens: number }) => void, entered!: () => void;
  const ready = new Promise<void>((r) => (entered = r));
  const f = await fixture({
    generate: async () => {
      entered();
      return new Promise((r) => (release = r));
    },
  });
  await f.fill();
  const running = f.summary().drain();
  await ready;
  const thread = await f.current();
  await f.request({ op: "threads.clear", threadId: thread.id, expectedVersion: thread.version });
  release({ text: "Must never commit stale history", tokens: 23 });
  await running;
  expect((await f.current()).summaryProof).toBeUndefined();
  expect(
    await f.store.db.prepare("SELECT count(*) AS n FROM assistant_summary_artifacts").get(),
  ).toMatchObject({ n: 0 });
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(23);
});

it("rechecks all exact sources inside final critical SQL admission after an owner edit races the outer proof", async () => {
  const f = await fixture();
  await f.fill();
  const original = f.store.transaction.bind(f.store);
  let committed = false;
  const transaction = vi.spyOn(f.store, "transaction").mockImplementation(async (run, mode) => {
    if (mode === "critical" && f.calls.length && !committed) {
      committed = true;
      await f.store.db
        .prepare(
          "UPDATE assistant_messages SET deleted_at=1 WHERE id=(SELECT id FROM assistant_messages LIMIT 1)",
        )
        .run();
    }
    return original(run, mode);
  });
  await f.summary().drain();
  transaction.mockRestore();
  expect(f.calls).toHaveLength(1);
  expect((await f.current()).summaryProof).toBeUndefined();
  expect(
    await f.store.db.prepare("SELECT count(*) AS n FROM assistant_summary_artifacts").get(),
  ).toMatchObject({ n: 0 });
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(17);
});

it("retains verified immutable artifacts after clear and later summary updates, including the original actual Voice generation proof", async () => {
  const f = await fixture();
  await f.fill();
  await f.summary().drain();
  const first = await f.current(),
    proof = first.summaryProof!;
  await f.request({ op: "threads.clear", threadId: first.id, expectedVersion: first.version });
  expect((await f.current()).summaryProof?.id).toBe(proof.id);
  const owner = await f.append("Fresh actual accepted owner speech");
  const context = (
    await f.request({
      op: "voice.context.open",
      threadId: first.id,
      requestId: "original-summary-connect",
      generationKey: "physical-provider-connection",
      seedMessageIds: [],
      ownerMessageId: owner.id,
      contextProjectIds: [],
      summaryUsed: true,
      summaryProofId: proof.id,
    })
  ).voiceContext!;
  expect(context.status).toBe("known");
  await f.fill(19);
  await f.summary().drain();
  expect((await f.current()).summaryProof?.id).not.toBe(proof.id);
  const next = await f.append("Same connection keeps the captured old summary");
  expect(
    (
      await f.request({
        op: "voice.context.open",
        threadId: first.id,
        requestId: "same-summary-generation",
        generationKey: context.generationKey,
        previousContextId: context.id,
        seedMessageIds: [],
        ownerMessageId: next.id,
        contextProjectIds: [],
        summaryUsed: true,
        summaryProofId: proof.id,
      })
    ).voiceContext?.status,
  ).toBe("known");
  await f.restart();
  expect((await f.request({ op: "voice.context.get", id: context.id })).voiceContext?.status).toBe(
    "known",
  );
  expect((await f.current()).summaryProof?.messageCount).toBe(40);
});

it("persists an uncertain summary nonce and reservation across restart without automatic replay; explicit new refresh permits a new text attempt", async () => {
  let fail = true;
  const f = await fixture({
    generate: async () => {
      if (fail) throw new Error("provider transport uncertain");
      return { text: "Explicit new pure text attempt", tokens: 5 };
    },
  });
  await f.fill();
  await f.request({
    op: "threads.summary.refresh",
    threadId: f.thread.id,
    requestId: "stable-lost-ack",
  });
  await f.summary().drain();
  const held = (await f.request({ op: "snapshot" })).snapshot!.usage.total;
  expect(held).toBe(8000);
  await f.restart();
  fail = false;
  await f.request({
    op: "threads.summary.refresh",
    threadId: f.thread.id,
    requestId: "stable-lost-ack",
  });
  f.advance(120000);
  await f.summary().drain();
  expect(f.calls).toHaveLength(1);
  await f.request({
    op: "threads.summary.refresh",
    threadId: f.thread.id,
    requestId: "explicit-next-review",
  });
  await f.summary().drain();
  expect(f.calls).toHaveLength(2);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(held + 5);
});

it("refunds known-zero preflight and does not drain budget repeatedly until capacity changes or owner explicitly refreshes", async () => {
  const f = await fixture({
    generate: async () => {
      throw new AssistantTextPreflightError();
    },
  });
  await f.fill();
  await f.summary().drain();
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(0);
  f.advance(120000);
  await f.summary().drain();
  expect(f.calls).toHaveLength(1);
  await f.patch({ perWakeTokenCap: 9000 });
  f.advance(60001);
  await f.summary().drain();
  expect(f.calls).toHaveLength(2);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(0);
});

it("bounds UTF8 inputs/output honestly and performs no per-thread queries on an idle history", async () => {
  const f = await fixture({ generate: async () => ({ text: "😀".repeat(4000), tokens: 13 }) });
  for (let i = 0; i < 20; i++) await f.append("😀".repeat(3000));
  await f.summary().drain();
  const thread = await f.current();
  expect(thread.summaryProof?.inputTruncated).toBe(true);
  expect(Buffer.byteLength(thread.summary, "utf8")).toBeLessThanOrEqual(6000);
  expect(f.calls[0].messages.every((m) => Buffer.byteLength(m.text, "utf8") <= 1000)).toBe(true);
  const prepare = vi.spyOn(f.store.db, "prepare");
  await f.summary().drain();
  expect(prepare.mock.calls.some(([sql]) => String(sql).includes("SELECT q.sequence"))).toBe(false);
  prepare.mockRestore();
});

/** Counts the worker's candidate scan, the query that used to run every second forever. */
const candidateScans = (prepare: { mock: { calls: unknown[][] } }) =>
  prepare.mock.calls.filter(([sql]) => String(sql).includes("SELECT s.thread_id AS id")).length;

it("does not poll the summary states while idle", async () => {
  const f = await fixture();
  await f.fill();
  await f.summary().drain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const prepare = vi.spyOn(f.store.db, "prepare");
  try {
    f.summary().start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(candidateScans(prepare)).toBe(1);
  } finally {
    prepare.mockRestore();
    vi.useRealTimers();
  }
});

it("wakes on a queued message and retries a blocked thread at its saved deadline", async () => {
  const f = await fixture({
    generate: async () => {
      throw new AssistantTextPreflightError();
    },
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    f.summary().start();
    await f.fill();
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    const prepare = vi.spyOn(f.store.db, "prepare");
    // Blocked with an unchanged capacity key: the deadline passes without another model call.
    f.advance(60001);
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.calls).toHaveLength(1);
    // A changed capacity key is retried by the deadline alone, with no new message or refresh.
    await f.patch({ perWakeTokenCap: 9000 });
    f.advance(60001);
    // A pass still running from the first deadline can save its next deadline from the moved clock,
    // so the clock has to keep moving with the timers, as it does on a real Host.
    await vi.waitFor(
      async () => {
        f.advance(60000);
        await vi.advanceTimersByTimeAsync(60000);
        await realDelay(20);
        expect(f.calls).toHaveLength(2);
      },
      { timeout: 30_000, interval: 1 },
    );
    // The pass that made the second call rescans once. The worker rests when no pass runs and the
    // next wake is the saved deadline a minute away, however long the database takes.
    const worker = f.summary() as unknown as { loop?: unknown; timer?: unknown; timerAt: number };
    await vi.waitFor(
      async () => {
        await vi.advanceTimersByTimeAsync(500);
        await realDelay(20);
        expect(worker.loop).toBeUndefined();
        expect(worker.timer).toBeDefined();
        expect(worker.timerAt - monotonicNow()).toBeGreaterThan(40_000);
      },
      { timeout: 30_000, interval: 1 },
    );
    const scans = candidateScans(prepare);
    // Between deadlines the worker stays quiet.
    await vi.advanceTimersByTimeAsync(30000);
    expect(candidateScans(prepare)).toBe(scans);
    prepare.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a retry whose deadline passes before the next wake is planned", async () => {
  const f = await fixture({
    generate: async () => {
      throw new AssistantTextPreflightError();
    },
  });
  await f.fill();
  const prepare = vi.spyOn(f.store.db, "prepare");
  // The computer sleeps after a pass read its threads and before it looks up the next deadline.
  const planner = f.summary() as unknown as { untilNextRetry(): Promise<number | undefined> };
  const plan = planner.untilNextRetry.bind(planner);
  let scans = 0;
  vi.spyOn(planner, "untilNextRetry").mockImplementationOnce(() => {
    f.advance(120000);
    scans = candidateScans(prepare);
    return plan();
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    f.summary().start();
    await vi.waitFor(
      async () => {
        await vi.advanceTimersByTimeAsync(500);
        await realDelay(5);
        expect(scans).toBeGreaterThan(0);
        expect(candidateScans(prepare)).toBeGreaterThan(scans);
      },
      { timeout: 4000, interval: 1 },
    );
  } finally {
    vi.useRealTimers();
  }
});

it("picks up a durable pending summary on the first pass after a restart", async () => {
  const f = await fixture();
  await f.fill();
  await f.restart();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    f.summary().start();
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  } finally {
    vi.useRealTimers();
  }
});

it("uses actual remaining capacity and day in a known-zero refusal key, so a new day can retry with unchanged saved configuration", async () => {
  const f = await fixture({
    generate: async () => {
      throw new AssistantTextPreflightError();
    },
  });
  await f.patch({ dailyTokenBudget: 20000 });
  await f.fill();
  const day = new Date(Date.UTC(2026, 10, 2, 12)).toISOString().slice(0, 10),
    id = `usage:${day}`,
    value = {
      id,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
      value: {
        day,
        chiefTokens: 13000,
        workerTokens: 0,
        total: 13000,
        mode: "run",
        estimated: false,
      },
    };
  await f.store.db
    .prepare("INSERT INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,1,1)")
    .run(id, JSON.stringify(value));
  await f.summary().drain();
  expect(f.calls[0].tokenCap).toBe(3000);
  f.advance(86400001);
  await f.summary().drain();
  expect(f.calls).toHaveLength(2);
  expect(f.calls[1].tokenCap).toBe(8000);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(0);
});

it("captures the original proven typed-reply summary before a concurrent rolling refresh replaces the current artifact", async () => {
  let entered!: () => void, release!: (value: { text: string; tokens: number }) => void;
  const ready = new Promise<void>((r) => (entered = r)),
    f = await fixture({
      reply: async () => {
        entered();
        return new Promise((r) => (release = r));
      },
    });
  await f.fill();
  await f.summary().drain();
  const original = (await f.current()).summaryProof!.id;
  await f.fill(19);
  const pending = f.request({
    op: "threads.send",
    threadId: f.thread.id,
    text: "Accepted text reply while summary advances",
    via: "text",
    idempotencyKey: "typed-summary-version",
  });
  await ready;
  await f.summary().drain();
  release({ text: "Actual reply from the earlier immutable summary", tokens: 7 });
  const response = await pending,
    reply = response.messages!.at(-1)!;
  expect(reply.projectIds).toEqual([]);
  const thread = await f.current();
  expect(thread.summaryProof!.id).not.toBe(original);
  expect(thread.summaryProof!.messageCount).toBe(40);
});

it("retains Native library proof in summary and hides it after revocation", async () => {
  const f = await fixture({ qualified: true });
  const proof = {
    environmentId: f.store.environmentId,
    threadId: f.thread.id,
    installationId: "installation",
    issuer: "issuer",
    registryRevision: "revision",
    visibilityEpoch: 1,
    policyGeneration: "generation",
  };
  let valid = true;
  vi.spyOn(
    f.service as unknown as { messageNativeProofs: () => Promise<(typeof proof)[]> },
    "messageNativeProofs",
  ).mockResolvedValue([proof]);
  f.ports.roomNativeProofsValid = async () => valid;
  f.ports.withSummarySourceDisclosure = async (
    _threadId,
    _projects,
    _accounts,
    effect,
    _expected,
    native,
  ) => {
    expect(native).toEqual([proof]);
    if (!valid) throw new Error("Native source revoked");
    return effect(() => valid);
  };
  await f.fill();
  await f.summary().drain();
  const thread = await f.current();
  expect(
    (await f.summary().sourceProofs(f.thread.id, thread.summaryProof!.id))?.nativeProofs,
  ).toEqual([proof]);
  valid = false;
  expect(await f.current()).toMatchObject({ summary: "", summaryState: { status: "blocked" } });
});
it("lists threads in a snapshot without summary text, so the read needs no open Room", async () => {
  const f = await fixture({ project: true, visible: async () => true, qualified: true });
  await f.fill();
  await f.summary().drain();
  expect((await f.current()).summary).not.toBe("");
  const response = await f.request({ op: "snapshot" });
  const listed = response.snapshot!.threads.find((thread) => thread.id === f.thread.id)!;
  expect(listed.summary).toBe("");
  expect(listed.summaryProof).toBeUndefined();
  const effect = vi.fn(async () => "sent");
  await expect(f.service.withResponseDisclosure(response, {} as never, effect)).resolves.toBe(
    "sent",
  );
});

it("omits a trashed queued message instead of wedging the thread on a source block", async () => {
  const f = await fixture(),
    first = await f.append("Trashed before it was summarized");
  await f.fill(20);
  await f.service.request(
    { op: "messages.delete", id: first.id, expectedVersion: first.version },
    "owner",
  );
  await f.summary().drain();
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0].messages).toHaveLength(20);
  expect(f.calls[0].messages.map((message) => message.id)).not.toContain(first.id);
  expect(await f.current()).toMatchObject({ summary: "Verified summary 1" });
  expect((await f.current()).summaryState?.status).not.toBe("blocked");
});
it("advances the cursor past a batch whose queued messages vanish after the queue read, without a model call", async () => {
  const f = await fixture();
  await f.fill(20);
  const worker = f.summary() as unknown as {
    ports: { message: (id: string) => Promise<unknown> };
    live: (id: string) => Promise<boolean>;
  };
  vi.spyOn(worker.ports, "message").mockResolvedValue(null);
  vi.spyOn(worker, "live").mockResolvedValue(false);
  await f.summary().drain();
  const last = await f.store.db
      .prepare("SELECT max(sequence) AS n FROM assistant_summary_queue")
      .get(),
    state = await f.store.db
      .prepare("SELECT value FROM assistant_summary_states WHERE thread_id=?")
      .get(f.thread.id);
  expect(f.calls).toHaveLength(0);
  expect(JSON.parse(state!.value)).toMatchObject({ cursor: last!.n, pending: false });
  expect((await f.current()).summaryState?.status).toBe("ready");
});
it("reclaims queue rows of purged messages but keeps trashed rows, live artifacts and their replay", async () => {
  const f = await fixture(),
    purged = await f.append("Purged after the retention window"),
    trashed = await f.append("Trashed but still restorable");
  await f.fill(19);
  await f.summary().drain();
  const summarized = await f.current(),
    rowsOf = async (id: string) =>
      Number(
        (
          await f.store.db
            .prepare("SELECT count(*) AS n FROM assistant_summary_queue WHERE message_id=?")
            .get(id)
        )?.n,
      );
  for (const message of [purged, trashed])
    await f.service.request(
      { op: "messages.delete", id: message.id, expectedVersion: message.version },
      "owner",
    );
  await f.service.request({ op: "trash.purge", id: `messages:${purged.id}` }, "owner");
  expect(await rowsOf(purged.id)).toBe(0);
  expect(await rowsOf(trashed.id)).toBe(1);
  expect(await f.summary().proof(f.thread.id, "", summarized.summaryProof!.id)).toMatchObject({
    id: summarized.summaryProof!.id,
  });
  expect(
    await f.store.db.prepare("SELECT count(*) AS n FROM assistant_summary_artifacts").get(),
  ).toMatchObject({ n: 1 });
});
it("drops every summary row of a thread that no longer exists but never a running intent", async () => {
  const f = await fixture();
  await f.fill();
  await f.summary().drain();
  const count = async (table: string) =>
    Number(
      (await f.store.db.prepare(`SELECT count(*) AS n FROM assistant_summary_${table}`).get())?.n,
    );
  await f.store.db
    .prepare(
      'INSERT INTO assistant_summary_intents(id,value) VALUES(\'orphan-running\',\'{"threadId":"gone","status":"running"}\'),(\'orphan-done\',\'{"threadId":"gone","status":"complete"}\')',
    )
    .run();
  await f.store.db
    .prepare(
      "INSERT INTO assistant_summary_artifacts(id,value) VALUES('orphan','{\"threadId\":\"gone\"}')",
    )
    .run();
  await f.store.db
    .prepare("INSERT INTO assistant_summary_requests(id,thread_id) VALUES('orphan-request','gone')")
    .run();
  const live = { queue: await count("queue"), artifacts: (await count("artifacts")) - 1 };
  await f.summary().reclaim();
  expect(await count("queue")).toBe(live.queue);
  expect(await count("artifacts")).toBe(live.artifacts);
  expect(await count("requests")).toBe(0);
  expect(
    await f.store.db
      .prepare("SELECT id FROM assistant_summary_intents WHERE id LIKE 'orphan%'")
      .all(),
  ).toEqual([{ id: "orphan-running" }]);
});

it("backs off and suppresses unchanged source-blocked auto retries without churning public updatedAt", async () => {
  const f = await fixture();
  await f.fill(19);
  const bad = await f.append("Legacy assistant speech", "assistant");
  await f.fill(25);
  await f.summary().drain();
  const initial = (await f.current()).summaryState!;
  expect(initial.status).toBe("blocked");
  const readState = async () =>
    JSON.parse(
      String(
        (await f.store.db
          .prepare("SELECT value FROM assistant_summary_states WHERE thread_id=?")
          .get(f.thread.id))!.value,
      ),
    ) as {
      blocked?: string;
      retryAfter?: number;
      public?: { status: string; message?: string; updatedAt: number };
    };
  const firstState = await readState();
  expect(firstState.blocked).toBe("source");
  expect(firstState.retryAfter).toBeDefined();

  const worker = f.summary() as unknown as {
    ports: { message: (id: string) => Promise<unknown> };
  };
  const messageReads = vi.spyOn(worker.ports, "message");

  // First due check with identical inputs suppresses message re-reads, backs off > 60s, and keeps updatedAt.
  f.advance(60_001);
  await f.summary().drain();
  expect(messageReads).not.toHaveBeenCalled();
  const secondState = await readState();
  expect(secondState.public).toEqual(initial);
  const secondDelay = secondState.retryAfter! - (firstState.retryAfter! + 1);
  expect(secondDelay).toBeGreaterThan(60_000);

  // 60s later is still inside backoff, so nothing runs or changes.
  f.advance(60_000);
  await f.summary().drain();
  expect(messageReads).not.toHaveBeenCalled();
  expect((await readState()).retryAfter).toBe(secondState.retryAfter);
  expect((await f.current()).summaryState).toEqual(initial);

  // Appending another message past the oldest blocked batch does not churn public state or wake retries.
  await f.append("New message past blocked batch");
  expect((await f.current()).summaryState).toEqual(initial);
  expect((await readState()).blocked).toBe("source");

  // Backoff grows exponentially across unchanged retries, is bounded, and persists across restart.
  const delays: number[] = [secondDelay];
  let lastCheck = firstState.retryAfter! - 60_000;
  for (let step = 0; step < 10; step++) {
    const stateBefore = await readState();
    f.advance(stateBefore.retryAfter! - f.ports.now!() + 1);
    const attemptAt = f.ports.now!();
    await f.summary().drain();
    const stateAfter = await readState();
    expect(stateAfter.public).toEqual(initial);
    // Access to a project can recover without any change to the message or its version.
    if (attemptAt - lastCheck >= 6 * 60 * 60_000) {
      expect(messageReads).toHaveBeenCalledTimes(20);
      lastCheck = attemptAt;
      messageReads.mockClear();
    } else {
      expect(messageReads).not.toHaveBeenCalled();
    }
    delays.push(stateAfter.retryAfter! - attemptAt);
  }
  expect(lastCheck).toBeGreaterThan(firstState.retryAfter!);
  expect(delays[1]).toBeGreaterThan(delays[0]);
  expect(delays.at(-1)!).toBe(6 * 60 * 60_000);
  await f.restart();
  expect((await f.current()).summaryState).toEqual(initial);

  // Deleting the offending message restores automatic summarization immediately without waiting for backoff.
  await f.service.request(
    { op: "messages.delete", id: bad.id, expectedVersion: bad.version },
    "owner",
  );
  await f.summary().drain();
  expect(f.calls).toHaveLength(1);
  expect((await f.current()).summary).toBe("Verified summary 1");
  expect((await f.current()).summaryState?.status).not.toBe("blocked");
  messageReads.mockRestore();
});

it("preserves public updatedAt on legacy unkeyed source-blocked rows and recovers when unproven summary is cleared", async () => {
  const f = await fixture();
  await f.fill(20);
  const thread = await f.current();
  await f.service.request(
    {
      op: "threads.summary",
      threadId: thread.id,
      expectedVersion: thread.version,
      summary: "Unproven legacy summary",
    },
    "assistant",
  );
  const legacyUpdatedAt = 12345;
  await f.store.db
    .prepare(
      "INSERT INTO assistant_summary_states(thread_id,value) VALUES(?,?) ON CONFLICT(thread_id) DO UPDATE SET value=excluded.value",
    )
    .run(
      thread.id,
      JSON.stringify({
        cursor: 0,
        epoch: 0,
        pending: false,
        blocked: "source",
        retryAfter: 1,
        public: {
          status: "blocked",
          message:
            "The existing summary has no verified source artifact. Clear or replace it explicitly before refreshing.",
          updatedAt: legacyUpdatedAt,
        },
      }),
    );
  await f.summary().drain();
  const afterUpgrade = JSON.parse(
    String(
      (await f.store.db
        .prepare("SELECT value FROM assistant_summary_states WHERE thread_id=?")
        .get(thread.id))!.value,
    ),
  ) as { sourceKey?: string; public?: { updatedAt: number } };
  expect(afterUpgrade.sourceKey).toBeTruthy();
  expect(afterUpgrade.public?.updatedAt).toBe(legacyUpdatedAt);

  // Clearing the unproven summary is a meaningful input change that immediately unblocks summarization.
  const latest = await f.current();
  await f.service.request(
    {
      op: "threads.summary",
      threadId: latest.id,
      expectedVersion: latest.version,
      summary: "",
    },
    "assistant",
  );
  await f.summary().drain();
  expect(f.calls).toHaveLength(1);
  expect((await f.current()).summary).toBe("Verified summary 1");
});

it("allows manual retry during source-block backoff and resumes bounded backoff if still blocked", async () => {
  const f = await fixture();
  await f.fill(19);
  await f.append("Legacy assistant speech", "assistant");
  await f.summary().drain();
  const initial = (await f.current()).summaryState!;
  expect(initial.status).toBe("blocked");

  // Push into backoff beyond 60s.
  f.advance(60_001);
  await f.summary().drain();
  const backedOff = JSON.parse(
    String(
      (await f.store.db
        .prepare("SELECT value FROM assistant_summary_states WHERE thread_id=?")
        .get(f.thread.id))!.value,
    ),
  ) as { retryAfter: number };

  // Manual retry bypasses backoff immediately and re-runs source validation.
  const worker = f.summary() as unknown as {
    ports: { message: (id: string) => Promise<unknown> };
  };
  const messageReads = vi.spyOn(worker.ports, "message");
  await f.request({
    op: "threads.summary.refresh",
    threadId: f.thread.id,
    requestId: "manual-during-backoff",
  });
  await f.summary().drain();
  expect(messageReads.mock.calls.length).toBeGreaterThan(0);
  const afterManual = (await f.current()).summaryState!;
  expect(afterManual.status).toBe("blocked");
  expect(afterManual.updatedAt).toBeGreaterThan(initial.updatedAt);

  // Subsequent automatic retry does not stay stuck in manual mode and backs off without re-reading messages.
  messageReads.mockClear();
  f.advance(60_001);
  await f.summary().drain();
  expect(messageReads).not.toHaveBeenCalled();
  expect((await f.current()).summaryState).toEqual(afterManual);
  expect(backedOff.retryAfter).toBeGreaterThan(0);
  messageReads.mockRestore();
});

it("batches snapshot thread listing projections in readScope without N+1 or duplicate state loads", async () => {
  const f = await fixture({ project: true, visible: async () => true, qualified: true });
  // Open 7 additional project threads (+ global + fixture project = 9 total, 0 summaries).
  for (let i = 0; i < 7; i++) {
    const extra = await f.store.addProject(join(f.project.cwd, `extra-${i}`), `Extra ${i}`);
    await f.request({ op: "threads.open", projectId: extra.id });
  }

  const stateQueries: { sql: string; inReadScope: boolean }[] = [];
  let readScopeDepth = 0;
  const origReadScope = f.store.db.readScope.bind(f.store.db);
  const readScopeSpy = vi
    .spyOn(f.store.db, "readScope")
    .mockImplementation(async (work, signal) => {
      readScopeDepth++;
      try {
        return await origReadScope(work, signal);
      } finally {
        readScopeDepth--;
      }
    });
  const origPrepare = f.store.db.prepare.bind(f.store.db);
  const prepareSpy = vi.spyOn(f.store.db, "prepare").mockImplementation((sql: string) => {
    if (sql.includes("assistant_summary_states"))
      stateQueries.push({ sql, inReadScope: readScopeDepth > 0 });
    return origPrepare(sql);
  });

  const snap = await f.request({ op: "snapshot" });
  expect(snap.snapshot!.threads).toHaveLength(9);
  expect(stateQueries).toHaveLength(1);
  expect(stateQueries[0].inReadScope).toBe(true);

  // Now create a verified summary on one thread and an unproven legacy summary on another.
  await f.fill(20);
  await f.summary().drain();
  const legacyThread = snap.snapshot!.threads.find((t) => t.id !== f.thread.id)!;
  await f.service.request(
    {
      op: "threads.summary",
      threadId: legacyThread.id,
      expectedVersion: legacyThread.version,
      summary: "Unverified legacy summary",
    },
    "assistant",
  );

  stateQueries.length = 0;
  const artifactQueries: string[] = [];
  prepareSpy.mockImplementation((sql: string) => {
    if (sql.includes("assistant_summary_states"))
      stateQueries.push({ sql, inReadScope: readScopeDepth > 0 });
    if (sql.includes("assistant_summary_artifacts")) artifactQueries.push(sql);
    return origPrepare(sql);
  });

  const snapWithSummaries = await f.request({ op: "snapshot" });
  const verifiedListed = snapWithSummaries.snapshot!.threads.find((t) => t.id === f.thread.id)!;
  const legacyListed = snapWithSummaries.snapshot!.threads.find((t) => t.id === legacyThread.id)!;
  expect(verifiedListed.summary).toBe("");
  expect(verifiedListed.summaryProof).toBeUndefined();
  expect(verifiedListed.summaryState?.status).toBe("ready");
  expect(legacyListed.summary).toBe("");
  expect(legacyListed.summaryProof).toBeUndefined();
  expect(legacyListed.summaryState?.status).toBe("blocked");
  // Exactly one batched state query and one batched artifact query, all in readScope.
  expect(stateQueries).toHaveLength(1);
  expect(stateQueries[0].inReadScope).toBe(true);
  expect(artifactQueries).toHaveLength(1);

  // Retargeting the project invalidates the verified summary's listing badge to blocked.
  await f.store.withProjectIdentityWrite(() =>
    f.store.db
      .prepare("UPDATE projects SET cwd=? WHERE id=?")
      .run(`${f.project.cwd}-retargeted`, f.project.id)
      .then(() => undefined),
  );
  const snapAfterRetarget = await f.request({ op: "snapshot" });
  const retargetedListed = snapAfterRetarget.snapshot!.threads.find((t) => t.id === f.thread.id)!;
  expect(retargetedListed.summary).toBe("");
  expect(retargetedListed.summaryState?.status).toBe("blocked");

  prepareSpy.mockRestore();
  readScopeSpy.mockRestore();
});

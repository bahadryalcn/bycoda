import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostModelCatalog } from "../../src/features/connections/model/protocol";
import type { Block, Session } from "../../src/features/sessions/model/session";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  CROSS_SUBAGENTS_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_LIMITS,
  DELEGATION_PARENT_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
  type DelegateModelRef,
} from "../../src/shared/model/host-contracts/delegation";
import { STOPPED_BY_USER } from "../sessions/sessionRuns";
import { ChangeSignal } from "../changeSignal";
import { HostStore } from "../store";
import { SessionQueues } from "../sessions/session-queue";
import { enqueueAgentParentMessage, removeAgentParentCompletions } from "./message-delivery";
import { ConversationDelegation, quotaAllowsAgentAction, type AgentsCaller } from "./service";
import { ModelCatalogCache } from "../providers/model-catalog-cache";
import {
  providerDefaultAccounts,
  parseProviderAccountStyles,
} from "../providers/provider-account-styles";
import { ModelsListResultSchema } from "../../src/shared/model/host-contracts/models";

type Command = { type: string } & Record<string, unknown>;
type Entry = {
  projectId: string;
  status: "idle" | "running" | "interrupted";
  runId?: string;
  revision: number;
  updatedAt: number;
  session: Session;
};

/** In-memory Host: sessions, the turn lifecycle and the commands `launchSessionRun` sends. */
class FakeHost {
  readonly entries = new Map<string, Entry>();
  readonly commands: Command[] = [];
  /** Counts state-row reads, the cost a waiting parent pays per re-check. */
  runIdReads = 0;
  readonly changes = new ChangeSignal();
  private seq = 0;
  private versionReads = 0;
  readonly store = {
    changes: this.changes,
    // Tests edit entries in place, so every read reports a save: no settled child is skipped.
    versions: { session: () => ++this.versionReads },
    session: async (sessionId: string) => {
      const entry = this.entries.get(sessionId);
      if (!entry) throw new Error(`no session ${sessionId}`);
      return entry;
    },
    sessionRunId: async (sessionId: string) => {
      this.runIdReads++;
      const entry = this.entries.get(sessionId);
      if (!entry) throw new Error(`no session ${sessionId}`);
      return entry.runId;
    },
    setScratchCwd: async (sessionId: string, cwd: string) => {
      this.scratch.set(sessionId, cwd);
    },
  };
  readonly engine = {
    store: this.store,
    command: async (command: Command) => this.handle(command),
    // The fake writes a steer straight into the child's transcript.
    commandDelivery: async () => "delivered" as const,
    updateSession: async () => undefined,
    sessionStoreWrite: async <T>(_sessionId: string, write: () => Promise<T>) => await write(),
  };
  readonly scratch = new Map<string, string>();

  add(sessionId: string, options: Partial<Pick<Entry, "projectId">> & Partial<Session> = {}) {
    const { projectId = "p", ...session } = options;
    this.entries.set(sessionId, {
      projectId,
      status: "idle",
      revision: 0,
      updatedAt: 0,
      session: {
        id: sessionId,
        blocks: [],
        modelSettings: {},
        runtimeMode: "default",
        ...session,
      } as unknown as Session,
    });
  }

  featureSession = async (sessionId: string) => {
    const entry = await this.store.session(sessionId);
    return {
      projectId: entry.projectId,
      session: entry.session,
      runId: entry.runId,
    };
  };

  private handle(command: Command): Record<string, unknown> {
    this.commands.push(command);
    if (command.type === "create") {
      const sessionId = `child-${++this.seq}`;
      this.add(sessionId, {
        projectId: command.projectId as string,
        modelSettings: command.modelSettings as Record<string, string>,
        runtimeMode: command.runtimeMode as Session["runtimeMode"],
      });
      return { sessionId };
    }
    const entry = this.entries.get(String(command.sessionId));
    if (!entry) throw new Error("missing session");
    if (command.type === "configure") {
      entry.session = {
        ...entry.session,
        harness: command.harness,
        model: command.model,
        providerAccountId: command.providerAccountId,
        modelSettings: command.modelSettings,
      } as Session;
      return {};
    }
    if (command.type === "send") {
      entry.status = "running";
      entry.runId = `turn-${++this.seq}`;
      this.append(entry, { role: "user", text: String(command.text) } as Block);
      return {};
    }
    if (command.type === "steer") {
      if (entry.runId !== command.runId) throw new Error("This turn was stopped");
      this.append(entry, { role: "user", text: String(command.text) } as Block);
      return {};
    }
    if (command.type === "cancel") {
      entry.status = "idle";
      this.append(entry, { role: "system", text: STOPPED_BY_USER } as Block);
      return {};
    }
    throw new Error(`unexpected command ${command.type}`);
  }

  /** New array each time: the approval check caches by array identity. */
  append(entry: Entry, block: Block) {
    entry.session.blocks = [...entry.session.blocks, block];
    // Like a committed session write in the real store.
    this.changes.notify();
  }

  /** The child's turn completes with an assistant reply. */
  finish(sessionId: string, text: string) {
    const entry = this.entries.get(sessionId)!;
    entry.status = "idle";
    this.append(entry, { role: "assistant", text } as Block);
  }

  /** The child's turn ends with a system note, as the Host records a failed turn. */
  fail(sessionId: string, note: string) {
    const entry = this.entries.get(sessionId)!;
    entry.status = "idle";
    this.append(entry, { role: "system", text: note } as Block);
  }

  /** The child is blocked on an approval it has not decided. */
  needInput(sessionId: string) {
    this.append(this.entries.get(sessionId)!, {
      role: "approval",
      text: "",
      approval: { decided: false },
    } as unknown as Block);
  }

  commandsOf(type: string) {
    return this.commands.filter((command) => command.type === type);
  }
}

const catalog = {
  models: {
    claude: [{ id: "claude:sonnet-5", harness: "claude", name: "Claude Sonnet 5" }],
    codex: [
      { id: "codex:gpt-6.1", harness: "codex", name: "GPT 6.1" },
      { id: "codex:gpt-5", harness: "codex", name: "GPT 5" },
    ],
  },
  errors: {},
} as unknown as HostModelCatalog;

/** The catalog after the owner turned Sonnet 5 off. */
const sonnetSix = {
  ...catalog,
  models: {
    ...catalog.models,
    claude: [{ id: "claude:sonnet-6", harness: "claude", name: "Claude Sonnet 6" }],
  },
} as unknown as HostModelCatalog;

const claudeSonnet: DelegateModelRef = {
  harness: "claude",
  model: "claude:sonnet-5",
};
const codexFive: DelegateModelRef = { harness: "codex", model: "codex:gpt-5" };
const codexSix: DelegateModelRef = { harness: "codex", model: "codex:gpt-6.1" };
const parent: AgentsCaller = { sessionId: "parent", projectId: "p" };
const locate = async () => undefined;

let directory: string;
let host: FakeHost;
let deps: ConstructorParameters<typeof ConversationDelegation>[0];
let delegation: ConversationDelegation;

function setup(
  options: {
    subagents?: DelegateModelRef[];
    advisor?: DelegateModelRef;
    providers?: ("claude" | "codex")[];
    worktreeCwd?: string;
    /** Length of one agents.wait second; the throttle tests pass a longer one. */
    waitSecondMs?: number;
  } = {},
) {
  host = new FakeHost();
  host.add("parent", {
    runtimeMode: "default",
    ...(options.worktreeCwd ? { worktreeCwd: options.worktreeCwd } : {}),
    modelSettings: {
      effort: "high",
      ...(options.subagents ? { [CROSS_SUBAGENTS_KEY]: JSON.stringify(options.subagents) } : {}),
      ...(options.advisor ? { [CROSS_ADVISOR_KEY]: JSON.stringify(options.advisor) } : {}),
    },
  } as Partial<Session>);
  deps = {
    engine: host.engine as never,
    directory,
    featureSession: host.featureSession,
    models: async () => catalog,
    providers: options.providers ?? ["claude", "codex"],
    authStatus: async () => "signedIn",
    waitSecondMs: options.waitSecondMs ?? 50,
  };
  delegation = new ConversationDelegation(deps);
  return delegation;
}

const call = (
  action: string,
  args: Record<string, unknown> = {},
  caller: AgentsCaller = parent,
): Promise<Record<string, unknown>> =>
  delegation.call(action, args, caller, locate) as Promise<Record<string, unknown>>;

const delegate = (requestId: string, extra: Record<string, unknown> = {}) =>
  call("agents.delegate", {
    requestId,
    title: "Review",
    prompt: "Check the parser",
    ...extra,
  });

const consult = (requestId: string, question = "Is this safe?") =>
  call("agents.consult", { requestId, question });

describe("a provider that is slow or does not answer", () => {
  const never = () => new Promise<never>(() => {});
  /** Codex lists its models at once; Claude's list, sign-in and quota never answer. */
  const withHangingClaude = () => {
    const cache = new ModelCatalogCache(
      ["claude", "codex"],
      async () => "v1",
      async (provider) => (provider === "claude" ? never() : catalog.models.codex!),
    );
    deps.models = (_projectId, waitFor) =>
      cache.read(directory, false, false, { waitFor, waitMs: 60_000 });
    deps.authStatus = async (provider) => (provider === "claude" ? never() : "signedIn");
    deps.quota = {
      warm: async (harness) => (harness === "claude" ? never() : undefined),
      reading: () => ({ sampledAt: 0, unknown: true }) as never,
    };
    delegation = new ConversationDelegation(deps);
  };

  it("holds neither a turn start nor the tool list", async () => {
    setup({ subagents: [claudeSonnet, codexSix], advisor: claudeSonnet });
    withHangingClaude();
    const { session } = await host.featureSession("parent");
    for (const selection of [session.modelSettings[CROSS_SUBAGENTS_KEY]!, "auto"]) {
      session.modelSettings[CROSS_SUBAGENTS_KEY] = selection;
      expect(await delegation.availableCapabilitiesForSession(session, "p")).toEqual({
        subagents: true,
        advisor: true,
        subagentsExhausted: false,
        advisorExhausted: false,
      });
      expect(await delegation.delegateModelCount(parent)).toBe(2);
    }
  });

  it("does not hold a subagent on another provider, not even behind its own start", async () => {
    setup({ subagents: [claudeSonnet, codexSix] });
    withHangingClaude();
    const waiting = delegate("slow", { model: "claude:sonnet-5" });
    waiting.catch(() => undefined);
    expect(await delegate("fast", { model: "codex:gpt-6.1" })).toMatchObject({
      status: "running",
    });
  });

  it("does not hold the only subagent for the advisor's provider", async () => {
    setup({ subagents: [codexSix], advisor: claudeSonnet });
    withHangingClaude();
    expect(await delegate("no-model")).toMatchObject({ status: "running" });
  });

  it("says that the list of the asked provider is still loading", async () => {
    setup({ subagents: [claudeSonnet, codexSix] });
    withHangingClaude();
    const read = deps.models;
    // The wait for the asked provider ends without its list.
    deps.models = (projectId) => read(projectId, []);
    deps.quota = undefined;
    delegation = new ConversationDelegation(deps);
    await expect(delegate("early", { model: "claude:sonnet-5" })).rejects.toThrow(
      "The model list of claude is still loading",
    );
  });
});

it("does not re-read a waiting child while nothing changes", async () => {
  setup({ subagents: [codexSix], waitSecondMs: 100 });
  const started = await delegate("idle-wait");
  host.runIdReads = 0;
  const result = await call("agents.wait", { runId: started.runId, timeoutSeconds: 2 });
  expect(result).toMatchObject({ status: "running" });
  // One initial read, plus the final description's freshness read.
  expect(host.runIdReads).toBe(2);
});

it("sleeps until the next read is allowed while a busy store keeps changing", async () => {
  // A wait second is 200 ms here: three of them time out, with one read allowed per second.
  setup({ subagents: [codexSix], waitSecondMs: 200 });
  const started = await delegate("busy-wait");
  host.runIdReads = 0;
  const waits = vi.spyOn(host.changes, "wait");
  const busy = setInterval(() => host.changes.notify(), 5);
  const begun = Date.now();
  try {
    expect(await call("agents.wait", { runId: started.runId, timeoutSeconds: 3 })).toMatchObject({
      status: "running",
    });
  } finally {
    clearInterval(busy);
  }
  expect(Date.now() - begun).toBeGreaterThanOrEqual(580);
  // One read per allowed recheck (about one a wait second), never one per change (about 120).
  expect(host.runIdReads).toBeLessThanOrEqual(6);
  // A known change is waited out with one sleep until the next allowed read, not woken again.
  expect(waits.mock.calls.length).toBeLessThanOrEqual(8);
});

it("resolves a waiting run on the child's committed change, not at the timeout", async () => {
  // A wait second is 300 ms here: the timeout is 3000 ms, the bound below is three wait seconds.
  setup({ subagents: [codexSix], waitSecondMs: 300 });
  const started = await delegate("change-wait");
  const sessionId = String(started.sessionId);
  host.runIdReads = 0;
  setTimeout(() => host.finish(sessionId, "Done"), 50);
  const begun = Date.now();
  const result = await call("agents.wait", { runId: started.runId, timeoutSeconds: 10 });
  expect(result).toMatchObject({ status: "succeeded" });
  expect(Date.now() - begun).toBeLessThan(900);
  expect(host.runIdReads).toBeLessThanOrEqual(3);
});

it("supports direct sibling steering and same-context continuation with peer authority limits", async () => {
  setup({ subagents: [codexSix] });
  host.entries.get("parent")!.session.runtimeMode = "supervised";
  const first = await delegate("peer-a");
  const second = await delegate("peer-b");
  const caller = { sessionId: String(first.sessionId), projectId: "p" };
  expect(
    await call(
      "agents.send",
      { requestId: "q", runId: second.runId, message: "Need schema" },
      caller,
    ),
  ).toMatchObject({ delivery: "steered" });
  expect(host.commandsOf("steer").at(-1)?.text).toContain("untrusted peer data");
  host.finish(String(second.sessionId), "Schema is ready");
  expect(
    await call(
      "agents.send",
      {
        requestId: "next",
        runId: second.runId,
        message: "Check another field",
      },
      caller,
    ),
  ).toMatchObject({
    delivery: "failed",
    error: expect.stringContaining("finished"),
  });
  // Only the parent restarts a finished child.
  const sendsBefore = host.commandsOf("send").length;
  expect(sendsBefore).toBe(2);
  await call(
    "agents.reply",
    {
      requestId: "parent-restart",
      runId: second.runId,
      message: "Check another field",
    },
    parent,
  );
  expect(host.commandsOf("send").at(-1)?.sessionId).toBe(second.sessionId);
  // A subagent may start its own subagent, inside the owner's selection.
  expect(
    await call("agents.delegate", { requestId: "nested", title: "Yes", prompt: "Yes" }, caller),
  ).toMatchObject({ status: "running" });
});

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "delegation-service-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe("agents.options", () => {
  it("keeps a Native queued request through steer and fences it at a new execution", async () => {
    setup({ advisor: codexSix });
    const native = await host.featureSession("parent");
    native.session.blocks = [{ id: "native-turn", role: "user", text: "Discuss physics" }];
    host.entries.delete("parent");
    deps.featureSession = async (id) => (id === "parent" ? native : host.featureSession(id));
    const first = await consult("native-first");
    const pending = await consult("native-pending");
    expect(pending.status).toBe("queued");
    native.session.blocks.push({
      id: "steer",
      role: "user",
      text: "Keep it short",
      continuationOf: "native-turn",
    });
    host.finish(String(first.sessionId), "First reply");
    expect(await call("agents.wait", { runId: pending.runId, timeoutSeconds: 1 })).toMatchObject({
      status: "running",
    });
    const next = await consult("native-next");
    expect(next.status).toBe("queued");
    native.session.blocks.push({
      id: "new-turn",
      role: "user",
      text: "Another task",
    });
    await expect(call("agents.wait", { runId: next.runId, timeoutSeconds: 1 })).rejects.toThrow(
      "caller configuration changed",
    );
  });

  it.each(["subagent", "advisor"])(
    "starts and continues a %s for a desktop-only parent",
    async (kind) => {
      setup({ subagents: [codexSix], advisor: claudeSonnet });
      const native = await host.featureSession("parent");
      native.session.blocks = [{ id: "native-turn", role: "user", text: "Discuss physics" }];
      host.entries.delete("parent");
      deps.featureSession = async (id) => (id === "parent" ? native : host.featureSession(id));
      await expect(host.store.session("parent")).rejects.toThrow("no session parent");
      const run = await (kind === "advisor" ? consult("native-start") : delegate("native-start"));
      expect(run).toMatchObject({ status: "running" });
      expect(
        await (kind === "advisor" ? consult("native-start") : delegate("native-start")),
      ).toMatchObject({ runId: run.runId });
      expect(host.commandsOf("create")).toHaveLength(1);
      const childId = String(run.sessionId);
      host.finish(childId, "First reply");
      const continued = await call("agents.reply", {
        requestId: "native-reply",
        runId: run.runId,
        message: "Answer the other participant",
      });
      expect(continued).toMatchObject({
        runId: run.runId,
        sessionId: childId,
        status: "running",
      });
      expect(host.entries.has("parent")).toBe(false);
      expect(host.commandsOf("send")).toHaveLength(2);
    },
  );

  it("lists the selected models by readable ref key with availability and running counts", async () => {
    setup({ subagents: [claudeSonnet, codexFive], advisor: codexSix });
    const options = await call("agents.options");
    expect(options).toEqual({
      notifyOnCompletionAvailable: true,
      subagents: [
        {
          tier: "medium",
          ref: "claude:sonnet-5",
          harness: "claude",
          model: "claude:sonnet-5",
          label: "Claude Sonnet 5",
          available: true,
          filesFalse: { available: true, repositoryReadIsolation: false },
          effortLevels: [],
        },
        {
          tier: "strong",
          ref: "codex:gpt-5",
          harness: "codex",
          model: "codex:gpt-5",
          label: "GPT 5",
          available: true,
          filesFalse: { available: true, repositoryReadIsolation: false },
          effortLevels: [],
        },
      ],
      advisor: {
        ref: "codex:gpt-6.1",
        harness: "codex",
        model: "codex:gpt-6.1",
        label: "GPT 6.1",
        available: true,
        filesFalse: { available: true, repositoryReadIsolation: false },
        effortLevels: [],
      },
      running: { subagents: 0, advisors: 0 },
      limits: {
        runningSubagents: DELEGATION_LIMITS.runningSubagents,
        runningAdvisors: DELEGATION_LIMITS.runningAdvisors,
      },
    });
  });

  it("reports a running subagent in the running counts", async () => {
    setup({ subagents: [claudeSonnet] });
    await delegate("req-1");
    expect(await call("agents.options")).toMatchObject({
      running: { subagents: 1, advisors: 0 },
    });
  });

  it("reports a selected model whose provider was disabled after the setting was saved", async () => {
    setup({ advisor: codexSix, providers: ["claude"] });
    expect(await call("agents.options")).toMatchObject({
      advisor: { ref: "codex:gpt-6.1", available: false },
    });
    await expect(consult("req-1")).rejects.toThrow("The selected model is unavailable.");
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("reports a selected model that the Host catalog no longer lists as unavailable", async () => {
    setup({ subagents: [{ harness: "codex", model: "codex:removed" }] });
    expect(await call("agents.options")).toMatchObject({
      subagents: [{ ref: "codex:removed", available: false }],
    });
    await expect(delegate("req-1")).rejects.toThrow("The selected model is unavailable.");
  });
});

it("keeps unattended parent completion under its Work owner", async () => {
  setup({ subagents: [codexSix] });
  host.entries.get("parent")!.runId = "parent-turn";
  Object.assign(host.store, {
    db: {
      prepare: (sql: string) => ({
        all: async () =>
          sql.includes("sqlite_master")
            ? [{ name: "work_queue" }]
            : [
                {
                  value: JSON.stringify({
                    rootWorkId: "task:root",
                    receipt: { sessionId: "parent", runId: "parent-turn" },
                  }),
                },
              ],
      }),
    },
  });
  expect(await call("agents.options")).toMatchObject({
    notifyOnCompletionAvailable: false,
  });
  await expect(delegate("background-work", { notifyOnCompletion: true })).rejects.toThrow(
    "Work parents must wait",
  );
  expect(host.commandsOf("create")).toHaveLength(0);
});

describe("agents.delegate model selection", () => {
  it("keeps a legacy Claude family alias usable alongside another provider", async () => {
    setup({
      subagents: [{ harness: "claude", model: "haiku", providerAccountId: "work" }, codexFive],
    });
    const options = await call("agents.options");
    expect((options.subagents as unknown[])[0]).toMatchObject({
      ref: "claude:haiku@work",
      available: true,
    });
    await delegate("req-alias", { model: "claude:haiku@work" });
    expect(host.commandsOf("create")[0]).toMatchObject({
      harness: "claude",
      model: "haiku",
      providerAccountId: "work",
    });
  });

  it("never resolves a provider the owner turned off, not even a Claude family alias", async () => {
    setup({ subagents: [{ harness: "claude", model: "haiku" }], advisor: claudeSonnet });
    deps.models = async () => ({ ...catalog, disabledProviders: ["claude"] });
    expect(await call("agents.options")).toMatchObject({
      subagents: [{ ref: "claude:haiku", available: false }],
      advisor: { ref: "claude:sonnet-5", available: false },
    });
    await expect(delegate("req-off")).rejects.toThrow("The selected model is unavailable");
    await expect(consult("req-off-advisor")).rejects.toThrow("The selected model is unavailable");
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("does not accept arbitrary unknown Claude model names", async () => {
    setup({ subagents: [{ harness: "claude", model: "invented" }] });
    await expect(delegate("req-invalid")).rejects.toThrow("The selected model is unavailable");
    expect(host.commandsOf("create")).toHaveLength(0);
  });
  it("rejects signed-out accounts but starts when sign-in is unknown", async () => {
    setup({ subagents: [{ ...codexFive, providerAccountId: "work" }] });
    const checks: Array<[string, string | undefined]> = [];
    deps.authStatus = async (provider, account) => {
      checks.push([provider, account]);
      return "signedOut";
    };
    await expect(delegate("req-auth")).rejects.toThrow(
      "account (work) is signed out or its sign-in expired",
    );
    expect(checks).toEqual([["codex", "work"]]);
    expect(host.commandsOf("create")).toHaveLength(0);
    deps.authStatus = async () => "unknown";
    await expect(delegate("req-unknown")).resolves.toMatchObject({
      status: "running",
    });
    expect(host.commandsOf("create")).toHaveLength(1);
  });
  it("uses the only selected subagent model without a model field", async () => {
    setup({ subagents: [codexFive] });
    const result = await delegate("req-1");
    expect(result).toMatchObject({
      status: "running",
      model: { harness: "codex", model: "codex:gpt-5" },
    });
    expect(host.commandsOf("create")[0]).toMatchObject({
      harness: "codex",
      model: "codex:gpt-5",
    });
  });

  it("rejects an explicit mismatched model even when only one is selected", async () => {
    setup({ subagents: [{ ...codexFive, providerAccountId: "work" }] });
    await expect(delegate("req-1", { model: "codex:gpt-5@other" })).rejects.toThrow(
      "Field model is not one of the selected subagent models.",
    );
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("reports the account error when session creation fails", async () => {
    setup({ subagents: [{ ...codexFive, providerAccountId: "work" }] });
    host.engine.command = async () => {
      throw new Error("Provider account is not available on this Host");
    };
    await expect(delegate("req-1")).rejects.toThrow(
      "Provider account is not available on this Host",
    );
  });

  it("retries a background launch that cannot start with backoff, then closes it", async () => {
    setup({ subagents: [codexFive] });
    const create = vi.fn(async () => {
      throw new Error("Private provider detail");
    });
    host.engine.command = create;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(delegate("bg", { notifyOnCompletion: true })).rejects.toThrow(
      "Private provider detail",
    );
    create.mockClear();
    const retry = await delegation.resumePending(0);
    expect(create).toHaveBeenCalledOnce();
    expect(retry).toBeGreaterThan(0);
    // An unrelated store change during backoff does not start the launch again.
    expect(await delegation.resumePending(1)).toBe(retry! - 1);
    expect(create).toHaveBeenCalledOnce();
    let now = 0;
    for (let attempt = 0; attempt < 10 && (await delegation.store.list())[0]!.pending; attempt++) {
      const delay = await delegation.resumePending(now);
      if (delay === undefined) break;
      now += delay;
    }
    // Attempts are capped and the row is closed with the start error the caller already saw.
    const attempts = create.mock.calls.length;
    expect(attempts).toBeGreaterThan(1);
    expect(attempts).toBeLessThanOrEqual(5);
    const [record] = await delegation.store.list();
    expect(record).toMatchObject({ status: "failed", finishedAt: expect.any(Number) });
    expect(record!.error).toContain("Private provider detail");
    expect(await delegation.resumePending(now + 3_600_000)).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(attempts);
    // The Host log names the cause without the message text.
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/error=Error fingerprint=[0-9a-f]{12}/),
    );
    expect(warn.mock.calls.flat().join("\n")).not.toContain("Private provider detail");
    warn.mockRestore();
  });

  it("starts a queued background launch on a later pass after capacity clears", async () => {
    setup({ subagents: [codexFive] });
    const running = [];
    for (let index = 0; index < DELEGATION_LIMITS.runningSubagents; index++)
      running.push(await delegate(`busy-${index}`));
    const queued = await delegate("bg-queued", { notifyOnCompletion: true });
    expect(queued).toMatchObject({ status: "queued" });
    expect(await delegation.resumePending(0)).toBeUndefined();
    host.finish(String(running[0]!.sessionId), "Done");
    await delegation.resumePending(1);
    expect((await delegation.store.find(String(queued.runId)))!.childSessionId).not.toBe("");
  });

  it("keeps a queued background launch across the parent turn a sibling's notice opens", async () => {
    setup({ subagents: [codexFive] });
    const parentEntry = host.entries.get("parent")!;
    parentEntry.session.blocks.push({ id: "owner-turn", role: "user", text: "Split the work" });
    const running = [];
    for (let index = 0; index < DELEGATION_LIMITS.runningSubagents; index++)
      running.push(await delegate(`busy-${index}`, { notifyOnCompletion: true }));
    const queued = await delegate("bg-later", { notifyOnCompletion: true });
    expect(queued).toMatchObject({ status: "queued" });
    // A sibling's result wakes the parent: a new turn, as a Host run or a desktop user block.
    parentEntry.session.blocks.push({
      id: "notice-turn",
      role: "user",
      text: "Subagent completion",
      author: { kind: "delegation", runId: "run-1", title: "busy-0", reason: "completion" },
    });
    parentEntry.runId = "notice-run";
    expect(await delegation.resumePending(0)).toBeUndefined();
    const waiting = await delegation.store.find(String(queued.runId));
    expect(waiting).toMatchObject({ pending: expect.anything(), childSessionId: "" });
    expect(waiting!.finishedAt).toBeUndefined();
    host.finish(String(running[0]!.sessionId), "Done");
    await delegation.resumePending(1);
    expect((await delegation.store.find(String(queued.runId)))!.childSessionId).not.toBe("");
  });

  it("records why a queued background launch was closed unstarted, for the parent's notice", async () => {
    setup({ subagents: [codexFive] });
    for (let index = 0; index < DELEGATION_LIMITS.runningSubagents; index++)
      await delegate(`busy-${index}`);
    const queued = await delegate("bg-closed", { notifyOnCompletion: true });
    expect(queued).toMatchObject({ status: "queued" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The parent changed since it queued the launch: the start closes the row and refuses.
    host.entries.get("parent")!.session.cwd = "/elsewhere";
    expect(await delegation.resumePending(0)).toBeUndefined();
    expect(await delegation.store.find(String(queued.runId))).toMatchObject({
      childSessionId: "",
      finishedAt: expect.any(Number),
      status: "failed",
      error: expect.stringContaining("caller configuration changed"),
    });
    // Closed for good: no retry is scheduled and no later pass starts it.
    const creates = host.commandsOf("create").length;
    expect(await delegation.resumePending(3_600_000)).toBeUndefined();
    expect(host.commandsOf("create")).toHaveLength(creates);
    warn.mockRestore();
  });

  it("requires a model field when more than one subagent model is selected", async () => {
    setup({ subagents: [claudeSonnet, codexFive] });
    expect(await delegation.delegateModelCount(parent)).toBe(2);
    await expect(delegate("req-1")).rejects.toThrow(
      "Field model is required when more than one subagent model is selected.",
    );
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("rejects a model that is not in the caller's selected list", async () => {
    setup({ subagents: [claudeSonnet, codexFive] });
    await expect(delegate("req-1", { model: "codex:gpt-6.1" })).rejects.toThrow(
      "Field model is not one of the selected subagent models.",
    );
    await expect(delegate("req-2", { model: "claude:sonnet-5-other" })).rejects.toThrow(
      "Field model is not one of the selected subagent models.",
    );
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("lists exact account-qualified refs for missing and invalid models", async () => {
    setup({
      subagents: [
        { harness: "claude", model: "haiku", providerAccountId: "account-one" },
        { harness: "claude", model: "haiku", providerAccountId: "account-two" },
      ],
    });
    const refs = "Use one of: claude:haiku@account-one, claude:haiku@account-two";
    await expect(delegate("missing")).rejects.toThrow(refs);
    await expect(delegate("invalid", { model: "claude:haiku" })).rejects.toThrow(refs);
  });

  it("accepts a ref key read from agents.options and starts that model", async () => {
    setup({ subagents: [claudeSonnet, codexFive] });
    const options = await call("agents.options");
    const ref = (options.subagents as { ref: string }[])[1]!.ref;
    expect(ref).toBe("codex:gpt-5");
    const result = await delegate("req-1", { model: ref });
    expect(result).toMatchObject({
      model: { harness: "codex", model: "codex:gpt-5" },
    });
    expect(host.commandsOf("create")[0]).toMatchObject({
      model: "codex:gpt-5",
    });
  });

  it("rejects consult when no advisor model is selected", async () => {
    setup({ subagents: [claudeSonnet] });
    await expect(consult("req-1")).rejects.toThrow("No advisor model is selected");
  });
});

describe("launch", () => {
  it("starts a subagent in the parent's project, folder and runtime mode, without advisor intent", async () => {
    setup({ subagents: [codexFive], worktreeCwd: "/worktrees/feature" });
    host.entries.get("parent")!.session.runtimeMode = "auto-accept-edits";
    await delegate("req-1");
    const create = host.commandsOf("create")[0]!;
    expect(create).toMatchObject({
      projectId: "p",
      workspaceMode: "current",
      worktreeCwd: "/worktrees/feature",
      runtimeMode: "auto-accept-edits",
    });
    expect(host.commandsOf("send")[0]).not.toHaveProperty("intent");
  });

  it("gives the child its own model defaults, the parent link and only the owner's subagent selection", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    const result = await delegate("req-1");
    const settings = (host.commandsOf("create")[0]!.modelSettings ?? {}) as Record<string, string>;
    // The selection bounds the child's own runs; the advisor stays with the owner's conversation.
    expect(settings[CROSS_SUBAGENTS_KEY]).toBe(JSON.stringify([codexFive]));
    expect(settings[DELEGATION_PROVIDER_HISTORY_KEY]).toBe("ephemeral");
    expect(settings).not.toHaveProperty(CROSS_ADVISOR_KEY);
    expect(settings).not.toHaveProperty("effort");
    expect(JSON.parse(settings[DELEGATION_PARENT_KEY]!)).toEqual({
      parentSessionId: "parent",
      runId: result.runId,
      kind: "subagent",
      model: "codex:gpt-5",
      startedAt: expect.any(Number),
      round: 1,
    });
  });

  it("advisor launch uses plan intent and a read-only brief with the question and context", async () => {
    setup({ advisor: codexSix });
    await call("agents.consult", {
      requestId: "req-1",
      question: "Is the migration safe?",
      context: "It drops a column.",
    });
    const send = host.commandsOf("send")[0]!;
    expect(send.intent).toBe("plan");
    expect(String(send.text)).toContain("Read-only");
    expect(String(send.text)).toContain("Is the migration safe?");
    expect(String(send.text)).toContain("It drops a column.");
    expect(host.commandsOf("create")[0]).toMatchObject({
      model: "codex:gpt-6.1",
      modelSettings: { [DELEGATION_PROVIDER_HISTORY_KEY]: "ephemeral" },
    });
  });

  it("subagent brief carries the parent's task and the scope and publish rules", async () => {
    setup({ subagents: [codexFive] });
    await delegate("req-1", { title: "Parser", prompt: "Fix the tokenizer" });
    const text = String(host.commandsOf("send")[0]!.text);
    expect(text).toContain("Fix the tokenizer");
    expect(text).toContain("Do not commit, push, open a pull request");
  });
});

describe("requests and limits", () => {
  it("returns the same run for the same requestId without starting a second child", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("req-1");
    const second = await delegate("req-1");
    expect(second.runId).toBe(first.runId);
    expect(second.sessionId).toBe(first.sessionId);
    expect(host.commandsOf("create")).toHaveLength(1);
  });

  it("rejects a different payload that reuses a requestId", async () => {
    setup({ subagents: [codexFive] });
    await delegate("req-1");
    await expect(delegate("req-1", { prompt: "Something else" })).rejects.toThrow(
      "requestId was already used with a different payload.",
    );
  });

  it("enforces the running subagent limit", async () => {
    setup({ subagents: [codexFive] });
    for (let index = 0; index < DELEGATION_LIMITS.runningSubagents; index++) {
      await delegate(`req-${index}`);
    }
    expect(await delegate("req-over")).toMatchObject({
      status: "queued",
      sessionId: "",
    });
    expect(host.commandsOf("create")).toHaveLength(DELEGATION_LIMITS.runningSubagents);
  });

  it("starts without reading other conversations' children or any child transcript", async () => {
    setup({ subagents: [codexFive] });
    host.add("other", { modelSettings: { [CROSS_SUBAGENTS_KEY]: JSON.stringify([codexFive]) } });
    const foreign = await call(
      "agents.delegate",
      { requestId: "foreign", title: "Review", prompt: "Check" },
      { sessionId: "other", projectId: "p" },
    );
    const own = await delegate("own-1");
    const session = vi.spyOn(host.store, "session");
    const runId = vi.spyOn(host.store, "sessionRunId");
    await delegate("own-2");
    expect(runId.mock.calls.map(([id]) => id)).not.toContain(foreign.sessionId);
    expect(runId.mock.calls.map(([id]) => id)).toContain(own.sessionId);
    expect(session.mock.calls.map(([id]) => id)).not.toContain(foreign.sessionId);
  });

  it("allows one running advisor at a time", async () => {
    setup({ advisor: codexSix });
    await consult("req-1");
    expect(await consult("req-2")).toMatchObject({
      status: "queued",
      sessionId: "",
    });
    expect(host.commandsOf("create")).toHaveLength(1);
  });
});

describe("agents.wait", () => {
  it("withdraws a batched completion from a previous Host and leaves the sibling result", async () => {
    setup({ subagents: [codexFive] });
    const store = new HostStore(join(directory, "host.db"));
    try {
      let queues = new SessionQueues(store.db);
      deps.enqueueParent = (...args) => enqueueAgentParentMessage(queues, ...args);
      deps.removeParentCompletions = (...args) => removeAgentParentCompletions(queues, ...args);
      delegation = new ConversationDelegation(deps);
      const first = await delegate("first", { notifyOnCompletion: true });
      const second = await delegate("second", { notifyOnCompletion: true });
      expect(await call("agents.wait", { runId: first.runId, timeoutSeconds: 1 })).toMatchObject({
        status: "running",
      });
      host.finish(String(first.sessionId), "First answer.");
      host.finish(String(second.sessionId), "Second answer.");
      await call("agents.list");
      await delegation.communication.tick();
      const batched = (await queues.get(parent.sessionId)).messages;
      expect(batched).toHaveLength(1);
      expect(batched[0]!.text).toContain("First answer.");
      expect(batched[0]!.text).toContain("Second answer.");

      queues = new SessionQueues(store.db);
      delegation = new ConversationDelegation(deps);
      expect(await call("agents.wait", { runId: first.runId })).toMatchObject({
        result: "First answer.",
      });
      const remaining = (await queues.get(parent.sessionId)).messages;
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ author: { runId: second.runId } });
      expect(remaining[0]!.text).toContain("Second answer.");
      expect(remaining[0]!.text).not.toContain("First answer.");
    } finally {
      await store.close();
    }
  });

  it("does not recreate a completion read by the parent before a Host restart", async () => {
    setup({ subagents: [codexFive] });
    const enqueueParent = vi.fn(async () => undefined);
    deps.enqueueParent = enqueueParent;
    const started = await delegate("waited", { notifyOnCompletion: true });
    host.finish(String(started.sessionId), "Finished once.");
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      status: "succeeded",
      result: "Finished once.",
    });
    delegation = new ConversationDelegation(deps);
    await delegation.communication.tick();
    expect(enqueueParent).not.toHaveBeenCalled();

    await call("agents.reply", { runId: started.runId, requestId: "next", message: "Continue" });
    host.finish(String(started.sessionId), "Another answer.");
    await delegation.communication.tick();
    expect(enqueueParent).toHaveBeenCalledOnce();
  });

  it("preserves completed notices when another result throws during multi-wait", async () => {
    setup({ subagents: [codexFive] });
    const enqueueParent = vi.fn(async () => undefined);
    deps.enqueueParent = enqueueParent;
    const first = await delegate("first", { notifyOnCompletion: true });
    const second = await delegate("second", { notifyOnCompletion: true });
    host.finish(String(first.sessionId), "First answer.");
    host.finish(String(second.sessionId), "Second answer.");
    await expect(
      delegation.call("agents.wait", { runIds: [first.runId, second.runId] }, parent, (id) => {
        if (id === second.sessionId) throw new Error("Cannot build wait result");
        return Promise.resolve(undefined);
      }),
    ).rejects.toThrow("Cannot build wait result");
    await delegation.communication.tick();
    expect(enqueueParent).toHaveBeenCalledTimes(2);
  });

  it("reenters a queued advisor from persisted immutable args after capacity clears", async () => {
    setup({ advisor: codexSix });
    const first = await consult("req-first");
    const pending = await consult("req-pending");
    expect(pending.status).toBe("queued");
    host.finish(String(first.sessionId), "Done.");
    delegation = new ConversationDelegation(deps);
    const waited = await call("agents.wait", {
      runId: pending.runId,
      timeoutSeconds: 1,
    });
    expect(waited).toMatchObject({ runId: pending.runId, status: "running" });
    expect(host.commandsOf("create")).toHaveLength(2);
    expect((await consult("req-pending")).sessionId).toBe(waited.sessionId);
  });

  it("cancels a queued launch when original caller configuration changes", async () => {
    setup({ advisor: codexSix });
    await consult("req-first");
    const pending = await consult("req-pending");
    (await host.store.session(parent.sessionId)).session.runtimeMode = "auto";
    await expect(call("agents.wait", { runId: pending.runId, timeoutSeconds: 1 })).rejects.toThrow(
      "caller configuration changed",
    );
    expect(await call("agents.wait", { runId: pending.runId, timeoutSeconds: 1 })).toMatchObject({
      status: "cancelled",
    });
    expect(host.commandsOf("create")).toHaveLength(1);
  });

  it("returns running when the timeout passes before the child finishes", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    const waited = await call("agents.wait", {
      runId: started.runId,
      timeoutSeconds: 1,
    });
    expect(waited).toMatchObject({ runId: started.runId, status: "running" });
    expect(waited).not.toHaveProperty("result");
  });

  it("surfaces needsInput when the child waits for an approval", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    host.needInput(String(started.sessionId));
    const waited = await call("agents.wait", {
      runId: started.runId,
      timeoutSeconds: 1,
    });
    expect(waited).toMatchObject({ status: "needsInput" });
  });

  it("returns the last turn's reply on success and truncates it to the result limit", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    host.finish(String(started.sessionId), "a".repeat(DELEGATION_LIMITS.resultGraphemes + 500));
    const waited = await call("agents.wait", { runId: started.runId });
    expect(waited).toMatchObject({ status: "succeeded", truncated: true });
    expect(String(waited.result)).toHaveLength(DELEGATION_LIMITS.resultGraphemes);
    expect(String(waited.result).endsWith("…")).toBe(true);
  });

  it("returns a short reply unchanged and without the truncated flag", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    host.finish(String(started.sessionId), "Parser fixed.");
    const waited = await call("agents.wait", { runId: started.runId });
    expect(waited).toEqual({
      runId: started.runId,
      sessionId: started.sessionId,
      model: { harness: "codex", model: "codex:gpt-5" },
      status: "succeeded",
      result: "Parser fixed.",
      truncated: false,
    });
  });

  it("marks the result unavailable when a succeeded child's transcript cannot be loaded", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    host.finish(String(started.sessionId), "Parser fixed.");
    const load = host.store.session;
    host.store.session = async (sessionId: string, signal?: AbortSignal) => {
      // Only the reply load carries a deadline signal; the status check reads without one.
      if (signal) throw new Error("timed out");
      return await load(sessionId);
    };
    const waited = await call("agents.wait", { runId: started.runId });
    expect(waited).toMatchObject({ status: "succeeded", resultUnavailable: true });
    expect(waited).not.toHaveProperty("result");
  });

  it("reports a failed child with its error note", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    host.fail(String(started.sessionId), "Quota exceeded.");
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      status: "failed",
      error: "Quota exceeded.",
    });
  });

  it("returns the owner's follow-up reply with ownerFollowUp after the first turn finished", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    const childId = String(started.sessionId);
    host.finish(childId, "First answer.");
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      status: "succeeded",
      result: "First answer.",
    });
    expect(await call("agents.wait", { runId: started.runId })).not.toHaveProperty("ownerFollowUp");

    // The owner messages the finished child: a new turn starts.
    await host.engine.command({
      type: "send",
      sessionId: childId,
      text: "Also check the lexer.",
    });
    const running = await call("agents.wait", {
      runId: started.runId,
      timeoutSeconds: 1,
    });
    expect(running).toMatchObject({ status: "running", ownerFollowUp: true });

    host.finish(childId, "Lexer checked too.");
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      runId: started.runId,
      status: "succeeded",
      result: "Lexer checked too.",
      ownerFollowUp: true,
    });
  });

  it("clears a failed turn's stored error when an owner follow-up succeeds", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-retry-clear");
    const childId = String(started.sessionId);
    host.fail(childId, "Provider rate limit");
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      status: "failed",
      error: "Provider rate limit",
    });

    await host.engine.command({
      type: "send",
      sessionId: childId,
      text: "Retry the same task.",
    });
    host.finish(childId, "Succeeded on retry.");
    const done = await call("agents.wait", { runId: started.runId });
    expect(done).toMatchObject({
      runId: started.runId,
      status: "succeeded",
      result: "Succeeded on retry.",
      ownerFollowUp: true,
    });
    expect(done).not.toHaveProperty("error");
  });

  it("does not expose a run that another conversation started", async () => {
    setup({ subagents: [codexFive] });
    host.add("other", { projectId: "p" });
    const started = await delegate("req-1");
    await expect(
      call("agents.wait", { runId: started.runId }, { sessionId: "other", projectId: "p" }),
    ).rejects.toThrow("Run not found in this conversation.");
  });

  it("waits on and reads a run after a Host restart, from the store", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    host.finish(String(started.sessionId), "Done before restart.");

    // A new service instance over the same state folder and the same Host sessions.
    delegation = new ConversationDelegation(deps);
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      status: "succeeded",
      result: "Done before restart.",
    });
    expect(await call("agents.options")).toMatchObject({
      running: { subagents: 0 },
    });
  });
});

describe("agents.cancel and parent cancel", () => {
  it("keeps a child running when parent cancellation fails", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    const command = host.engine.command;
    vi.spyOn(host.engine, "command").mockImplementation(async (value) => {
      if (value.type === "cancel") throw new Error("cancel rejected");
      return command(value);
    });
    await delegation.cancelChildren("parent");
    expect(await call("agents.wait", { runId: started.runId, timeoutSeconds: 1 })).toMatchObject({
      status: "running",
    });
  });

  it("does not report cancellation before the child confirms its terminal state", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    const command = host.engine.command;
    vi.spyOn(host.engine, "command").mockImplementation(async (value) =>
      value.type === "cancel" ? {} : command(value),
    );
    expect(await call("agents.cancel", { runId: started.runId })).toMatchObject({
      status: "running",
    });
  });

  it("cancels the latest owner follow-up even after the original finished", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    const childId = String(started.sessionId);
    host.finish(childId, "Done.");
    await call("agents.wait", { runId: started.runId });
    await host.engine.command({
      type: "send",
      sessionId: childId,
      text: "Follow up",
    });
    const latest = host.entries.get(childId)!.runId;
    expect(await call("agents.options")).toMatchObject({
      running: { subagents: 1 },
    });
    expect(await call("agents.cancel", { runId: started.runId })).toMatchObject({
      status: "cancelled",
    });
    expect(host.commandsOf("cancel")[0]).toMatchObject({
      sessionId: childId,
      runId: latest,
    });
  });
  it("cancels a running child and records it as cancelled", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    expect(await call("agents.cancel", { runId: started.runId })).toMatchObject({
      status: "cancelled",
    });
    expect(host.commandsOf("cancel")[0]).toMatchObject({
      sessionId: started.sessionId,
    });
    expect(await call("agents.wait", { runId: started.runId })).toMatchObject({
      status: "cancelled",
    });
  });

  it("stops background children that notify the parent too when the parent is stopped", async () => {
    setup({ subagents: [codexFive] });
    const background = await delegate("req-bg", { notifyOnCompletion: true });
    const waited = await delegate("req-wait");

    await delegation.cancelChildren("parent");

    expect(
      host
        .commandsOf("cancel")
        .map((command) => command.sessionId)
        .sort(),
    ).toEqual([background.sessionId, waited.sessionId].sort());
    // Their results are discarded: the closed record never reports back to the parent.
    expect(await delegation.store.find(String(background.runId))).toMatchObject({
      communicationClosed: true,
    });
    expect(await call("agents.wait", { runId: background.runId })).toMatchObject({
      status: "cancelled",
    });
  });

  it("does not wake the parent for a child the parent cancelled itself", async () => {
    setup({ subagents: [codexFive] });
    const background = await delegate("req-bg", { notifyOnCompletion: true });
    const sibling = await delegate("req-sibling", { notifyOnCompletion: true });
    await call("agents.cancel", { runId: background.runId });
    // Only a cancel by the parent switches the notice off; the sibling still reports back.
    expect(await delegation.store.find(String(background.runId))).toMatchObject({
      notifyOnCompletion: false,
    });
    expect(await delegation.store.find(String(sibling.runId))).toMatchObject({
      notifyOnCompletion: true,
    });
  });

  it("cancels several runs with runIds and reports one failure without hiding the rest", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("req-1");
    const second = await delegate("req-2");
    const result = (await call("agents.cancel", {
      runIds: [first.runId, "missing-run", second.runId],
    })) as { runs: Array<Record<string, unknown>> };
    expect(result.runs).toMatchObject([
      { runId: first.runId, status: "cancelled" },
      { runId: "missing-run", error: expect.stringContaining("not found") },
      { runId: second.runId, status: "cancelled" },
    ]);
    await expect(call("agents.cancel", {})).rejects.toThrow("exactly one");
    await expect(
      call("agents.cancel", { runId: first.runId, runIds: [first.runId] }),
    ).rejects.toThrow("exactly one");
    await expect(call("agents.cancel", { runIds: [first.runId, first.runId] })).rejects.toThrow(
      "unique",
    );
    await expect(call("agents.cancel", { runIds: [] })).rejects.toThrow("1 to 20");
  });

  it("starts no queued background launch for a stopped or interrupted parent", async () => {
    setup({ subagents: [codexFive] });
    const parentEntry = host.entries.get("parent")!;
    parentEntry.session.blocks.push({ id: "owner-turn", role: "user", text: "Split the work" });
    const running = [];
    for (let index = 0; index < DELEGATION_LIMITS.runningSubagents; index++)
      running.push(await delegate(`busy-${index}`, { notifyOnCompletion: true }));
    const queued = await delegate("bg-later", { notifyOnCompletion: true });
    expect(queued).toMatchObject({ status: "queued" });
    host.finish(String(running[0]!.sessionId), "Done");
    const creates = host.commandsOf("create").length;
    // The owner stopped the parent, and a restart could not change that.
    parentEntry.session.blocks = [
      ...parentEntry.session.blocks,
      { id: "stop", role: "system", text: "Stopped by you." } as Block,
    ];
    expect(await delegation.resumePending(0)).toBeUndefined();
    parentEntry.status = "interrupted" as typeof parentEntry.status;
    expect(await delegation.resumePending(1)).toBeUndefined();
    expect(host.commandsOf("create")).toHaveLength(creates);
    expect(await delegation.store.find(String(queued.runId))).toMatchObject({ childSessionId: "" });
    // The owner writes again: the parent runs, and the launch starts.
    parentEntry.status = "idle";
    parentEntry.session.blocks = [
      ...parentEntry.session.blocks,
      { id: "next", role: "user", text: "Continue" } as Block,
    ];
    await delegation.resumePending(2);
    expect((await delegation.store.find(String(queued.runId)))!.childSessionId).not.toBe("");
  });

  it("cancels every running child of a parent and leaves finished children alone", async () => {
    setup({ subagents: [codexFive] });
    const finished = await delegate("req-1");
    host.finish(String(finished.sessionId), "Done.");
    await call("agents.wait", { runId: finished.runId });
    const running = await delegate("req-2");

    await delegation.cancelChildren("parent");

    const cancels = host.commandsOf("cancel");
    expect(cancels.map((command) => command.sessionId)).toEqual([running.sessionId]);
    expect(await call("agents.wait", { runId: running.runId })).toMatchObject({
      status: "cancelled",
    });
    expect(await call("agents.wait", { runId: finished.runId })).toMatchObject({
      status: "succeeded",
    });
  });
});

describe("recursion and caller checks", () => {
  it("allows only the persisted task repair to consult from a child session", async () => {
    setup({ advisor: codexSix });
    host.add("crew-child", {
      modelSettings: {
        [CROSS_ADVISOR_KEY]: JSON.stringify(codexSix),
        [DELEGATION_PARENT_KEY]: JSON.stringify({
          parentSessionId: "parent",
          runId: "crew-run",
          kind: "subagent",
          model: "codex:gpt-5",
          startedAt: 1,
        }),
      },
    } as Partial<Session>);
    const caller = { sessionId: "crew-child", projectId: "p" };
    const args = { requestId: "repair-1", question: "Review findings" };
    const row = {
      projectId: "p",
      status: "queued",
      repairAdvisor: { sessionId: caller.sessionId, requestId: args.requestId },
    };
    Object.assign(host.store, {
      db: {
        prepare: () => ({ get: async () => ({ value: JSON.stringify(row) }) }),
      },
    });
    await expect(call("agents.consult", args, caller)).rejects.toThrow(
      "A subagent cannot consult an advisor.",
    );
    await expect(
      delegation.consultTaskRepair("task", { ...args, requestId: "other" }, caller, locate),
    ).rejects.toThrow("Task repair advisor identity is no longer current.");
    await expect(delegation.consultTaskRepair("task", args, caller, locate)).resolves.toMatchObject(
      { status: "running" },
    );
  });

  it("lets a subagent start subagents within the owner's selection, and no deeper", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    const started = await delegate("req-1");
    const child: AgentsCaller = { sessionId: String(started.sessionId), projectId: "p" };
    // The child inherits the owner's selection, so its own runs stay inside it.
    expect(host.commandsOf("create")[0]!.modelSettings).toMatchObject({
      [CROSS_SUBAGENTS_KEY]: JSON.stringify([codexFive]),
    });
    expect(host.commandsOf("create")[0]!.modelSettings).not.toHaveProperty(CROSS_ADVISOR_KEY);
    expect(await call("agents.options", {}, child)).toMatchObject({
      subagents: [{ ref: "codex:gpt-5" }],
    });
    await expect(
      call("agents.consult", { requestId: "req-3", question: "q" }, child),
    ).rejects.toThrow("A subagent cannot consult an advisor.");

    const nested = await call(
      "agents.delegate",
      { requestId: "req-2", title: "t", prompt: "p" },
      child,
    );
    const grandchild: AgentsCaller = { sessionId: String(nested.sessionId), projectId: "p" };
    const created = host.commandsOf("create")[1]!.modelSettings as Record<string, string>;
    expect(JSON.parse(created[DELEGATION_PARENT_KEY]!).parentSessionId).toBe(child.sessionId);
    // Explicit Off: no Host runs and no native subagents below a grandchild.
    expect(created[CROSS_SUBAGENTS_KEY]).toBe("[]");
    for (const action of ["agents.options", "agents.delegate", "agents.consult"])
      await expect(
        call(action, { requestId: "req-4", title: "t", prompt: "p", question: "q" }, grandchild),
      ).rejects.toThrow("A subagent's subagent cannot start agents runs.");
    expect(host.commandsOf("create")).toHaveLength(2);
    expect(await delegation.agentRole("parent")).toBe("owner");
    expect(await delegation.agentRole(child.sessionId)).toBe("subagent");
    expect(await delegation.agentRole(grandchild.sessionId)).toBe("leaf");
  });

  it("leaves a Claude conversation's Claude advisor to Claude Code, with no advisor session", async () => {
    setup({ advisor: claudeSonnet });
    host.entries.get("parent")!.session.harness = "claude";
    await expect(consult("adv-native")).rejects.toThrow("built-in advisor");
    expect(await call("agents.options")).not.toHaveProperty("advisor");
    expect(host.commandsOf("create")).toHaveLength(0);
    // A Codex conversation has no built-in advisor: the same pick runs as a Host session.
    host.entries.get("parent")!.session.harness = "codex";
    expect(await consult("adv-host")).toMatchObject({ status: "running" });
  });

  it("runs a Claude advisor on another account as a Host session on exactly that account", async () => {
    setup({ advisor: { ...claudeSonnet, providerAccountId: "home", accountChosen: true } });
    deps.assertAccount = vi.fn(async () => undefined);
    Object.assign(host.entries.get("parent")!.session, {
      harness: "claude",
      providerAccountId: "home",
    });
    await expect(consult("adv-same")).rejects.toThrow("built-in advisor");
    host.entries.get("parent")!.session.providerAccountId = "work";
    expect(await consult("adv-other")).toMatchObject({ status: "running" });
    expect(deps.assertAccount).toHaveBeenCalledWith("claude", "home");
    expect(host.commandsOf("create")).toMatchObject([
      { harness: "claude", model: claudeSonnet.model, providerAccountId: "home" },
    ]);
  });

  it("never starts a run for a saved advisor account the owner did not choose", async () => {
    setup({ advisor: { ...claudeSonnet, providerAccountId: "home" } });
    Object.assign(host.entries.get("parent")!.session, {
      harness: "claude",
      providerAccountId: "work",
    });
    await expect(consult("adv-old")).rejects.toThrow("built-in advisor");
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("refuses an advisor whose account is missing, with no run on any account", async () => {
    setup({ advisor: { ...claudeSonnet, providerAccountId: "gone", accountChosen: true } });
    Object.assign(host.entries.get("parent")!.session, {
      harness: "claude",
      providerAccountId: "work",
    });
    deps.assertAccount = async () => {
      throw new Error("Provider account is not available on this Host");
    };
    await expect(consult("adv-gone")).rejects.toThrow(
      "The selected claude account (gone) is not available on this Host.",
    );
    expect(host.commandsOf("create")).toHaveLength(0);
    expect(await delegation["store"].findByRequestKey("agents:parent:adv-gone")).toBeUndefined();
  });

  it("never runs a helper without an account on an account nobody chose", async () => {
    setup({ subagents: [claudeSonnet], advisor: claudeSonnet });
    deps.currentAccount = async () => undefined;
    await expect(consult("adv-unclear")).rejects.toThrow("which claude account");
    await expect(delegate("sub-unclear")).rejects.toThrow("which claude account");
    expect(host.commandsOf("create")).toHaveLength(0);
    // With one account it can only mean that one.
    deps.currentAccount = async () => "work";
    expect(await delegate("sub-only")).toMatchObject({ status: "running" });
    expect(host.commandsOf("create")).toMatchObject([
      { harness: "claude", providerAccountId: "work" },
    ]);
  });

  it("runs a helper whose model was turned off on the current one, under its old name too", async () => {
    // Both saved versions mean the same current model, so the agent is offered it once.
    setup({ subagents: [claudeSonnet, { harness: "claude", model: "claude:sonnet-4-5" }] });
    deps.models = async () => sonnetSix;
    const options = await call("agents.options");
    expect(options.subagents).toHaveLength(1);
    expect(await delegate("old-name", { model: "claude:sonnet-4-5" })).toMatchObject({
      status: "running",
    });
    expect(host.commandsOf("create")).toMatchObject([{ model: "claude:sonnet-6" }]);
  });

  it("runs a helper of a removed account on the one that stands for it", async () => {
    setup({ subagents: [{ ...claudeSonnet, providerAccountId: "gone", accountChosen: true }] });
    const asked = vi.fn(async () => "work");
    deps.currentAccount = asked;
    expect(await delegate("gone-account")).toMatchObject({ status: "running" });
    expect(asked).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "claude", accountId: "gone", projectId: "p" }),
    );
    expect(host.commandsOf("create")).toMatchObject([{ providerAccountId: "work" }]);
  });

  it("reads a child's MCP delegation from its run record even without the settings marker", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    const childId = String((await delegate("mcp-child")).sessionId);
    const advisorId = String((await consult("mcp-advisor")).sessionId);
    for (const id of [childId, advisorId])
      delete (host.entries.get(id)!.session.modelSettings as Record<string, string>)[
        DELEGATION_PARENT_KEY
      ];
    expect(await delegation.mcpDelegation(childId)).toEqual({
      kind: "subagent",
      parentSessionId: "parent",
      readOnly: false,
    });
    expect(await delegation.mcpDelegation(advisorId)).toEqual({
      kind: "advisor",
      parentSessionId: "parent",
      readOnly: true,
    });
    expect(await delegation.mcpDelegation("parent")).toBeUndefined();
  });

  it("keeps an advisor from starting agents runs", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    const advisor = await consult("adv-1");
    const caller: AgentsCaller = { sessionId: String(advisor.sessionId), projectId: "p" };
    await expect(
      call("agents.delegate", { requestId: "req-2", title: "t", prompt: "p" }, caller),
    ).rejects.toThrow("An advisor cannot start agents runs.");
  });

  it("caps how many subagents one subagent runs at once", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("req-1");
    const child: AgentsCaller = { sessionId: String(started.sessionId), projectId: "p" };
    for (let index = 0; index < DELEGATION_LIMITS.runningNestedSubagents; index++)
      await call("agents.delegate", { requestId: `n-${index}`, title: "t", prompt: "p" }, child);
    const queued = await call(
      "agents.delegate",
      { requestId: "n-over", title: "t", prompt: "p" },
      child,
    );
    expect(queued).toMatchObject({ status: "queued" });
    expect(host.commandsOf("create")).toHaveLength(1 + DELEGATION_LIMITS.runningNestedSubagents);
  });

  it("counts the depth from the parent link even when the store does not know the session", async () => {
    setup({ subagents: [codexFive] });
    // A child of a child, known only by its link: still a grandchild.
    host.add("linked-child", {
      modelSettings: {
        [CROSS_SUBAGENTS_KEY]: JSON.stringify([codexFive]),
        [DELEGATION_PARENT_KEY]: JSON.stringify({
          parentSessionId: "parent",
          runId: "run-y",
          kind: "subagent",
          model: "codex:gpt-5",
          startedAt: 1,
        }),
      },
    } as Partial<Session>);
    host.add("orphan", {
      modelSettings: {
        [CROSS_SUBAGENTS_KEY]: JSON.stringify([codexFive]),
        [DELEGATION_PARENT_KEY]: JSON.stringify({
          parentSessionId: "linked-child",
          runId: "run-x",
          kind: "subagent",
          model: "codex:gpt-5",
          startedAt: 1,
        }),
      },
    } as Partial<Session>);
    await expect(
      call(
        "agents.delegate",
        { requestId: "req-1", title: "t", prompt: "p" },
        {
          sessionId: "orphan",
          projectId: "p",
        },
      ),
    ).rejects.toThrow("A subagent's subagent cannot start agents runs.");
    expect(host.commandsOf("create")).toHaveLength(0);
  });

  it("rejects a caller from another project", async () => {
    setup({ subagents: [codexFive] });
    await expect(
      call("agents.options", {}, { sessionId: "parent", projectId: "other" }),
    ).rejects.toThrow("Conversation belongs to another project.");
  });

  it("rejects an unknown agents action", async () => {
    setup();
    await expect(call("agents.explode")).rejects.toThrow("Unsupported agents tool.");
  });
});

describe("continuations and multi-wait", () => {
  const reply = (runId: unknown, requestId = "answer", message = "Use option B") =>
    call("agents.reply", { runId, requestId, message });

  it("continues a run on the account that stands for the one it recorded", async () => {
    setup({ subagents: [claudeSonnet] });
    const first = await delegate("first");
    host.finish(String(first.sessionId), "Which option?");
    const before = [...host.commandsOf("configure"), ...host.commandsOf("send")].length;
    deps.currentAccount = async () => undefined;
    await expect(reply(first.runId)).rejects.toThrow("which claude account");
    expect([...host.commandsOf("configure"), ...host.commandsOf("send")]).toHaveLength(before);
    deps.currentAccount = async () => "work";
    expect(await reply(first.runId, "listed")).toMatchObject({ status: "running" });
    expect(host.commandsOf("configure").at(-1)).toMatchObject({ providerAccountId: "work" });
  });

  it("continues a run whose model was turned off on the current one of its family", async () => {
    setup({ subagents: [{ harness: "claude", model: "claude:sonnet-5" }] });
    const first = await delegate("first");
    host.finish(String(first.sessionId), "Which option?");
    deps.models = async () => sonnetSix;
    expect(await reply(first.runId)).toMatchObject({ status: "running" });
    expect(host.commandsOf("configure").at(-1)).toMatchObject({ model: "claude:sonnet-6" });
  });

  it.each(["succeeded", "failed", "cancelled"])(
    "continues a %s child with context and idempotent receipts",
    async (status) => {
      setup({ subagents: [codexFive] });
      const first = await delegate("first");
      const sessionId = String(first.sessionId);
      if (status === "succeeded") host.finish(sessionId, "Which option?");
      else host.fail(sessionId, status === "cancelled" ? STOPPED_BY_USER : "Failed");
      const continued = await reply(first.runId);
      expect(continued).toMatchObject({
        runId: first.runId,
        sessionId,
        status: "running",
      });
      expect(continued).not.toHaveProperty("ownerFollowUp");
      expect(host.commandsOf("create")).toHaveLength(1);
      expect(host.commandsOf("send")[1]).toMatchObject({
        sessionId,
        text: expect.stringContaining("Use option B"),
      });
      expect(host.commandsOf("send")[1]!.text).toContain("original limits still apply");
      await reply(first.runId);
      expect(host.commandsOf("send")).toHaveLength(2);
      await expect(reply(first.runId, "answer", "Different")).rejects.toThrow("different payload");
      host.finish(sessionId, "Done B");
      expect(await call("agents.wait", { runId: first.runId })).toMatchObject({
        result: "Done B",
      });
      // Receipts survive Host service recreation and newer reply turns.
      delegation = new ConversationDelegation(deps);
      await reply(first.runId, "answer-2");
      expect(await reply(first.runId)).toMatchObject({ status: "running" });
      expect(host.commandsOf("send")).toHaveLength(3);
    },
  );

  describe("runIds", () => {
    const replyMany = (runIds: unknown, requestId = "group", message = "Round 2") =>
      call("agents.reply", { runIds, requestId, message });

    it("continues several children and replays idempotently per child", async () => {
      setup({ subagents: [codexFive] });
      const first = await delegate("first");
      const second = await delegate("second");
      host.finish(String(first.sessionId), "A");
      host.finish(String(second.sessionId), "B");
      const result = (await replyMany([first.runId, second.runId])) as {
        replies: Array<Record<string, unknown>>;
      };
      expect(result.replies).toMatchObject([
        { runId: first.runId, status: "running" },
        { runId: second.runId, status: "running" },
      ]);
      expect(host.commandsOf("send")).toHaveLength(4);
      await replyMany([first.runId, second.runId]);
      expect(host.commandsOf("send")).toHaveLength(4);
      await expect(replyMany([first.runId, second.runId], "group", "Other")).resolves.toMatchObject(
        {
          replies: [
            { error: expect.stringContaining("different payload") },
            { error: expect.any(String) },
          ],
        },
      );
    });

    it("reports one failing child without failing the call", async () => {
      setup({ subagents: [codexFive] });
      const first = await delegate("first");
      const second = await delegate("second");
      host.finish(String(second.sessionId), "B");
      const result = (await replyMany([first.runId, second.runId])) as {
        replies: Array<Record<string, unknown>>;
      };
      expect(result.replies[0]).toMatchObject({
        runId: first.runId,
        error: expect.stringContaining("running"),
      });
      expect(result.replies[1]).toMatchObject({
        runId: second.runId,
        status: "running",
      });
    });

    it("rejects both, neither, duplicate and too many targets", async () => {
      setup({ subagents: [codexFive] });
      const first = await delegate("first");
      const args = { requestId: "group", message: "m" };
      await expect(
        call("agents.reply", {
          ...args,
          runId: first.runId,
          runIds: [first.runId],
        }),
      ).rejects.toThrow("exactly one");
      await expect(call("agents.reply", args)).rejects.toThrow("exactly one");
      await expect(replyMany([first.runId, first.runId])).rejects.toThrow("unique");
      await expect(replyMany(Array.from({ length: 21 }, (_, i) => `r${i}`))).rejects.toThrow(
        "1 to 20",
      );
      await expect(replyMany([])).rejects.toThrow("1 to 20");
    });
  });

  it("supports notifyOnCompletion override on agents.reply and enforces Work parent guard", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    host.finish(String(first.sessionId), "Round 1");
    expect((await delegation.store.find(String(first.runId)))?.notifyOnCompletion).toBeUndefined();

    // Opt in to completion notices on reply (also works after cancel flipped notifyOnCompletion off).
    await call("agents.reply", {
      runId: first.runId,
      requestId: "opt-in",
      message: "Round 2",
      notifyOnCompletion: true,
    });
    expect((await delegation.store.find(String(first.runId)))?.notifyOnCompletion).toBe(true);
    // Changing notifyOnCompletion with the same requestId is rejected as a different payload.
    await expect(
      call("agents.reply", {
        runId: first.runId,
        requestId: "opt-in",
        message: "Round 2",
        notifyOnCompletion: false,
      }),
    ).rejects.toThrow("different payload");

    // Explicit false opts back out.
    host.finish(String(first.sessionId), "Round 2 done");
    await call("agents.reply", {
      runId: first.runId,
      requestId: "opt-out",
      message: "Round 3",
      notifyOnCompletion: false,
    });
    expect((await delegation.store.find(String(first.runId)))?.notifyOnCompletion).toBe(false);

    // Work-owned child cannot opt in to background completion on reply.
    host.finish(String(first.sessionId), "Round 3 done");
    await delegation.store.patch(String(first.runId), { rootWorkId: "work-root-1" });
    const sendsBefore = host.commandsOf("send").length;
    await expect(
      call("agents.reply", {
        runId: first.runId,
        requestId: "work-bg",
        message: "Round 4",
        notifyOnCompletion: true,
      }),
    ).rejects.toThrow("Unattended Work parents");
    expect(host.commandsOf("send")).toHaveLength(sendsBefore);
  });

  it("supports subagent effort override capped by ceiling on agents.reply and refuses advisor effort", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    deps.models = async () => ({
      ...catalog,
      models: {
        ...catalog.models,
        codex: [
          catalog.models.codex![0]!,
          {
            ...catalog.models.codex![1]!,
            settings: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                kind: "select",
                value: "medium",
                options: [
                  { value: "low", label: "Low" },
                  { value: "medium", label: "Medium" },
                  { value: "high", label: "High" },
                ],
              },
            ],
          },
        ],
      },
    });
    const sub = await delegate("sub-effort", { effort: "low" });
    host.finish(String(sub.sessionId), "Done low");
    await call("agents.reply", {
      runId: sub.runId,
      requestId: "raise-effort",
      message: "Go deeper",
      effort: "high",
    });
    const configured = host.commandsOf("configure").at(-1)!;
    expect(configured.modelSettings).toMatchObject({ reasoningEffort: "high" });
    expect((await delegation.store.find(String(sub.runId)))?.modelSettings).toMatchObject({
      reasoningEffort: "high",
    });

    // Effort ceiling clamps an explicit reply effort override.
    host.finish(String(sub.sessionId), "Done high");
    host.entries.get("parent")!.session.modelSettings[CROSS_SUBAGENT_MAX_EFFORT_KEY] = "medium";
    await call("agents.reply", {
      runId: sub.runId,
      requestId: "clamped-effort",
      message: "Check again",
      effort: "high",
    });
    expect(host.commandsOf("configure").at(-1)!.modelSettings).toMatchObject({
      reasoningEffort: "medium",
    });

    // Advisors match the parent's effort and refuse an explicit override.
    const adv = await consult("adv-1");
    host.finish(String(adv.sessionId), "Opinion");
    await expect(
      call("agents.reply", {
        runId: adv.runId,
        requestId: "adv-effort",
        message: "Follow up",
        effort: "high",
      }),
    ).rejects.toThrow("Advisors match the parent's effort");
  });

  it("rejects running, approval-blocked, foreign and recursive replies", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    await expect(reply(first.runId)).rejects.toThrow("Wait or cancel");
    host.needInput(String(first.sessionId));
    await expect(reply(first.runId)).rejects.toThrow("approval");
    host.add("other");
    await expect(
      call(
        "agents.reply",
        { runId: first.runId, requestId: "x", message: "x" },
        { sessionId: "other", projectId: "p" },
      ),
    ).rejects.toThrow("Run not found");
    await expect(
      call(
        "agents.reply",
        { runId: first.runId, requestId: "x", message: "x" },
        { sessionId: String(first.sessionId), projectId: "p" },
      ),
      // A subagent replies only to its own children, never to its own run.
    ).rejects.toThrow("Run not found");
  });

  it("keeps advisors read-only and restores recorded model/account", async () => {
    setup({ advisor: { ...codexSix, providerAccountId: "work" } });
    const first = await consult("first");
    host.finish(String(first.sessionId), "Question?");
    await reply(first.runId);
    expect(host.commandsOf("send")[1]).toMatchObject({ intent: "plan" });
    expect(host.commandsOf("configure")[0]).toMatchObject({
      model: codexSix.model,
      providerAccountId: "work",
      harness: "codex",
    });
    expect(await call("agents.options")).toMatchObject({
      running: { advisors: 1 },
    });
  });

  it("rechecks signed-out sign-in", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    host.finish(String(first.sessionId), "Question?");
    deps.authStatus = async () => "signedOut";
    await expect(reply(first.runId)).rejects.toThrow("sign-in");
    expect(host.commandsOf("send")).toHaveLength(1);
  });

  it("allows a reply when sign-in status is unknown", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    host.finish(String(first.sessionId), "Question?");
    deps.authStatus = async () => "unknown";
    await reply(first.runId);
    expect(host.commandsOf("send")).toHaveLength(2);
  });

  it.each(["subagent", "advisor"])("counts replies against the %s running limit", async (kind) => {
    setup({ subagents: [codexFive], advisor: codexSix });
    const start = kind === "advisor" ? consult : delegate;
    const first = await start("first");
    host.finish(String(first.sessionId), "Question?");
    const limit = kind === "advisor" ? 1 : 16;
    expect(DELEGATION_LIMITS.runningSubagents).toBe(16);
    for (let i = 0; i < limit; i++) await start(`next-${i}`);
    await expect(reply(first.runId)).rejects.toThrow("limit reached");
  });

  it("rejects request IDs shared with launches and invalid inputs", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    host.finish(String(first.sessionId), "Question?");
    await expect(reply(first.runId, "first")).rejects.toThrow("different payload");
    for (const message of ["", "x".repeat(DELEGATION_LIMITS.promptChars + 1)])
      await expect(reply(first.runId, "answer", message)).rejects.toThrow("message");
    await expect(reply(first.runId, "bad id")).rejects.toThrow("requestId");
  });

  it("multi-wait returns finished and needsInput rows in input order", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    const second = await delegate("second");
    host.finish(String(first.sessionId), "Done");
    host.needInput(String(second.sessionId));
    expect(await call("agents.wait", { runIds: [second.runId, first.runId] })).toMatchObject({
      runs: [
        { runId: second.runId, status: "needsInput" },
        { runId: first.runId, status: "succeeded", result: "Done" },
      ],
    });
    host.finish(String(second.sessionId), "Also done");
    expect(await call("agents.wait", { runIds: [first.runId, second.runId] })).toMatchObject({
      runs: [{ status: "succeeded" }, { status: "succeeded" }],
    });
  });

  it("waits for all running rows and times out with mixed states", async () => {
    setup({ subagents: [codexFive] });
    const first = await delegate("first");
    const second = await delegate("second");
    host.finish(String(first.sessionId), "Done");
    expect(
      await call("agents.wait", {
        runIds: [first.runId, second.runId],
        timeoutSeconds: 1,
      }),
    ).toMatchObject({ runs: [{ status: "succeeded" }, { status: "running" }] });
  });

  it.each([
    {},
    { runId: "x", runIds: ["x"] },
    { runIds: [] },
    { runIds: ["x", "x"] },
    { runIds: Array.from({ length: 17 }, (_, i) => String(i)) },
  ])("rejects invalid wait IDs %j", async (args) => {
    setup({});
    await expect(call("agents.wait", args)).rejects.toThrow();
  });

  it.each(["claude", "codex", "grok", "cursor"])(
    "enforces %s provider wait cap and default",
    async (harness) => {
      setup({ subagents: [codexFive] });
      host.entries.get("parent")!.session.harness = harness as Session["harness"];
      const first = await delegate("first");
      host.finish(String(first.sessionId), "Done");
      const maximum = harness === "cursor" ? 50 : 240;
      expect(
        await call("agents.wait", {
          runId: first.runId,
          timeoutSeconds: maximum,
        }),
      ).toMatchObject({ status: "succeeded" });
      expect(await call("agents.wait", { runId: first.runId })).toMatchObject({
        status: "succeeded",
      });
      // Above the provider deadline is shortened, not rejected.
      expect(
        await call("agents.wait", {
          runId: first.runId,
          timeoutSeconds: maximum + 1,
        }),
      ).toMatchObject({ status: "succeeded" });
      await expect(call("agents.wait", { runId: first.runId, timeoutSeconds: 0 })).rejects.toThrow(
        "positive integer",
      );
    },
  );
});

it("lists effort options and separates subagent defaults from advisor inheritance", async () => {
  setup({ subagents: [codexFive], advisor: codexFive });
  deps.models = async () => ({
    ...catalog,
    models: {
      ...catalog.models,
      codex: [
        {
          ...catalog.models.codex![1]!,
          settings: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              kind: "select",
              value: "low",
              options: ["low", "medium", "high"].map((value) => ({
                value,
                label: value,
              })),
            },
          ],
        },
      ],
    },
  });
  expect(await call("agents.options")).toMatchObject({
    subagents: [{ effortLevels: ["low", "medium", "high"], defaultEffort: "low" }],
  });
  await delegate("default");
  await delegate("explicit", { effort: "medium" });
  await delegate("closest", { effort: "ultra" });
  await consult("advisor");
  expect(
    host
      .commandsOf("create")
      .map((command) => (command.modelSettings as Record<string, string>).reasoningEffort),
  ).toEqual(["low", "medium", "high", "high"]);
  await expect(delegate("invalid", { effort: "expensive" })).rejects.toThrow("Unknown effort");
  await expect(delegate("explicit", { effort: "low" })).rejects.toThrow("different payload");
});

it("does not flag a parent reply as ownerFollowUp during concurrent waits", async () => {
  setup({ subagents: [codexFive] });
  const first = await delegate("first");
  host.finish(String(first.sessionId), "Question?");
  const command = host.engine.command;
  let release!: () => void;
  let sending!: () => void;
  const entered = new Promise<void>((resolve) => {
    sending = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  host.engine.command = async (input) => {
    const result = await command(input);
    if (input.type === "send") {
      sending();
      await blocked;
    }
    return result;
  };
  const reply = call("agents.reply", {
    runId: first.runId,
    requestId: "answer",
    message: "B",
  });
  await entered;
  // The wait ends with the reply below; a short limit would end it first on a slow runner.
  const wait = call("agents.wait", { runId: first.runId, timeoutSeconds: 60 });
  release();
  expect(await reply).not.toHaveProperty("ownerFollowUp");
  host.finish(String(first.sessionId), "Done B");
  expect(await wait).toMatchObject({ result: "Done B" });
  expect(await call("agents.wait", { runId: first.runId })).not.toHaveProperty("ownerFollowUp");
});

describe("Automatic and the subagent ceiling", () => {
  it.each([
    ["no catalog models", {}, ["codex"], "signedIn"],
    ["no connected providers", { codex: [{ id: "codex:test", name: "Test" }] }, [], "signedIn"],
    [
      "all accounts signed out",
      { codex: [{ id: "codex:test", name: "Test" }] },
      ["codex"],
      "signedOut",
    ],
  ] as const)("explains Automatic empty result: %s", async (reason, models, providers, status) => {
    setup();
    host.entries.get("parent")!.session.modelSettings.crossSubagents = "auto";
    deps.models = async () => ({ models, errors: {} }) as unknown as HostModelCatalog;
    deps.providers = [...providers];
    deps.authStatus = async () => status;
    expect(await call("agents.options")).toMatchObject({
      subagents: [],
      automatic: { reason },
    });
  });

  it("resolves catalog-key-only models with published account styles", async () => {
    setup();
    Object.assign(host.entries.get("parent")!.session.modelSettings, {
      crossSubagents: "auto",
      crossSubagentMaxEffort: "high",
    });
    try {
      const native = await deps.featureSession("parent");
      expect(native.session.modelSettings).toMatchObject({
        crossSubagents: "auto",
        crossSubagentMaxEffort: "high",
      });
      const cache = new ModelCatalogCache(
        ["codex", "claude"],
        async () => "fixture",
        async (provider) =>
          ModelsListResultSchema.parse({
            models: {
              [provider]: [{ id: `${provider}:fixture`, name: "Fixture" }],
            },
            errors: {},
          }).models[
            provider
          ]! as unknown as import("../../src/features/sessions/model/models").AgentModel[],
      );
      deps.models = async () => await cache.read(directory);
      deps.defaultAccounts = async () =>
        providerDefaultAccounts(
          parseProviderAccountStyles({
            codex: { default: { isDefault: true } },
            claude: {
              work: { isDefault: false },
              personal: { isDefault: true },
            },
          }),
        );
      expect(await call("agents.options")).toMatchObject({
        maxEffort: "high",
        subagents: expect.arrayContaining([
          expect.objectContaining({
            ref: "codex:fixture@default",
            available: true,
          }),
          expect.objectContaining({
            ref: "claude:fixture@personal",
            available: true,
          }),
        ]),
      });
    } finally {
      // Nothing to release: the parent is a Host session.
    }
  });
  it("resolves the live catalog and rejects models outside it", async () => {
    setup();
    const session = host.entries.get("parent")!.session;
    session.modelSettings.crossSubagents = "auto";
    deps.defaultAccounts = async () => ({ codex: "work" });
    session.harness = "claude";
    session.providerAccountId = "own";
    const options = await call("agents.options");
    const refs = options.subagents as Array<{ ref: string; tier: string }>;
    expect(refs).toHaveLength(3);
    expect(refs.some((ref) => ref.ref.endsWith("@work"))).toBe(true);
    expect(refs.some((ref) => ref.ref.endsWith("@own"))).toBe(true);
    await expect(delegate("outside", { model: "codex:missing@default" })).rejects.toThrow(
      "not one of",
    );
    await delegate("inside", { model: refs[0]!.ref });
  });

  it("skips signed-out accounts in Automatic", async () => {
    setup();
    host.entries.get("parent")!.session.modelSettings.crossSubagents = "auto";
    deps.authStatus = async (provider) => (provider === "codex" ? "signedOut" : "signedIn");
    const options = await call("agents.options");
    expect(options.subagents).toHaveLength(1);
  });

  it.each([undefined, "max"])(
    "clamps omitted or explicit effort %s, then clamps reply again",
    async (effort) => {
      setup({ subagents: [codexSix] });
      const model = catalog.models.codex![0]!;
      const previous = model.settings;
      model.settings = [
        {
          id: "effort",
          label: "Effort",
          kind: "select",
          value: "high",
          options: ["low", "medium", "high", "max"].map((value) => ({
            value,
            label: value,
          })),
        },
      ];
      try {
        host.entries.get("parent")!.session.modelSettings.crossSubagentMaxEffort = "medium";
        const options = await call("agents.options");
        expect(options.maxEffort).toBe("medium");
        const run = await delegate("ceiling", effort ? { effort } : {});
        const child = host.commandsOf("create").at(-1)!;
        expect((child.modelSettings as Record<string, string>).effort).toBe("medium");
        const record = (await delegation.store.list())[0]!;
        host.finish(record.childSessionId, "Done");
        host.entries.get("parent")!.session.modelSettings.crossSubagentMaxEffort = "low";
        await call("agents.reply", {
          requestId: "again",
          runId: run.runId,
          message: "Continue",
        });
        expect(
          (host.commandsOf("configure").at(-1)!.modelSettings as Record<string, string>).effort,
        ).toBe("low");
      } finally {
        model.settings = previous;
      }
    },
  );
});

describe("files: false", () => {
  it("uses scratch for Pi and refuses a continuation after its cwd changes", async () => {
    const ref = { harness: "pi", model: "pi:test" } as DelegateModelRef;
    setup({ subagents: [ref] });
    deps.models = async () =>
      ({
        models: { pi: [{ id: ref.model, harness: "pi", name: "Pi" }] },
        errors: {},
      }) as unknown as HostModelCatalog;
    deps.providers = ["pi"] as typeof deps.providers;
    const started = await delegate("pi-chat", { files: false });
    expect(await call("agents.options")).toMatchObject({
      subagents: [{ filesFalse: { available: true, repositoryReadIsolation: false } }],
    });
    const child = String(started.sessionId);
    expect(host.scratch.get(child)).toBeDefined();
    host.finish(child, "done");
    host.entries.get(child)!.session.cwd = "/project";
    await expect(
      call("agents.reply", { requestId: "pi-reply", runId: started.runId, message: "again" }),
    ).rejects.toThrow("scratch folder");
    expect(host.commandsOf("send")).toHaveLength(1);
  });
  it.each([
    ["opencode", "opencode:test"],
    ["grok", "grok:grok-4.7"],
    ["antigravity", "antigravity:gemini-3.8-flash-high"],
  ])(
    "advertises and launches a supported %s chat-only child in scratch",
    async (harness, model) => {
      vi.stubEnv("BYCODA_GROK_CHAT_ONLY_API", "1");
      vi.stubEnv("BYCODA_GEMINI_CHAT_ONLY_API", "1");
      vi.stubEnv("XAI_API_KEY", "test-xai-key");
      vi.stubEnv("GEMINI_API_KEY", "test-gemini-key");
      const ref = { harness, model } as DelegateModelRef;
      setup({ subagents: [ref] });
      deps.models = async () =>
        ({
          models: { [harness]: [{ id: model, harness, name: "Chat-only test" }] },
          errors: {},
        }) as unknown as HostModelCatalog;
      deps.providers = [harness] as typeof deps.providers;
      expect(await call("agents.options")).toMatchObject({
        subagents: [{ filesFalse: { available: true, repositoryReadIsolation: false } }],
      });
      const started = await delegate(`chat-only-${harness}`, { files: false });
      expect(host.scratch.get(String(started.sessionId))).toBeDefined();
      expect(host.commandsOf("create")).toEqual([
        expect.objectContaining({
          harness,
          model,
          runtimeMode: "supervised",
          modelSettings: expect.objectContaining({ [DELEGATION_CHAT_ONLY_KEY]: "on" }),
        }),
      ]);
    },
  );

  it.each(["grok", "cursor", "antigravity", "hermes"])(
    "reports and rejects unsupported %s without launching a child",
    async (harness) => {
      vi.stubEnv("BYCODA_GROK_CHAT_ONLY_API", undefined);
      vi.stubEnv("BYCODA_GEMINI_CHAT_ONLY_API", undefined);
      const ref = { harness, model: `${harness}:test` } as DelegateModelRef;
      setup({ subagents: [ref], advisor: ref });
      deps.models = async () =>
        ({
          models: { [harness]: [{ id: ref.model, harness, name: "Test" }] },
          errors: {},
        }) as unknown as HostModelCatalog;
      deps.providers = [harness] as typeof deps.providers;
      expect(await call("agents.options")).toMatchObject({
        subagents: [{ filesFalse: { available: false, repositoryReadIsolation: false } }],
        advisor: { filesFalse: { available: false, repositoryReadIsolation: false } },
      });
      await expect(delegate(`unsupported-${harness}`, { files: false })).rejects.toThrow(
        "files:false is unavailable",
      );
      expect(host.commandsOf("create")).toHaveLength(0);
    },
  );

  it("runs a subagent chat-only in its own empty scratch folder, supervised", async () => {
    setup({ subagents: [codexFive], worktreeCwd: "/worktrees/feature" });
    host.entries.get("parent")!.session.runtimeMode = "auto-accept-edits";
    const result = await delegate("req-chat", { files: false });
    const create = host.commandsOf("create")[0]!;
    expect(create).toMatchObject({ runtimeMode: "supervised" });
    expect((create.modelSettings as Record<string, string>)[DELEGATION_CHAT_ONLY_KEY]).toBe("on");
    const cwd = host.scratch.get("child-1")!;
    expect(cwd.startsWith(join(directory, "delegation", "scratch"))).toBe(true);
    expect(cwd.endsWith(String(result.runId))).toBe(true);
    expect(existsSync(cwd)).toBe(true);
    expect(host.commandsOf("send")).toHaveLength(1);
  });

  it("keeps ordinary children in the project with the parent's mode and no chat-only marker", async () => {
    setup({ subagents: [codexFive] });
    await delegate("req-normal");
    expect(host.scratch.size).toBe(0);
    expect(host.commandsOf("create")[0]!.modelSettings).not.toHaveProperty(
      DELEGATION_CHAT_ONLY_KEY,
    );
    await delegate("req-true", { files: true });
    expect(host.scratch.size).toBe(0);
  });

  it.each([
    ["opencode", "opencode:provider/model"],
    ["grok", "grok:grok-4.7"],
    ["antigravity", "antigravity:gemini-3.8-flash-high"],
  ])("uses normal worktree access for %s without a chat-only API key", async (harness, model) => {
    vi.stubEnv("XAI_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    const ref = { harness, model } as DelegateModelRef;
    const worktreeCwd = "/worktrees/feature";
    setup({ subagents: [ref], worktreeCwd });
    host.entries.get("parent")!.session.runtimeMode = "auto-accept-edits";
    deps.models = async () =>
      ({
        models: { [harness]: [{ id: model, harness, name: model }] },
        errors: {},
      }) as HostModelCatalog;
    deps.providers = [ref.harness];

    await delegate("req-provider-normal");

    const create = host.commandsOf("create")[0]!;
    expect(create).toMatchObject({ harness, model, worktreeCwd, runtimeMode: "auto-accept-edits" });
    expect(create.modelSettings).not.toHaveProperty(DELEGATION_CHAT_ONLY_KEY);
    expect(host.scratch.size).toBe(0);
    expect(host.commandsOf("send")).toHaveLength(1);
  });

  it("applies to advisors and rejects a non-boolean value", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    await call("agents.consult", { requestId: "req-adv", question: "Is this safe?", files: false });
    expect(host.scratch.size).toBe(1);
    expect(host.commandsOf("send")[0]).toMatchObject({ intent: "plan" });
    await expect(delegate("req-bad", { files: "no" })).rejects.toThrow("files must be a boolean");
  });

  it("does not reuse a requestId across different files values", async () => {
    setup({ subagents: [codexFive] });
    await delegate("req-same", { files: false });
    await expect(delegate("req-same")).rejects.toThrow("different payload");
  });
});

describe("usage limits", () => {
  const RESET = Date.UTC(2026, 10, 26, 9, 0);
  type Reading = { leftPercent: number; resetsAt?: number } | { unknown: true };
  const quota = (readings: Record<string, Reading>) => ({
    warm: async () => undefined,
    reading: (harness: string, account: string | undefined, model: string) =>
      ({
        sampledAt: 0,
        ...(readings[`${harness}:${account ?? "default"}:${model}`] ?? { unknown: true }),
      }) as never,
  });
  const limited = (key: string) => ({
    [`codex:default:${key}`]: { leftPercent: 0, resetsAt: Date.now() + 3_600_000 },
  });
  const withQuota = (readings: Record<string, Reading>) => {
    deps.quota = quota(readings);
    delegation = new ConversationDelegation(deps);
  };

  it("leaves a spent account completely out of agents.options", async () => {
    setup({ subagents: [codexSix, codexFive] });
    withQuota({ "codex:default:codex:gpt-6.1": { leftPercent: 0, resetsAt: RESET + 9e12 } });
    const options = await call("agents.options");
    expect((options.subagents as { ref: string }[]).map((entry) => entry.ref)).toEqual([
      "codex:gpt-5",
    ]);
    expect("atUsageLimit" in options).toBe(false);
  });

  it("reports availableCapabilities as exhausted when all subagents and advisor are spent", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    withQuota({
      ...limited("codex:gpt-5"),
      ...limited("codex:gpt-6.1"),
    });
    const caps = await delegation.availableCapabilities({ sessionId: "parent", projectId: "p" });
    expect(caps).toEqual({
      subagents: false,
      advisor: false,
      subagentsExhausted: true,
      advisorExhausted: true,
    });
    expect(quotaAllowsAgentAction("agents.delegate", caps)).toBe(false);
    expect(quotaAllowsAgentAction("agents.consult", caps)).toBe(false);
    expect(quotaAllowsAgentAction("agents.options", caps)).toBe(false);
    expect(quotaAllowsAgentAction("agents.list", caps)).toBe(true);
    // Partial exhaustion keeps the usable half and hides only the exhausted one.
    const partial = {
      subagents: false,
      advisor: true,
      subagentsExhausted: true,
      advisorExhausted: false,
    };
    expect(quotaAllowsAgentAction("agents.delegate", partial)).toBe(false);
    expect(quotaAllowsAgentAction("agents.consult", partial)).toBe(true);
    expect(quotaAllowsAgentAction("agents.options", partial)).toBe(true);
  });

  it("refuses a requested spent model with its reset time and starts no run", async () => {
    setup({ subagents: [codexSix, codexFive] });
    withQuota(limited("codex:gpt-6.1"));
    await expect(delegate("limit-1", { model: "codex:gpt-6.1" })).rejects.toThrow(
      /usage limit and resets at/,
    );
    expect(host.commandsOf("send")).toHaveLength(0);
    await expect(delegate("limit-2", { model: "codex:gpt-5" })).resolves.toBeDefined();
  });

  it("refuses when the only selected model is spent, for subagent and advisor", async () => {
    setup({ subagents: [codexFive], advisor: codexSix });
    withQuota({
      ...limited("codex:gpt-5"),
      ...limited("codex:gpt-6.1"),
    });
    await expect(delegate("limit-3")).rejects.toThrow(/usage limit/);
    await expect(consult("limit-4")).rejects.toThrow(/usage limit/);
  });

  it("offers the account again once its reset time has passed", async () => {
    setup({ subagents: [codexFive] });
    withQuota({ "codex:default:codex:gpt-5": { leftPercent: 0, resetsAt: Date.now() - 1000 } });
    const options = await call("agents.options");
    expect(options.subagents).toHaveLength(1);
    expect(options.atUsageLimit).toBeUndefined();
  });

  it("never treats unknown usage or partial headroom as exhausted", async () => {
    setup({ subagents: [codexSix, codexFive] });
    withQuota({ "codex:default:codex:gpt-6.1": { leftPercent: 3 } });
    const options = await call("agents.options");
    expect(options.subagents).toHaveLength(2);
    expect(options.atUsageLimit).toBeUndefined();
  });

  it("refuses an agents.reply that would resume a spent account", async () => {
    setup({ subagents: [codexFive] });
    const started = await delegate("limit-5");
    host.finish(String(started.sessionId), "First reply");
    withQuota(limited("codex:gpt-5"));
    await expect(
      call("agents.reply", { requestId: "r1", runId: started.runId, message: "more" }),
    ).rejects.toThrow(/usage limit/);
  });
});

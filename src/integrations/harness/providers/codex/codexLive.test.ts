import { processConstructions } from "../processConstruction.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession } from "../../../../features/sessions/model/session";
import { applyHarnessEvent } from "../../core/apply";
import type { HarnessEvent } from "../../core/types";
import type { ControlTurnHandle } from "../../core/controlTurn";
import type { ChildProcessHandle } from "../../core/child";
import {
  sent,
  onLine,
  onExit,
  killChild,
  writeChild,
  saveGeneratedImage,
  deleteGeneratedImages,
  mcpBridge,
  hubServerScope,
  compactCodexContext,
  steerCodexTurn,
  bindCodexSession,
  cancelCodexTurn,
  keepCodexQuestionOpen,
  respondCodexApproval,
  respondCodexQuestion,
  rewindCodexLastTurn,
  sendCodexTurn,
  stopCodexSession,
  retireOriginalCodexWriter,
  __codexTestReset,
  parse,
  reply,
  notify,
  notifyAsyncQuestion,
  withoutTurnIdentity,
  startTurn,
  waitFor,
  clearOnLine,
} from "./codexLive.testSupport";

describe("codex live turn sequence", () => {
  const sendTo = (requiredProviderSessionId: string, cwd = "/repo") =>
    sendCodexTurn({
      sessionId: "s1",
      cwd,
      model: "codex:gpt-5.4",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "for the subagent",
      requiredProviderSessionId,
      onEvent: () => undefined,
    });
  const changed = { name: "ProviderSessionChangedError" };

  it("starts no thread when the required one cannot be resumed", async () => {
    await expect(sendTo("thr_1")).rejects.toMatchObject(changed);
    bindCodexSession("s1", "thr_1", "/repo");
    await expect(sendTo("thr_1", "/moved")).rejects.toMatchObject(changed);
    await expect(sendTo("thr_other")).rejects.toMatchObject(changed);
    expect(sent).toHaveLength(0);
  });

  it("opens the thread first and sends the prompt only after the turn's gate", async () => {
    let atGate: { threads: number; prompts: number } | undefined;
    const count = (method: string) => parse().filter((entry) => entry.method === method).length;
    const { turn } = await startTurn("s1", {
      beforePrompt: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        atGate = { threads: count("thread/start"), prompts: count("turn/start") };
      },
    });
    expect(atGate).toEqual({ threads: 1, prompts: 0 });
    expect(count("turn/start")).toBe(1);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("compares the running thread before a new turn and before a steer", async () => {
    const { turn } = await startTurn("s1");
    const steer = (requiredProviderSessionId: string) =>
      steerCodexTurn({
        sessionId: "s1",
        cwd: "/repo",
        model: "codex:gpt-5.4",
        text: "for the subagent",
        requiredProviderSessionId,
      });
    const writes = sent.length;
    await expect(steer("thr_other")).rejects.toMatchObject(changed);
    expect(sent).toHaveLength(writes);
    const steered = steer("thr_1");
    await waitFor(() => parse().some((entry) => entry.method === "turn/steer"), "turn/steer");
    reply(parse().find((entry) => entry.method === "turn/steer")!.id as number, {});
    await steered;
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    const turns = () => parse().filter((entry) => entry.method === "turn/start").length;
    await expect(sendTo("thr_other")).rejects.toMatchObject(changed);
    expect(turns()).toBe(1);
  });

  it("sends no delegated prompt if Codex did not confirm ephemeral history", async () => {
    const sessionId = "codex-private-delegate-unconfirmed";
    const turn = sendCodexTurn({
      sessionId,
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      privateDelegateHistory: true,
      text: "private task",
      onEvent: () => undefined,
    });
    const rejected = expect(turn).rejects.toThrow("Codex did not confirm private session storage.");
    await waitFor(() => parse().some((entry) => entry.method === "initialize"), "initialize");
    reply(parse().find((entry) => entry.method === "initialize")!.id as number, {});
    await waitFor(() => parse().some((entry) => entry.method === "thread/start"), "thread/start");
    reply(parse().find((entry) => entry.method === "thread/start")!.id as number, {
      thread: { id: "thr_shared", ephemeral: false },
    });
    await rejected;
    expect(parse().some((entry) => entry.method === "turn/start")).toBe(false);
  });

  it("uses ephemeral delegated storage and only replays Bycoda history after a cold start", async () => {
    const sessionId = "codex-private-delegate";
    const saved = "Saved transcript: the first result was 73.";
    const options = { privateDelegateHistory: true, privateDelegateReplay: saved };
    const started = await startTurn(sessionId, options);
    expect(parse().find((entry) => entry.method === "thread/start")?.params).toMatchObject({
      ephemeral: true,
    });
    const first = parse().find((entry) => entry.method === "turn/start");
    expect(first?.params).toMatchObject({
      input: [{ type: "text", text: expect.stringContaining(saved) }],
    });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await started.turn;
    expect(started.events).not.toContainEqual(
      expect.objectContaining({ type: "session.providerBound" }),
    );

    sent.length = 0;
    const warm = sendCodexTurn({
      ...options,
      sessionId,
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      text: "warm turn",
      onEvent: () => undefined,
    });
    await waitFor(() => parse().some((entry) => entry.method === "turn/start"), "warm turn");
    const warmRequest = parse().find((entry) => entry.method === "turn/start")!;
    expect(warmRequest.params).toMatchObject({ input: [{ type: "text", text: "warm turn" }] });
    reply(warmRequest.id as number, { turn: { id: "turn_2" } });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_2", status: "completed" } });
    await warm;

    await stopCodexSession(sessionId);
    sent.length = 0;
    const cold = await startTurn(sessionId, { ...options, resume: true, expectResume: false });
    expect(parse().some((entry) => entry.method === "thread/resume")).toBe(false);
    expect(parse().find((entry) => entry.method === "turn/start")?.params).toMatchObject({
      input: [{ type: "text", text: expect.stringContaining(saved) }],
    });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await cold.turn;
  });

  it("applies compaction thresholds on start and resume, and restores provider defaults", async () => {
    const sessionId = "codex-compact-window";
    for (const [index, autoCompactWindow] of ["150000", "200000", "default"].entries()) {
      sent.length = 0;
      const { turn } = await startTurn(sessionId, {
        expectResume: index > 0,
        modelSettings: { autoCompactWindow },
      });
      const request = parse().find(
        (entry) => entry.method === (index ? "thread/resume" : "thread/start"),
      );
      const config = (request?.params as { config?: Record<string, unknown> })?.config;
      expect(config?.model_auto_compact_token_limit).toBe(
        autoCompactWindow === "default" ? undefined : Number(autoCompactWindow),
      );
      expect(
        processConstructions.created.filter((process) => process.sessionId === sessionId),
      ).toHaveLength(index + 1);
      notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      await turn;
    }
    await stopCodexSession(sessionId);
  });

  it.each([false, true])("disables only loaded MCP tables (project loaded: %s)", async (loaded) => {
    mcpBridge.mockResolvedValueOnce({
      externalMcp: { servers: [], disable: { codex: ["shadcn", "openaiDeveloperDocs"] } },
    });
    const { turn } = await startTurn("codex-mcp-config", {
      mcpConfig: loaded
        ? {
            mcp_servers: {
              shadcn: { command: "npx", args: ["-y", "shadcn@latest", "mcp"] },
              openaiDeveloperDocs: { url: "https://developers.openai.com/mcp" },
            },
          }
        : {},
    });
    const config = (
      parse().find((entry) => entry.method === "thread/start")?.params as { config?: unknown }
    )?.config;
    expect(config).toEqual(
      loaded
        ? {
            "mcp_servers.shadcn.enabled": false,
            "mcp_servers.openaiDeveloperDocs.enabled": false,
          }
        : {},
    );
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    await stopCodexSession("codex-mcp-config");
  });
  it("restarts and resumes when native subagent policy changes", async () => {
    const sessionId = "codex-native-policy";
    for (const [index, policy] of ["on", "off", "on"].entries()) {
      sent.length = 0;
      const { turn } = await startTurn(sessionId, {
        expectResume: index > 0,
        modelSettings: { nativeSubagents: policy },
      });
      const request = parse().find(
        (entry) => entry.method === (index ? "thread/resume" : "thread/start"),
      );
      expect(request?.params).toMatchObject({
        config: {
          "agents.enabled": policy === "on",
          "features.multi_agent": policy === "on",
          "features.multi_agent_v2": false,
        },
      });
      expect(processConstructions.created.filter((p) => p.sessionId === sessionId)).toHaveLength(
        index + 1,
      );
      notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      await turn;
    }
    await stopCodexSession(sessionId);
  });

  it("gives Codex's permissions text back when a full-access thread loses that access", async () => {
    const sessionId = "codex-access-text";
    const config = async (runtimeMode: "full-access" | "supervised", resumed: boolean) => {
      sent.length = 0;
      const { turn } = await startTurn(sessionId, { runtimeMode, expectResume: resumed });
      const request = parse().find(
        (entry) => entry.method === (resumed ? "thread/resume" : "thread/start"),
      );
      notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      await turn;
      return (request?.params as { config?: Record<string, unknown> } | undefined)?.config ?? {};
    };
    expect(await config("full-access", false)).toMatchObject({
      include_permissions_instructions: false,
    });
    expect(await config("supervised", true)).not.toHaveProperty("include_permissions_instructions");
    await stopCodexSession(sessionId);
  });

  // Real provider + real RPC multiplexer, explicit protocol process/writer
  // fixture. It does not claim Native/Host control receipt or provider ACK proof.
  it("keeps one warm process with distinct A/B writer scopes and refuses stale A control after B closes", async () => {
    const sessionId = "codex-warm-source-writers";
    const aControl = Object.freeze({
      privateFixture: "never-provider-wire-a",
    }) as unknown as ControlTurnHandle;
    const bControl = Object.freeze({
      privateFixture: "never-provider-wire-b",
    }) as unknown as ControlTurnHandle;
    const aOperation = Object.freeze({}),
      bOperation = Object.freeze({});
    const originals = new Set<ChildProcessHandle>();
    const a = await startTurn(sessionId, {
      nativeControlTurn: aControl,
      operationContext: Object.freeze({ operation: aOperation }),
      onOriginalProcess: (process) => {
        originals.add(process);
      },
    });
    const physical = [...originals][0];
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await a.turn;
    const b = sendCodexTurn({
      sessionId,
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      text: "warm second",
      attachments: [],
      nativeControlTurn: bControl,
      operationContext: Object.freeze({ operation: bOperation }),
      onOriginalProcess: (process) => {
        originals.add(process);
      },
      onEvent: () => {},
    });
    await waitFor(
      () => parse().filter((message) => message.method === "turn/start").length === 2,
      "second controlled turn start",
    );
    const stale = Object.freeze({
      operation: aOperation,
      nativeControlTurn: aControl,
      originalProcesses: Object.freeze([...originals]),
    });
    const writes = sent.length;
    await cancelCodexTurn(sessionId, stale);
    await stopCodexSession(sessionId, stale);
    await expect(retireOriginalCodexWriter(sessionId, stale)).rejects.toThrow("cannot be verified");
    await expect(
      steerCodexTurn({
        sessionId,
        cwd: "/repo",
        model: "codex:gpt-5.4",
        text: "stale steer",
        nativeControlTurn: aControl,
        operationContext: stale,
      }),
    ).rejects.toThrow(/replaced|cancelled/);
    expect(sent).toHaveLength(writes);
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill"),
    ).toHaveLength(0);
    const request = parse().filter((message) => message.method === "turn/start")[1];
    reply(request.id as number, { turn: { id: "turn_2", status: "inProgress" } });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_2", status: "completed" } });
    await b;
    await stopCodexSession(sessionId, stale);
    await expect(retireOriginalCodexWriter(sessionId, stale)).rejects.toThrow("cannot be verified");
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill"),
    ).toHaveLength(0);
    expect([...originals]).toEqual([physical]);
    expect(
      processConstructions.created.filter((process) => process.sessionId === sessionId),
    ).toEqual([physical]);
    const starts = processConstructions.operations.filter(
      (operation) =>
        operation.kind === "write" && JSON.parse(String(operation.args[0])).method === "turn/start",
    );
    const bindings = processConstructions.operations.filter(
      (operation) => operation.kind === "bind",
    );
    expect(
      starts.map((operation) => processConstructions.originalWriter(operation.writer!)),
    ).toEqual([
      bindings.find((operation) => operation.args[0] === aControl)!.writer,
      bindings.find((operation) => operation.args[0] === bControl)!.writer,
    ]);
    expect(starts[0].writer).not.toBe(starts[1].writer);
    expect(sent.join("\n")).not.toMatch(/never-provider-wire|nativeControlTurn|operationContext/);
    await stopCodexSession(sessionId);
  });

  it("retires only a settled original writer, waits physical cleanup and preserves its resume identity", async () => {
    const sessionId = "codex-original-transfer";
    const context = Object.freeze({ operation: Object.freeze({}) });
    const { turn } = await startTurn(sessionId, { operationContext: context });
    await expect(retireOriginalCodexWriter(sessionId, context)).rejects.toThrow(
      "still has active work",
    );
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill"),
    ).toHaveLength(0);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    let release!: () => void;
    killChild.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    let retired = false;
    const cleanup = retireOriginalCodexWriter(sessionId, context).then(() => {
      retired = true;
    });
    await waitFor(() => !!release, "original physical retirement");
    expect(retired).toBe(false);
    release();
    await cleanup;
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill"),
    ).toHaveLength(1);
    await expect(retireOriginalCodexWriter(sessionId, context)).rejects.toThrow(
      "cannot be verified",
    );
    sent.length = 0;
    const resumed = await startTurn(sessionId, { expectResume: true });
    expect(parse().find((message) => message.method === "thread/resume")?.params).toMatchObject({
      threadId: "thr_1",
    });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await resumed.turn;
    await stopCodexSession(sessionId);
  });

  it("does not certify missing ownership after original physical retirement fails", async () => {
    const sessionId = "codex-original-transfer-failed";
    const context = Object.freeze({ operation: Object.freeze({}) });
    const { turn } = await startTurn(sessionId, { operationContext: context });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    killChild.mockRejectedValueOnce(new Error("original cleanup unknown"));
    await expect(retireOriginalCodexWriter(sessionId, context)).rejects.toThrow(
      "previous provider has not stopped",
    );
    await expect(retireOriginalCodexWriter(sessionId, context)).rejects.toThrow(
      "cannot be verified",
    );
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill"),
    ).toHaveLength(1);
    // Explicit fixture teardown can join the retained failed physical ledger;
    // the transfer hook itself must never select a replacement by session ID.
    await stopCodexSession(sessionId);
  });

  it("joins verified natural exit of the exact settled writer", async () => {
    const sessionId = "codex-original-natural-exit";
    const context = Object.freeze({ operation: Object.freeze({}) });
    const { turn } = await startTurn(sessionId, { operationContext: context });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    const original = processConstructions.created.find(
      (process) => process.sessionId === sessionId,
    );
    let release!: () => void;
    killChild.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    onExit?.(0);
    let retired = false;
    const retirement = retireOriginalCodexWriter(sessionId, context).then(() => {
      retired = true;
    });
    void retirement.catch(() => {});
    await waitFor(() => !!release, "exact exited construction settlement");
    expect(retired).toBe(false);
    release();
    await retirement;
    expect(
      processConstructions.operations
        .filter((operation) => operation.kind === "kill")
        .map((operation) => operation.handle),
    ).toEqual([original]);
    sent.length = 0;
    const replacement = await startTurn(sessionId, { expectResume: true });
    await expect(retireOriginalCodexWriter(sessionId, context)).rejects.toMatchObject({
      reason: "original_unverified",
    });
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill"),
    ).toHaveLength(1);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await replacement.turn;
    await stopCodexSession(sessionId);
  });

  it("keeps A observable while changed-cwd/policy B is queued and cancelled, then admits fresh C", async () => {
    const sessionId = "codex-queued-source-writer";
    const aControl = Object.freeze({}) as ControlTurnHandle,
      bControl = Object.freeze({}) as ControlTurnHandle;
    const aOperation = Object.freeze({}),
      bOperation = Object.freeze({});
    const originals = new Set<ChildProcessHandle>();
    const a = await startTurn(sessionId, {
      nativeControlTurn: aControl,
      operationContext: Object.freeze({ operation: aOperation }),
      onOriginalProcess: (process) => {
        originals.add(process);
      },
    });
    const bEvents: HarnessEvent[] = [];
    const b = sendCodexTurn({
      sessionId,
      cwd: "/other-repo",
      model: "codex:gpt-5.4",
      runtimeMode: "full-access",
      intent: "plan",
      text: "queued never sent",
      attachments: [],
      nativeControlTurn: bControl,
      operationContext: Object.freeze({ operation: bOperation }),
      onOriginalProcess: (process) => {
        originals.add(process);
      },
      onEvent: (event) => bEvents.push(event),
    });
    const outcome = b.catch((error: unknown) => error);
    expect(
      processConstructions.created.filter((process) => process.sessionId === sessionId),
    ).toHaveLength(1);
    expect(killChild).not.toHaveBeenCalled();
    notify("item/agentMessage/delta", { itemId: "active-a-during-b-queue", delta: "still A" });
    await waitFor(
      () =>
        [...a.events, ...bEvents].some(
          (event) => event.type === "message.delta" && event.text === "still A",
        ),
      "active A output while B queued",
    );
    expect(a.events).toContainEqual(
      expect.objectContaining({ type: "message.delta", text: "still A" }),
    );
    expect(bEvents).toEqual([]);
    await cancelCodexTurn(
      sessionId,
      Object.freeze({
        operation: bOperation,
        nativeControlTurn: bControl,
        originalProcesses: Object.freeze([...originals]),
      }),
    );
    expect(parse().filter((message) => message.method === "turn/start")).toHaveLength(1);
    expect(parse().some((message) => message.method === "turn/interrupt")).toBe(false);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await a.turn;
    expect(String(await outcome)).toContain("cancelled");
    expect(bEvents).toEqual([]);
    expect(
      processConstructions.operations.filter(
        (operation) => operation.kind === "bind" && operation.args[0] === bControl,
      ),
    ).toHaveLength(0);
    const c = sendCodexTurn({
      sessionId,
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      text: "fresh c",
      attachments: [],
      nativeControlTurn: Object.freeze({}) as ControlTurnHandle,
      operationContext: Object.freeze({ operation: Object.freeze({}) }),
      onOriginalProcess: (process) => {
        originals.add(process);
      },
      onEvent: () => {},
    });
    await waitFor(
      () => parse().filter((message) => message.method === "turn/start").length === 2,
      "explicit fresh C start",
    );
    const request = parse().filter((message) => message.method === "turn/start")[1];
    reply(request.id as number, { turn: { id: "turn_c", status: "inProgress" } });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_c", status: "completed" } });
    await c;
    expect(
      processConstructions.created.filter((process) => process.sessionId === sessionId),
    ).toHaveLength(1);
    expect(originals.size).toBe(1);
    await stopCodexSession(sessionId);
  });

  it.each([true, false])(
    "applies current bycoda skill restrictions (%s) on resume without removing native owner disables",
    async (disabled) => {
      const { turn } = await startTurn("codex-policy", {
        resume: true,
        skillPolicy: { disabledNames: disabled ? ["good-css"] : [], disabledPaths: [] },
      });
      const params = parse().find((entry) => entry.method === "thread/resume")!.params as Record<
        string,
        unknown
      >;
      expect(params.config).toEqual({
        "skills.config": [
          { path: "/skills/owner-off/SKILL.md", enabled: false },
          ...(disabled ? [{ path: "/skills/good-css/SKILL.md", enabled: false }] : []),
        ],
      });
      expect(parse().some((entry) => entry.method === "skills/config/write")).toBe(false);
      // Replacing developer_instructions would drop Codex's built-in mode prompt.
      expect(parse().find((entry) => entry.method === "turn/start")?.params).toMatchObject({
        collaborationMode: { settings: { developer_instructions: null } },
      });
      notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      await turn;
    },
  );

  it("gives an added account the shared Codex skills without writing to its profile", async () => {
    const installedSkills = [
      { name: "aso", path: "/home/me/.codex/skills/aso/SKILL.md", source: "codex", scope: "user" },
      { name: "seo", path: "/home/me/.codex/skills/seo/SKILL.md", source: "codex", scope: "user" },
      {
        name: "imagegen",
        path: "/home/me/.codex/skills/.system/imagegen/SKILL.md",
        source: "codex",
        scope: "user",
      },
      {
        name: "css",
        path: "/home/me/.agents/skills/css/SKILL.md",
        source: "agents",
        scope: "user",
      },
    ];
    const roots = () => parse().filter((m) => m.method === "skills/extraRoots/set");
    const added = await startTurn("codex-added", { providerAccountId: "work", installedSkills });
    // Codex reads `.agents` and its own system skills in every profile.
    expect(roots().map((m) => m.params)).toEqual([{ extraRoots: ["/home/me/.codex/skills"] }]);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await added.turn;
  });

  it("uses the server-resolved model for native plan mode when selection is empty", async () => {
    const { turn } = await startTurn("native-plan-model", {
      model: "",
      resolvedModel: "native-configured-model",
      intent: "plan",
    });
    expect(parse().find((m) => m.method === "turn/start")?.params).toMatchObject({
      collaborationMode: { mode: "plan", settings: { model: "native-configured-model" } },
      sandboxPolicy: { type: "readOnly" },
    });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
  });
  it("publishes aggregate parent turn metrics without including child usage", async () => {
    const { events, turn } = await startTurn("codex-usage", { resume: true });
    const usage = (threadId: string, input: number, cached: number, output: number) =>
      notify("thread/tokenUsage/updated", {
        threadId,
        turnId: "turn_1",
        tokenUsage: {
          last: { inputTokens: 1_000, cachedInputTokens: 800, outputTokens: 100 },
          total: { inputTokens: input, cachedInputTokens: cached, outputTokens: output },
        },
      });
    usage("thr_1", 11_000, 9_800, 1_100);
    usage("child_1", 100_000, 90_000, 10_000);
    usage("thr_1", 12_000, 10_600, 1_200);
    usage("thr_1", 12_000, 10_600, 1_200);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    const metrics = events.filter((event) => event.type === "turn.metrics");
    expect(metrics).toHaveLength(3);
    expect(metrics.at(-1)).toEqual({
      type: "turn.metrics",
      inputTokens: 2_000,
      cacheReadTokens: 1_600,
      outputTokens: 200,
      cacheHitPercent: 80,
    });
  });

  it.each(["status", "pause", "clear"])(
    "handles /goal %s without starting an agent turn",
    async (action) => {
      const { turn } = await startTurn("codex-live");
      notify("turn/completed", {
        threadId: "thr_1",
        turn: { id: "turn_1", status: "completed" },
      });
      await turn;
      const events: HarnessEvent[] = [];
      const command = sendCodexTurn({
        sessionId: "codex-live",
        cwd: "/repo",
        model: "codex:gpt-5.4",
        runtimeMode: "supervised",
        text: `/goal ${action}`,
        attachments: [],
        onEvent: (event) => events.push(event),
      });
      const method = `thread/goal/${action === "status" ? "get" : action === "pause" ? "set" : "clear"}`;
      await waitFor(() => parse().some((m) => m.method === method), method);
      reply(parse().find((m) => m.method === method)!.id as number, {
        goal: {
          objective: "Ship",
          status: action === "pause" ? "paused" : "active",
          tokensUsed: 10,
        },
      });
      await command;
      expect(parse().filter((m) => m.method === "turn/start")).toHaveLength(1);
      expect(events).toContainEqual({ type: "message.completed" });
      expect(
        events.some(
          (event) =>
            event.type === "message.delta" &&
            event.text.includes(action === "clear" ? "cleared" : "Ship"),
        ),
      ).toBe(true);
    },
  );
  it("sets a persistent goal before starting work and sends the objective as turn text", async () => {
    const { turn } = await startTurn("codex-live", {
      text: "/goal keep tests green",
    });
    const set = parse().find((m) => m.method === "thread/goal/set")!;
    expect(set.params).toEqual({
      threadId: "thr_1",
      objective: "keep tests green",
      status: "active",
    });
    const start = parse().find((m) => m.method === "turn/start")!;
    expect((start.params as { input: unknown }).input).toEqual([
      { type: "text", text: "keep tests green" },
    ]);
    notify("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
  });

  it("waits for the first skill list and refreshes edited skills on the next turn", async () => {
    const { turn } = await startTurn("codex-live", {
      text: "$review inspect this",
    });
    const start = parse().find((m) => m.method === "turn/start")!;
    expect((start.params as { input: unknown[] }).input).toContainEqual({
      type: "skill",
      name: "review",
      path: "/skills/review/SKILL.md",
    });
    expect(parse().find((m) => m.method === "skills/list")!.params).toEqual({
      cwds: ["/repo"],
      forceReload: true,
    });
    notify("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
    const next = sendCodexTurn({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      text: "$review again",
      attachments: [],
      onEvent: () => {},
    });
    await waitFor(
      () => parse().filter((m) => m.method === "skills/list").length === 2,
      "skills refresh",
    );
    reply(parse().filter((m) => m.method === "skills/list")[1]!.id as number, {
      data: [{ skills: [{ name: "review", path: "/new/review/SKILL.md" }] }],
    });
    await waitFor(
      () => parse().filter((m) => m.method === "turn/start").length === 2,
      "second turn",
    );
    const second = parse().filter((m) => m.method === "turn/start")[1]!;
    expect((second.params as { input: unknown[] }).input).toContainEqual({
      type: "skill",
      name: "review",
      path: "/new/review/SKILL.md",
    });
    reply(second.id as number, { turn: { id: "turn_2" } });
    notify("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_2", status: "completed" },
    });
    await next;
  });
  it("reads skill configuration and inventory together, and no inventory when nothing is disabled", async () => {
    const coldStart = async (sessionId: string, disabledNames: string[]) => {
      const skillPolicy = { disabledNames, disabledPaths: [] };
      const input = { cwd: "/repo", model: "codex:test", runtimeMode: "supervised" as const };
      const onEvent = () => undefined;
      const sentFrom = parse().length;
      const sent = () => parse().slice(sentFrom);
      const turn = sendCodexTurn({ ...input, sessionId, skillPolicy, text: "hi", onEvent });
      await waitFor(() => has(sent, "initialize"), "initialize");
      reply(sent().find((m) => m.method === "initialize")!.id as number, {});
      return { sent, turn: turn.catch(() => undefined) };
    };
    const has = (sent: () => ReturnType<typeof parse>, method: string) =>
      sent().some((m) => m.method === method);
    // Neither read needs the other's answer.
    const both = await coldStart("policy-reads", ["review"]);
    await waitFor(() => has(both.sent, "config/read") && has(both.sent, "skills/list"), "reads");
    await stopCodexSession("policy-reads");
    await both.turn;

    const none = await coldStart("policy-empty", []);
    await waitFor(() => has(none.sent, "config/read"), "skill configuration");
    reply(none.sent().find((m) => m.method === "config/read")!.id as number, {});
    await waitFor(() => has(none.sent, "thread/start"), "thread/start");
    expect(has(none.sent, "skills/list")).toBe(false);
    await stopCodexSession("policy-empty");
    await none.turn;
  });

  it("fails an unanswered startup instead of holding the session queue forever", async () => {
    vi.useFakeTimers();
    const events: HarnessEvent[] = [];
    try {
      const turn = sendCodexTurn({
        sessionId: "unanswered",
        cwd: "/repo",
        model: "codex:test",
        runtimeMode: "supervised",
        text: "hello",
        attachments: [],
        onEvent: (event) => events.push(event),
      });
      const outcome = turn.catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(60_001);
      expect(await outcome).toContain("initialize response timed out");
      // A slow start says so instead of leaving "Waiting for Codex" unexplained.
      expect(
        events.flatMap((event) =>
          event.type === "status" && event.key === "provider-starting" ? [event.text] : [],
        ),
      ).toEqual(["Starting Codex…", ""]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("joins a held pending-start cleanup and retries retirement before a fresh start", async () => {
    const sessionId = "retirement-pending-start-original";
    let rejectOriginal!: (error: Error) => void;
    const physicalCleanup = new Promise<void>((_resolve, reject) => {
      rejectOriginal = reject;
    });
    killChild.mockImplementationOnce(() => physicalCleanup);
    vi.useFakeTimers();
    const turn = sendCodexTurn({
      sessionId,
      cwd: "/repo",
      model: "codex:test",
      runtimeMode: "supervised",
      text: "hello",
      attachments: [],
      onEvent: () => undefined,
    });
    const outcome = turn.catch((error: unknown) => error);
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(60_001);
    const original = processConstructions.created.find((handle) => handle.sessionId === sessionId)!;
    expect(original).toBeDefined();
    expect(
      processConstructions.operations.filter((op) => op.kind === "spawn" && op.handle === original),
    ).toHaveLength(1);
    expect(parse().some((message) => message.method === "initialize")).toBe(true);
    expect(
      processConstructions.operations.filter((op) => op.kind === "kill" && op.handle === original),
    ).toHaveLength(1);
    expect(settled).toBe(false);
    const repeatedStop = stopCodexSession(sessionId).catch((error: unknown) => error);
    let stopped = false;
    void repeatedStop.then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toBe(false);
    rejectOriginal(new Error("Original construction retirement remains unknown"));
    // The turn keeps its original error; Stop reports unfinished retirement
    // and retries the original construction before allowing a fresh start.
    const failure = await outcome;
    expect(String(failure)).toContain("initialize response timed out");
    expect(String(await repeatedStop)).toContain("has not stopped");
    await expect(stopCodexSession(sessionId)).resolves.toBeUndefined();
    expect(
      processConstructions.operations.filter((op) => op.kind === "kill" && op.handle === original),
    ).toHaveLength(2);
    const spawnedBefore = processConstructions.operations.filter(
      (op) => op.kind === "spawn",
    ).length;
    // A retry starts a fresh process instead of replaying the cached failure.
    const retry = sendCodexTurn({
      sessionId,
      cwd: "/repo",
      model: "codex:test",
      runtimeMode: "supervised",
      text: "retry",
      attachments: [],
      onEvent: () => undefined,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(String(await retry)).toContain("initialize response timed out");
    const spawns = processConstructions.operations.filter((op) => op.kind === "spawn");
    expect(spawns).toHaveLength(spawnedBefore + 1);
    const retried = spawns.at(-1)!.handle;
    expect(retried).not.toBe(original);
    vi.useRealTimers();
    sent.length = 0;
    const fresh = await startTurn("retirement-pending-start-unrelated");
    const replacement = processConstructions.created.find(
      (handle) => handle.sessionId === "retirement-pending-start-unrelated",
    )!;
    expect(replacement).not.toBe(original);
    expect(
      processConstructions.operations.filter(
        (op) => op.kind === "spawn" && op.handle === replacement,
      ),
    ).toHaveLength(1);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await fresh.turn;
    await stopCodexSession("retirement-pending-start-unrelated");
    expect(
      processConstructions.operations.filter((op) => op.kind === "kill").map((op) => op.handle),
    ).toEqual([original, original, retried, replacement]);
  });

  it("does not apply the startup deadline to an accepted long running turn", async () => {
    const { turn } = await startTurn("long-running");
    vi.useFakeTimers();
    try {
      let settled = false;
      void turn.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(180_000);
      expect(settled).toBe(false);
      notify("turn/completed", {
        threadId: "thr_1",
        turn: { id: "turn_1", status: "completed" },
      });
      await turn;
    } finally {
      vi.useRealTimers();
    }
  });
  beforeEach(() => {
    sent.length = 0;
    clearOnLine();
    writeChild.mockClear();
    saveGeneratedImage.mockClear();
    deleteGeneratedImages.mockClear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await stopCodexSession("codex-live");
    __codexTestReset();
  });

  it("reports when the provider accepts a turn", async () => {
    const onAccepted = vi.fn();
    const { turn } = await startTurn("codex-live", { onAccepted });

    await waitFor(() => onAccepted.mock.calls.length === 1, "turn acceptance");
    expect(onAccepted).toHaveBeenCalledOnce();
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it.each([
    ["Provider stdout message exceeded the 64 MiB limit; Bycoda host stopped the process."],
    [undefined],
  ])("reports the process exit reason during an active turn: %s", async (reason) => {
    const { turn } = await startTurn("codex-exit-reason");
    const failed = expect(turn).rejects.toThrow(reason ?? "Codex app-server exited (exit code 1)");
    onExit!(1, reason);
    await failed;
  });

  it("reopens a thread when app access changes its network policy", async () => {
    const first = await startTurn("codex-live", { runtimeMode: "auto" });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await first.turn;

    sent.length = 0;
    const appTurn = await startTurn("codex-live", {
      runtimeMode: "auto",
      controlsAgents: true,
      expectResume: true,
    });
    expect(parse().find((message) => message.method === "thread/resume")?.params).toMatchObject({
      sandboxPolicy: { networkAccess: true },
    });
    expect(parse().find((message) => message.method === "turn/start")?.params).toMatchObject({
      sandboxPolicy: { networkAccess: true },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await appTurn.turn;

    sent.length = 0;
    const ordinaryTurn = await startTurn("codex-live", {
      runtimeMode: "auto",
      expectResume: true,
    });
    expect(parse().find((message) => message.method === "thread/resume")?.params).toMatchObject({
      sandboxPolicy: { type: "workspaceWrite" },
    });
    expect(
      (
        parse().find((message) => message.method === "thread/resume")?.params as {
          sandboxPolicy: Record<string, unknown>;
        }
      ).sandboxPolicy,
    ).not.toHaveProperty("networkAccess");
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await ordinaryTurn.turn;
  });

  it("materializes image generations before completing the turn", async () => {
    const { events, turn } = await startTurn("codex-live");

    notify("item/started", {
      item: { id: "image_1", type: "imageGeneration", size: "1024x1280" },
    });
    const started = { type: "image.generationStarted", itemId: "image_1", aspectRatio: 0.8 };
    expect(events).toContainEqual(started);
    expect(saveGeneratedImage).not.toHaveBeenCalled();

    notify("item/completed", {
      item: {
        id: "image_1",
        type: "imageGeneration",
        result: "aW1hZ2U=",
        revisedPrompt: "A clean product photo",
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    expect(saveGeneratedImage).toHaveBeenCalledWith({
      data: "aW1hZ2U=",
      name: "generated-image",
    });
    expect(events).toContainEqual({
      type: "image.generated",
      itemId: "image_1",
      path: "/app-data/generated-images/image.png",
      name: "generated-image",
      mimeType: "image/png",
      size: 8,
      alt: "A clean product photo",
    });
    expect(events.reduce(applyHarnessEvent, newSession("codex", "/repo")).blocks).toMatchObject([
      {
        role: "image",
        imageGeneration: { status: "completed", aspectRatio: 0.8 },
        image: {
          path: "/app-data/generated-images/image.png",
          mimeType: "image/png",
        },
      },
    ]);
  });

  it("settles an unfinished image when Codex interrupts the turn", async () => {
    const { events, turn } = await startTurn("codex-live");
    notify("item/started", { item: { id: "image_1", type: "imageGeneration" } });
    notify("turn/completed", { turn: { id: "turn_1", status: "interrupted" } });
    await turn;

    expect(events.filter((event) => event.type.startsWith("image."))).toEqual([
      { type: "image.generationStarted", itemId: "image_1" },
      { type: "image.generationEnded", itemId: "image_1", status: "stopped" },
    ]);
  });

  it("replaces the pending image with a failure if saving the result fails", async () => {
    saveGeneratedImage.mockRejectedValueOnce(new Error("disk full"));
    const { events, turn } = await startTurn("codex-live");
    notify("item/started", { item: { id: "image_1", type: "imageGeneration" } });
    notify("item/completed", {
      item: { id: "image_1", type: "imageGeneration", result: "aW1hZ2U=" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    expect(events).toContainEqual({
      type: "image.generationEnded",
      itemId: "image_1",
      status: "failed",
    });
    expect(events.some(({ type }) => type === "session.error")).toBe(false);
  });

  it("keeps later notifications ordered after delayed image materialization", async () => {
    let release: (() => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              path: "/app-data/generated-images/image.png",
              mimeType: "image/png",
              size: 8,
            });
        }),
    );
    const { events, turn } = await startTurn("codex-live");
    notify("item/completed", {
      item: { id: "image_1", type: "imageGeneration", result: "aW1hZ2U=" },
    });
    notify("item/agentMessage/delta", {
      itemId: "after_image",
      delta: "after image",
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await Promise.resolve();

    expect(
      events.some((event) => event.type === "message.delta" && event.text === "after image"),
    ).toBe(false);
    release?.();
    await turn;
    await Promise.resolve();
    notify("item/agentMessage/delta", {
      itemId: "post_turn",
      delta: "post turn",
    });

    expect(
      events.some((event) => event.type === "message.delta" && event.text === "post turn"),
    ).toBe(true);
  });

  it("cleans up an image that finishes saving after cancellation", async () => {
    let release: (() => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              path: "/app-data/generated-images/image.png",
              mimeType: "image/png",
              size: 8,
            });
        }),
    );
    const { turn } = await startTurn("codex-live");
    notify("item/completed", {
      item: { id: "image_1", type: "imageGeneration", result: "aW1hZ2U=" },
    });
    const cancelling = cancelCodexTurn("codex-live");
    await waitFor(
      () => parse().some((message) => message.method === "turn/interrupt"),
      "interrupt",
    );
    reply(parse().find((message) => message.method === "turn/interrupt")!.id as number, {});
    await cancelling;
    release?.();
    await turn;

    expect(deleteGeneratedImages).toHaveBeenCalledWith(["/app-data/generated-images/image.png"]);
  });

  it("does not flush queued notifications after the session stops", async () => {
    let release: (() => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              path: "/app-data/generated-images/image.png",
              mimeType: "image/png",
              size: 8,
            });
        }),
    );
    const { events, turn } = await startTurn("codex-live");
    notify("item/completed", {
      item: { id: "image_1", type: "imageGeneration", result: "aW1hZ2U=" },
    });
    notify("item/agentMessage/delta", {
      itemId: "after_image",
      delta: "after image",
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await stopCodexSession("codex-live");
    release?.();
    await turn;
    await Promise.resolve();

    expect(
      events.some((event) => event.type === "message.delta" && event.text === "after image"),
    ).toBe(false);
    expect(events.some((event) => event.type === "image.generated")).toBe(false);
    expect(deleteGeneratedImages).toHaveBeenCalledWith(["/app-data/generated-images/image.png"]);
  });

  it.each([
    { name: "fully streamed", chunks: ["Here is the ", "final answer."] },
    { name: "partially streamed", chunks: ["Here is the "] },
    { name: "completion only", chunks: [] },
  ])("emits a $name final answer once after commentary", async ({ chunks }) => {
    const { events, turn } = await startTurn("codex-live");
    const commentary = "I'll inspect the workspace first.\n\n";
    const answer = "Here is the final answer.";
    notify("item/agentMessage/delta", {
      itemId: "commentary",
      delta: commentary,
    });
    notify("item/completed", {
      item: { id: "commentary", type: "agentMessage", text: commentary },
    });
    for (const delta of chunks) {
      notify("item/agentMessage/delta", { itemId: "final", delta });
    }
    // A repeated completion must also be harmless.
    for (let i = 0; i < 2; i++) {
      notify("item/completed", {
        item: { id: "final", type: "agentMessage", text: answer },
      });
    }
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    expect(
      events
        .filter((event) => event.type === "message.delta")
        .map((event) => event.text)
        .join(""),
    ).toBe(commentary + answer);
    const session = events.reduce(applyHarnessEvent, newSession("codex", "/repo"));
    expect(session.blocks).toMatchObject([
      { role: "assistant", text: commentary, streaming: false },
      { role: "assistant", text: answer, streaming: false },
    ]);
  });

  it("keeps streamed Codex updates separate when completion snapshots are omitted", async () => {
    const { events, turn } = await startTurn("codex-live");
    for (const [id, text] of [
      ["commentary_1", "Inspecting the session."],
      ["commentary_2", "Found the cause."],
      ["answer", "Fixed and verified."],
    ]) {
      notify("item/agentMessage/delta", { itemId: id, delta: text });
      notify("item/completed", { item: { id, type: "agentMessage" } });
    }
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
    const session = events.reduce(applyHarnessEvent, newSession("codex", "/repo"));
    expect(
      session.blocks.filter((block) => block.role === "assistant").map((block) => block.text),
    ).toEqual(["Inspecting the session.", "Found the cause.", "Fixed and verified."]);
  });

  it("keeps completion history for separate items and preserves repeated tokens", async () => {
    const { events, turn } = await startTurn("codex-live");
    const complete = (id: string, text: string) =>
      notify("item/completed", {
        item: { id, type: "agentMessage", text },
      });
    complete("first", "Earlier commentary.\n\n");
    for (const delta of ["very ", "very ", "good."]) {
      notify("item/agentMessage/delta", { itemId: "second", delta });
    }
    complete("first", "Earlier commentary.\n\n");
    complete("second", "very very good.");
    // The same text in a different item is real new output.
    complete("third", "Earlier commentary.\n\n");
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
    expect(
      events.filter((event) => event.type === "message.delta").map((event) => event.text),
    ).toEqual(["Earlier commentary.\n\n", "very ", "very ", "good.", "Earlier commentary.\n\n"]);
  });

  it("deduplicates reasoning completions per item", async () => {
    const { events, turn } = await startTurn("codex-live");
    for (const [itemId, text] of [
      ["reason_1", "First thought."],
      ["reason_2", "Next thought."],
    ]) {
      notify("item/reasoning/summaryTextDelta", {
        itemId,
        summaryIndex: 0,
        delta: text,
      });
      notify("item/completed", {
        item: {
          id: itemId,
          type: "reasoning",
          summary: [{ type: "summary_text", text }],
        },
      });
    }
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
    expect(
      events.filter((event) => event.type === "reasoning.delta").map((event) => event.text),
    ).toEqual(["First thought.", "Next thought."]);
  });

  it("resets text tracking between turns when an item id is reused", async () => {
    const itemId = "reused_item";
    const { events, turn } = await startTurn("codex-live");
    const text = "The answer.";
    const complete = () =>
      notify("item/completed", {
        item: { id: itemId, type: "agentMessage", text },
      });
    notify("item/agentMessage/delta", { itemId, delta: text });
    complete();
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    const nextTurn = sendCodexTurn({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      text: "Repeat the answer",
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => parse().filter((m) => m.method === "turn/start").length === 2, "next turn");
    const request = parse().filter((m) => m.method === "turn/start")[1];
    reply(request.id as number, { turn: { id: "turn_2" } });
    notify("turn/started", { turn: { id: "turn_2" } });
    complete();
    notify("turn/completed", { turn: { id: "turn_2", status: "completed" } });
    await nextTurn;
    expect(
      events.filter((event) => event.type === "message.delta").map((event) => event.text),
    ).toEqual([text, text]);
  });

  it("keeps retries and HTTP fallback out of a successful turn's transcript", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const { events, turn } = await startTurn("codex-live");
    const settled = vi.fn();
    void turn.then(settled);
    const beforeRetries = [...events];
    for (let attempt = 1; attempt <= 5; attempt++) {
      notify("error", {
        threadId: "thr_1",
        turnId: "turn_1",
        error: { message: `Reconnecting... ${attempt}/5` },
        willRetry: true,
      });
    }
    const fallback =
      "Falling back from WebSockets to HTTPS transport. unexpected status 404 Not Found: Unknown endpoint: GET /v1/responses, url: ws://127.0.0.1:19101/v1/responses";
    notify("warning", { threadId: "thr_1", message: fallback });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    // Retries surface only as a transient status, never as transcript events.
    const retryStatus = (event: unknown) =>
      (event as { type?: string; key?: string }).type === "status" &&
      (event as { key?: string }).key === "provider-retry";
    expect(withoutTurnIdentity(events.filter((event) => !retryStatus(event)))).toEqual(
      withoutTurnIdentity(beforeRetries),
    );
    expect(events.filter(retryStatus).at(-1)).toMatchObject({ text: "Reconnecting... 5/5" });
    expect(debug).toHaveBeenCalledTimes(6);
    expect(debug).toHaveBeenCalledWith(expect.any(String), fallback);

    notify("item/agentMessage/delta", { delta: "The answer" });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
    expect(settled).toHaveBeenCalledOnce();
    const session = events.reduce(
      applyHarnessEvent,
      newSession("codex", "/repo", "codex:gpt-5.4", "supervised"),
    );
    expect(session.blocks).toMatchObject([
      { role: "assistant", text: "The answer", streaming: false },
    ]);
  });

  it("resumes a legacy thread when the missing account resolves to default", async () => {
    const { turn } = await startTurn("codex-live", {
      resume: true,
      providerAccountId: "default",
    });
    expect(parse().some((message) => message.method === "thread/resume")).toBe(true);
    expect(parse().some((message) => message.method === "thread/start")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("continues the stored thread without requesting its image-heavy transcript", async () => {
    const { turn } = await startTurn("codex-metadata-resume", { resume: true });
    expect(parse().find((message) => message.method === "thread/resume")?.params).toMatchObject({
      threadId: "thr_1",
      excludeTurns: true,
    });
    expect(parse().find((message) => message.method === "turn/start")?.params).toMatchObject({
      threadId: "thr_1",
    });
    expect(parse().some((message) => message.method === "thread/start")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("does not resume a legacy default thread under a named account", async () => {
    const { turn } = await startTurn("codex-live", {
      resume: true,
      providerAccountId: "account-work",
      expectResume: false,
    });
    expect(parse().some((message) => message.method === "thread/start")).toBe(true);
    expect(parse().some((message) => message.method === "thread/resume")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("still surfaces a terminal failure after transport retries", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const { events, turn } = await startTurn("codex-live");
    notify("error", {
      error: { message: "Reconnecting... 5/5" },
      willRetry: true,
    });
    const message = "Response stream disconnected after too many failed attempts";
    notify("error", { error: { message }, willRetry: false });
    expect(events).toContainEqual({ type: "session.error", message });
    notify("turn/completed", {
      turn: { id: "turn_1", status: "failed", error: { message } },
    });
    await turn;
    const session = events.reduce(
      applyHarnessEvent,
      newSession("codex", "/repo", "codex:gpt-5.4", "supervised"),
    );
    expect(session.blocks).toContainEqual(
      expect.objectContaining({ role: "system", text: message }),
    );
    expect(session.blocks.some((block) => block.text.includes("Reconnecting"))).toBe(false);
  });

  it.each([false, true])(
    "answers the external clock before thread setup finishes, resume=%s",
    async (resume) => {
      vi.spyOn(Date, "now").mockReturnValue(1_789_000_000_789);
      const { events, turn } = await startTurn("codex-live", {
        resume,
        beforeThreadReply: async () => {
          onLine!(
            JSON.stringify({
              id: "clock_setup",
              method: "currentTime/read",
              params: { threadId: "thr_1" },
            }),
          );
          await Promise.resolve();
        },
      });
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
      expect(parse().find((m) => m.id === "clock_setup")).toEqual({
        id: "clock_setup",
        result: { currentTimeAt: 1_789_000_000 },
      });
      expect(events.some((e) => e.type === "session.error")).toBe(false);
    },
  );

  it("shows async questions without blocking later messages and steers with the answer", async () => {
    const { events, turn } = await startTurn("codex-live");
    notifyAsyncQuestion("async_question");
    const question = events.find((event) => event.type === "question.asked")!;
    expect(question).toMatchObject({
      callId: "async_question",
      questions: [{ id: "q1", prompt: "Which source?", allowCustom: true }],
    });
    expect(question.autoResolveAt).toBeUndefined();
    notify("item/agentMessage/delta", {
      itemId: "next",
      delta: "Still working",
    });
    expect(events).toContainEqual({
      type: "message.delta",
      text: "Still working",
    });
    expect(parse().some((message) => message.method === "turn/steer")).toBe(false);
    respondCodexQuestion("codex-live", question.requestId, {
      kind: "answered",
      answers: { q1: ["Remote"] },
    });
    respondCodexQuestion("codex-live", question.requestId, {
      kind: "answered",
      answers: { q1: ["Remote"] },
    });
    const steer = parse().find((message) => message.method === "turn/steer")!;
    expect(steer.params).toEqual({
      threadId: "thr_1",
      expectedTurnId: "turn_1",
      input: [{ type: "text", text: "Which source?\nRemote" }],
    });
    expect(parse().filter((message) => message.method === "turn/steer")).toHaveLength(1);
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    reply(steer.id as number, {});
    await waitFor(
      () => events.some((event) => event.type === "question.resolved"),
      "async answer acceptance",
    );
    expect(events).toContainEqual({
      type: "question.resolved",
      requestId: question.requestId,
      decision: "answered",
      reply: { kind: "answered", answers: { q1: ["Remote"] } },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("queues async and server-request questions together and ignores repeated snapshots", async () => {
    const { events, turn } = await startTurn("codex-live");
    notifyAsyncQuestion("async_first");
    notifyAsyncQuestion("async_first");
    onLine!(
      JSON.stringify({
        id: "legacy_question",
        method: "item/tool/requestUserInput",
        params: {
          questions: [{ id: "legacy", question: "Continue?", options: null }],
        },
      }),
    );
    notifyAsyncQuestion("async_last");
    const asked = () => events.filter((event) => event.type === "question.asked");
    expect(asked()).toHaveLength(1);
    respondCodexQuestion("codex-live", asked()[0].requestId, {
      kind: "skipped",
    });
    await waitFor(() => asked().length === 2, "queued server question");
    expect(asked()[1].questions[0].id).toBe("legacy");
    respondCodexQuestion("codex-live", asked()[1].requestId, {
      kind: "skipped",
    });
    await waitFor(() => asked().length === 3, "queued async question");
    expect(parse().find((message) => message.id === "legacy_question")?.result).toEqual({
      answers: {},
    });
    expect(asked()[2].callId).toBe("async_last");
    respondCodexQuestion("codex-live", asked()[2].requestId, {
      kind: "skipped",
    });
    await waitFor(
      () => events.filter((event) => event.type === "question.resolved").length === 3,
      "question queue cleanup",
    );
    notifyAsyncQuestion("async_first");
    expect(asked()).toHaveLength(3);
    expect(parse().some((message) => message.method === "turn/steer")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("keeps an async question available when sending its answer fails", async () => {
    const { events, turn } = await startTurn("codex-live");
    notifyAsyncQuestion("async_question");
    const question = events.find((event) => event.type === "question.asked")!;
    const answer = {
      kind: "answered" as const,
      answers: {},
      custom: { q1: "Another source" },
    };
    respondCodexQuestion("codex-live", question.requestId, answer);
    const steer = parse().find((message) => message.method === "turn/steer")!;
    onLine!(
      JSON.stringify({
        id: steer.id,
        error: { code: -32602, message: "Try again" },
      }),
    );
    await waitFor(
      () =>
        events.some((event) => event.type === "question.updated" && event.delivery === "failed"),
      "failed async answer delivery",
    );
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    expect(events).toContainEqual({
      type: "question.updated",
      requestId: question.requestId,
      delivery: "failed",
      error: "The provider rejected this answer. You can edit it and try again.",
    });
    respondCodexQuestion("codex-live", question.requestId, answer);
    const retry = parse().filter((message) => message.method === "turn/steer")[1];
    expect(retry.params).toMatchObject({
      input: [{ type: "text", text: "Which source?\nAnother source" }],
    });
    reply(retry.id as number, {});
    await waitFor(
      () => events.some((event) => event.type === "question.resolved"),
      "retried async answer",
    );
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("keeps a blocking question open when its response write is uncertain, never resending on its own", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: "question-write",
        method: "item/tool/requestUserInput",
        params: {
          threadId: "thr_1",
          turnId: "turn_1",
          itemId: "question-item",
          questions: [{ id: "scope", question: "Which scope?", options: [{ label: "Local" }] }],
        },
      }),
    );
    const question = events.find((event) => event.type === "question.asked")!;
    expect(question).toMatchObject({ behavior: "blocking", providerTurnId: "turn_1" });
    writeChild.mockRejectedValueOnce(new Error("write interrupted"));
    const answer = { kind: "answered" as const, answers: { scope: ["Local"] } };
    const before = writeChild.mock.calls.length;
    respondCodexQuestion("codex-live", question.requestId, answer);
    await waitFor(
      () =>
        events.some((event) => event.type === "question.updated" && event.delivery === "unknown"),
      "uncertain question delivery",
    );
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    // Unknown delivery must block even explicit retries.
    await Promise.resolve();
    expect(writeChild.mock.calls.length).toBe(before + 1);
    respondCodexQuestion("codex-live", question.requestId, answer);
    await Promise.resolve();
    expect(writeChild.mock.calls.length).toBe(before + 1);
    notify("turn/completed", { turn: { id: "turn_1", status: "interrupted" } });
    await turn;
    expect(events).toContainEqual({
      type: "question.resolved",
      requestId: question.requestId,
      decision: "cancelled",
    });
  });

  it.each([false, true])("keeps async questions open with interaction=%s", async (interact) => {
    const { events, turn } = await startTurn("codex-live");
    vi.useFakeTimers();
    notifyAsyncQuestion("async_question");
    const question = events.find((event) => event.type === "question.asked")!;
    await vi.advanceTimersByTimeAsync(60_000);
    if (interact) keepCodexQuestionOpen("codex-live", question.requestId);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    expect(parse().some((message) => message.method === "turn/steer")).toBe(false);
    respondCodexQuestion("codex-live", question.requestId, { kind: "skipped" });
    await vi.advanceTimersByTimeAsync(0);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("keeps an async question after immediate completion and resumes with the answer", async () => {
    const onAccepted = vi.fn();
    const { events, turn } = await startTurn("codex-live", { onAccepted });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    notifyAsyncQuestion("async_question");
    const question = events.find((event) => event.type === "question.asked")!;
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await Promise.resolve();
    await Promise.resolve();
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    expect(settled).toBe(false);
    respondCodexQuestion("codex-live", question.requestId, {
      kind: "answered",
      answers: { q1: ["Remote"] },
    });
    await waitFor(
      () => parse().filter((message) => message.method === "turn/start").length === 2,
      "answer continuation",
    );
    const continuation = parse().filter((message) => message.method === "turn/start")[1];
    expect(continuation.params).toMatchObject({
      threadId: "thr_1",
      input: [{ type: "text", text: "Which source?\nRemote" }],
      model: "gpt-5.4",
    });
    expect(parse().some((message) => message.method === "turn/steer")).toBe(false);
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    reply(continuation.id as number, { turn: { id: "turn_2" } });
    await waitFor(
      () =>
        events.some((event) => event.type === "question.resolved" && event.decision === "answered"),
      "continuation accepted answer",
    );
    notify("turn/started", { turn: { id: "turn_2", status: "inProgress" } });
    // Asking again in the continuation must survive its immediate completion too.
    notifyAsyncQuestion("async_question", "turn_2");
    notify("turn/completed", { turn: { id: "turn_2", status: "completed" } });
    const questions = events.filter((event) => event.type === "question.asked");
    expect(questions).toHaveLength(2);
    expect(questions[1].requestId).not.toBe(question.requestId);
    respondCodexQuestion("codex-live", questions[1].requestId, { kind: "skipped" });
    await turn;
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({
      type: "question.resolved",
      requestId: question.requestId,
      decision: "answered",
      reply: { kind: "answered", answers: { q1: ["Remote"] } },
    });
  });

  it.each([
    ["an agent", undefined, true],
    ["the owner", true, false],
  ] as const)("starts a skill from %s's answer only for the owner", async (_name, own, blocked) => {
    const answer = { kind: "answered" as const, answers: {}, custom: { q1: "Use $deploy" } };
    const noSkill = expect.objectContaining({ type: "skill", name: "deploy" });
    const { events, turn } = await startTurn("codex-live");
    const asked = () => events.filter((event) => event.type === "question.asked");
    const inputOf = (method: string, index: number) =>
      parse().filter((message) => message.method === method)[index].params as {
        input: unknown[];
      };
    // Sent into the running turn.
    notifyAsyncQuestion("now");
    respondCodexQuestion("codex-live", asked()[0].requestId, answer, own);
    const { input } = inputOf("turn/steer", 0);
    expect(input.some((item) => noSkill.asymmetricMatch(item))).toBe(blocked);
    reply(parse().find((message) => message.method === "turn/steer")!.id as number, {});
    await waitFor(
      () => events.some((event) => event.type === "question.resolved"),
      "answer sent into the turn",
    );
    // Queued, and sent as a new turn.
    notifyAsyncQuestion("later");
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await waitFor(() => asked().length === 2, "second question");
    respondCodexQuestion("codex-live", asked()[1].requestId, answer, own);
    const starts = () => parse().filter((message) => message.method === "turn/start");
    // The owner's `$name` makes Codex list its skills first.
    const listed = new Set<unknown>();
    await waitFor(() => {
      for (const message of parse())
        if (message.method === "skills/list" && !listed.has(message.id)) {
          listed.add(message.id);
          reply(message.id as number, { data: [] });
        }
      return starts().length === 2;
    }, "queued answer");
    expect(inputOf("turn/start", 1).input.some((item) => noSkill.asymmetricMatch(item))).toBe(
      blocked,
    );
    reply(starts()[1].id as number, { turn: { id: "turn_2" } });
    notify("turn/completed", { turn: { id: "turn_2", status: "completed" } });
    await turn;
  });

  it("waits for all queued async replies after completion and sends each answer once", async () => {
    const { events, turn } = await startTurn("codex-live");
    notifyAsyncQuestion("first");
    notifyAsyncQuestion("second");
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    const asked = () => events.filter((event) => event.type === "question.asked");
    respondCodexQuestion("codex-live", asked()[0].requestId, {
      kind: "answered",
      answers: { q1: ["Local"] },
    });
    respondCodexQuestion("codex-live", asked()[0].requestId, {
      kind: "answered",
      answers: { q1: ["Local"] },
    });
    await waitFor(() => asked().length === 2, "second async question");
    expect(parse().filter((message) => message.method === "turn/start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "question.resolved")).toHaveLength(0);
    expect(events).toContainEqual({
      type: "question.updated",
      requestId: asked()[0].requestId,
      delivery: "queued",
    });
    respondCodexQuestion("codex-live", asked()[1].requestId, { kind: "skipped" });
    await waitFor(
      () => parse().filter((message) => message.method === "turn/start").length === 2,
      "queued answer continuation",
    );
    const continuation = parse().filter((message) => message.method === "turn/start")[1];
    expect(continuation.params).toMatchObject({
      input: [{ type: "text", text: "Which source?\nLocal" }],
    });
    reply(continuation.id as number, { turn: { id: "turn_2" } });
    notify("turn/completed", { turn: { id: "turn_2", status: "completed" } });
    await turn;
  });

  it("marks an unaccepted continuation unknown before session failure and retires its card without recording an answer", async () => {
    const { events, turn } = await startTurn("codex-live");
    const outcome = turn.catch(() => undefined);
    notifyAsyncQuestion("queued_failure");
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    const question = events.find((event) => event.type === "question.asked")!;
    respondCodexQuestion("codex-live", question.requestId, {
      kind: "answered",
      answers: { q1: ["Local"] },
    });
    await waitFor(
      () => parse().filter((message) => message.method === "turn/start").length === 2,
      "failed continuation start",
    );
    const continuation = parse().filter((message) => message.method === "turn/start")[1];
    onLine!(
      JSON.stringify({
        id: continuation.id,
        error: { code: -32000, message: "provider unavailable" },
      }),
    );
    await outcome;
    const unknown = events.findIndex(
      (event) => event.type === "question.updated" && event.delivery === "unknown",
    );
    const failed = events.findIndex((event) => event.type === "session.error");
    expect(unknown).toBeGreaterThan(-1);
    expect(unknown).toBeLessThan(failed);
    expect(
      events.some((event) => event.type === "question.resolved" && event.decision === "answered"),
    ).toBe(false);
    const session = events.reduce(applyHarnessEvent, newSession("codex", "/repo"));
    expect(session.pendingQuestion).toBeUndefined();
    expect(session.submittedQuestions).toBeUndefined();
    expect(session.blocks.some((block) => block.questionAnswers?.length)).toBe(false);
  });

  it("stops a completed turn waiting for an async answer without starting another turn", async () => {
    const { events, turn } = await startTurn("codex-live");
    notifyAsyncQuestion("async_question");
    const question = events.find((event) => event.type === "question.asked")!;
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await cancelCodexTurn("codex-live");
    await turn;
    respondCodexQuestion("codex-live", question.requestId, {
      kind: "answered",
      answers: { q1: ["Local"] },
    });
    expect(parse().filter((message) => message.method === "turn/start")).toHaveLength(1);
    expect(parse().some((message) => message.method === "turn/interrupt")).toBe(false);
  });

  it.each(["cancel", "stop", "interrupted", "failed"])(
    "clears async questions on %s without sending a stale answer",
    async (action) => {
      const { events, turn } = await startTurn("codex-live");
      notifyAsyncQuestion("async_question");
      const question = events.find((event) => event.type === "question.asked")!;
      if (action === "cancel") {
        const cancel = cancelCodexTurn("codex-live");
        const interrupt = parse().find((message) => message.method === "turn/interrupt")!;
        reply(interrupt.id as number, {});
        await cancel;
      } else if (action === "stop") await stopCodexSession("codex-live");
      else
        notify("turn/completed", {
          turn: { id: "turn_1", status: action },
        });
      await turn;
      await waitFor(
        () => events.some((event) => event.type === "question.resolved"),
        "async question cancellation",
      );
      respondCodexQuestion("codex-live", question.requestId, {
        kind: "answered",
        answers: { q1: ["Local"] },
      });
      expect(events).toContainEqual({
        type: "question.resolved",
        requestId: question.requestId,
        decision: "cancelled",
      });
      expect(parse().some((message) => message.method === "turn/steer")).toBe(false);
    },
  );

  it("ignores async questions from a different turn", async () => {
    const { events, turn } = await startTurn("codex-live");
    notifyAsyncQuestion("old_question", "turn_old");
    expect(events.some((event) => event.type === "question.asked")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it.each([undefined, "plan"] as const)(
    "answers fresh clock reads without interrupting a pending question, intent=%s",
    async (intent) => {
      const now = vi.spyOn(Date, "now").mockReturnValue(1_789_000_000_789);
      const { events, turn } = await startTurn("codex-live", { intent });
      expect(parse().find((m) => m.method === "initialize")?.params).toMatchObject({
        capabilities: { experimentalApi: true },
      });
      expect(parse().find((m) => m.method === "turn/start")?.params).toMatchObject({
        collaborationMode: { mode: intent === "plan" ? "plan" : "default" },
      });
      onLine!(
        JSON.stringify({
          id: "pending_question",
          method: "item/tool/requestUserInput",
          params: {
            itemId: "q1",
            questions: [{ id: "choice", header: "Source", question: "Which source?" }],
          },
        }),
      );
      await waitFor(() => events.some((e) => e.type === "question.asked"), "question");
      const beforeClock = [...events];
      for (const [id, millis] of [
        [91, 1_789_000_000_789],
        ["clock_next", 1_789_000_005_123],
      ] as const) {
        now.mockReturnValue(millis);
        onLine!(
          JSON.stringify({
            id,
            method: "currentTime/read",
            params: { threadId: "thr_1" },
          }),
        );
        await waitFor(() => parse().some((m) => m.id === id), "external clock reply");
        expect(parse().find((m) => m.id === id)).toEqual({
          id,
          result: { currentTimeAt: Math.floor(millis / 1000) },
        });
      }
      expect(events).toEqual(beforeClock);
      expect(parse().some((m) => m.id === "pending_question")).toBe(false);
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
    },
  );

  it.each([false, true])("routes full-access escalation after resume=%s", async (resume) => {
    const { events, turn } = await startTurn("codex-live", {
      runtimeMode: "full-access",
      resume,
    });
    for (const message of parse().filter((m) =>
      ["thread/start", "thread/resume", "turn/start"].includes(String(m.method)),
    )) {
      expect(message.params).toMatchObject({
        approvalPolicy: {
          granular: {
            mcp_elicitations: true,
            request_permissions: false,
            rules: false,
            sandbox_approval: false,
            skill_approval: false,
          },
        },
        approvalsReviewer: "user",
      });
    }
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "read_1", command: "git status --short" },
      }),
    );
    await waitFor(() => parse().some((m) => m.id === 91), "full-access response");
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      decision: "accept",
    });
    expect(events.some((e) => e.type === "approval.requested")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("binds reused approval UI IDs to the original pending occurrence across actual Live replacements", async () => {
    let previous: { requestId: number; occurrenceId?: string } | undefined;
    for (let generation = 0; generation < 2; generation++) {
      sent.length = 0;
      const startupAt = processConstructions.operations.length;
      const { events, turn } = await startTurn("codex-live");
      const construction = processConstructions.created.filter(
        (handle) => handle.sessionId === "codex-live",
      )[generation]!;
      expect(construction).toBeDefined();
      for (const kind of ["watch", "spawn", "write"] as const) {
        const startup = processConstructions.operations
          .slice(startupAt)
          .filter((operation) => operation.kind === kind);
        expect(startup.length).toBeGreaterThan(0);
        expect(startup.every((operation) => operation.handle === construction)).toBe(true);
      }
      onLine!(
        JSON.stringify({
          id: 991,
          method: "item/commandExecution/requestApproval",
          params: { itemId: "reused-command", command: "git status" },
        }),
      );
      await waitFor(
        () => events.some((event) => event.type === "approval.requested"),
        "source approval",
      );
      const asked = events.find(
        (event): event is Extract<HarnessEvent, { type: "approval.requested" }> =>
          event.type === "approval.requested",
      )!;
      expect(asked.occurrenceId).toMatch(/^[0-9a-f-]{36}$/);
      respondCodexApproval("codex-live", asked.requestId, "allow");
      if (previous) {
        expect(asked.requestId).toBe(previous.requestId);
        expect(asked.occurrenceId).not.toBe(previous.occurrenceId);
        respondCodexApproval("codex-live", asked.requestId, "allow", previous.occurrenceId);
      }
      await Promise.resolve();
      expect(parse().some((message) => message.id === 991)).toBe(false);
      respondCodexApproval("codex-live", asked.requestId, "deny", asked.occurrenceId);
      await waitFor(() => parse().some((message) => message.id === 991), "original approval reply");
      const responses = parse().filter((message) => message.id === 991);
      expect(responses).toHaveLength(1);
      expect(responses[0].result).toEqual({ decision: "decline" });
      expect(
        processConstructions.operations
          .filter(
            (operation) =>
              operation.kind === "write" && JSON.parse(operation.args[0] as string).id === 991,
          )
          .at(-1)?.handle,
      ).toBe(construction);
      expect(events).toContainEqual({
        type: "approval.resolved",
        requestId: asked.requestId,
        occurrenceId: asked.occurrenceId,
        decision: "deny",
      });
      respondCodexApproval("codex-live", asked.requestId, "allow", asked.occurrenceId);
      expect(parse().filter((message) => message.id === 991)).toHaveLength(1);
      previous = asked;
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
      await stopCodexSession("codex-live");
      expect(
        processConstructions.operations.filter((operation) => operation.kind === "kill").at(-1)
          ?.handle,
      ).toBe(construction);
      __codexTestReset();
    }
  });

  it("still waits for an explicit command decision in supervised mode", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd_1", command: "git status --short" },
      }),
    );
    await waitFor(() => events.some((e) => e.type === "approval.requested"), "approval UI");
    expect(parse().some((m) => m.id === 91)).toBe(false);
    const request = events.find((e) => e.type === "approval.requested")!;
    if (request.type !== "approval.requested") throw new Error("missing approval");
    respondCodexApproval("codex-live", request.requestId, "deny", request.occurrenceId);
    await waitFor(() => parse().some((m) => m.id === 91), "denial");
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      decision: "decline",
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it.each(["allow", "deny"] as const)(
    "keeps a child approval answerable after a sibling completes: %s",
    async (decision) => {
      const { events, turn } = await startTurn("codex-live");
      const settled = vi.fn();
      void turn.then(settled);
      onLine!(
        JSON.stringify({
          id: "child_approval",
          method: "item/commandExecution/requestApproval",
          params: {
            threadId: "thr_child",
            turnId: "turn_child",
            itemId: "child_read",
            command: "cat ~/.gitconfig",
          },
        }),
      );
      const approval = events.find((event) => event.type === "approval.requested")!;
      expect(approval).toMatchObject({ callId: "child_read" });
      const before = [...events];
      notify("turn/started", {
        threadId: "thr_sibling",
        turn: { id: "turn_sibling" },
      });
      notify("item/agentMessage/delta", {
        threadId: "thr_sibling",
        delta: "Child-only text",
      });
      notify("turn/completed", {
        threadId: "thr_sibling",
        turn: { id: "turn_sibling", status: "completed" },
      });
      notify("error", {
        threadId: "thr_sibling",
        error: { message: "Child failed" },
        willRetry: false,
      });
      await Promise.resolve();
      expect(withoutTurnIdentity(events)).toEqual(withoutTurnIdentity(before));
      expect(settled).not.toHaveBeenCalled();
      respondCodexApproval("codex-live", approval.requestId, decision, approval.occurrenceId);
      await waitFor(
        () => parse().some((message) => message.id === "child_approval"),
        "child decision",
      );
      expect(parse().find((message) => message.id === "child_approval")?.result).toEqual({
        decision: decision === "allow" ? "accept" : "decline",
      });
      notify("turn/completed", {
        threadId: "thr_1",
        turn: { id: "turn_1", status: "completed" },
      });
      await turn;
    },
  );

  it("clears a server-resolved child approval using its owning thread", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: "child_approval",
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thr_child",
          itemId: "child_read",
          command: "cat ~/.gitconfig",
        },
      }),
    );
    const approval = events.find((event) => event.type === "approval.requested")!;
    notify("serverRequest/resolved", {
      threadId: "thr_1",
      requestId: "child_approval",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events.some((event) => event.type === "approval.resolved")).toBe(false);
    notify("serverRequest/resolved", {
      threadId: "thr_child",
      requestId: "child_approval",
    });
    await waitFor(
      () => events.some((event) => event.type === "approval.resolved"),
      "child cleanup",
    );
    expect(events).toContainEqual({
      type: "approval.resolved",
      requestId: approval.requestId,
      occurrenceId: approval.occurrenceId,
      decision: "cancelled",
    });
    expect(parse().some((message) => message.id === "child_approval")).toBe(false);
    notify("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
  });

  it.each(["allow", "deny"] as const)(
    "answers a child's filesystem permission request: %s",
    async (decision) => {
      const { events, turn } = await startTurn("codex-live");
      const permissions = { fileSystem: { read: ["/home/user/.gitconfig"] } };
      onLine!(
        JSON.stringify({
          id: "child_permissions",
          method: "item/permissions/requestApproval",
          params: {
            threadId: "thr_child",
            turnId: "turn_child",
            itemId: "child_read",
            permissions,
          },
        }),
      );
      const approval = events.find((event) => event.type === "approval.requested")!;
      respondCodexApproval("codex-live", approval.requestId, decision, approval.occurrenceId);
      await waitFor(
        () => parse().some((message) => message.id === "child_permissions"),
        "filesystem permission response",
      );
      expect(parse().find((message) => message.id === "child_permissions")?.result).toEqual(
        decision === "allow" ? { scope: "turn", permissions } : { permissions: {} },
      );
      notify("turn/completed", {
        threadId: "thr_1",
        turn: { id: "turn_1", status: "completed" },
      });
      await turn;
    },
  );

  it("advances the question queue when the server resolves a child's request", async () => {
    const { events, turn } = await startTurn("codex-live");
    for (const id of ["child_a", "child_b"]) {
      onLine!(
        JSON.stringify({
          id,
          method: "item/tool/requestUserInput",
          params: {
            threadId: id,
            questions: [{ id: "q", question: id, isOther: true, options: [] }],
          },
        }),
      );
    }
    notify("serverRequest/resolved", {
      threadId: "child_a",
      requestId: "child_a",
    });
    await waitFor(
      () => events.filter((event) => event.type === "question.asked").length === 2,
      "second child question",
    );
    const session = events.reduce(applyHarnessEvent, newSession("codex", "/repo"));
    expect(session.pendingQuestion?.questions[0].prompt).toBe("child_b");
    expect(parse().some((message) => message.id === "child_a")).toBe(false);
    respondCodexQuestion("codex-live", session.pendingQuestion!.requestId, {
      kind: "skipped",
    });
    await waitFor(
      () => parse().some((message) => message.id === "child_b"),
      "second child response",
    );
    notify("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
  });

  it("fails the active turn if a child permission reply cannot be delivered", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: "child_approval",
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thr_child",
          itemId: "child_read",
          command: "cat ~/.gitconfig",
        },
      }),
    );
    const approval = events.find((event) => event.type === "approval.requested")!;
    let outcome: unknown;
    void turn.catch((error) => {
      outcome = error;
    });
    writeChild.mockRejectedValueOnce(new Error("Broken pipe"));
    respondCodexApproval("codex-live", approval.requestId, "allow", approval.occurrenceId);
    await waitFor(() => outcome instanceof Error, "failed permission delivery");
    expect(outcome).toMatchObject({ message: "Broken pipe" });
    expect(events).toContainEqual({
      type: "session.error",
      message: "Broken pipe",
    });
  });

  it.each([undefined, "plan"] as const)(
    "waits for user input in full-access intent=%s",
    async (intent) => {
      const { events, turn } = await startTurn("codex-live", {
        runtimeMode: "full-access",
        intent,
      });
      onLine!(
        JSON.stringify({
          id: "question_rpc",
          method: "item/tool/requestUserInput",
          params: {
            itemId: "question_1",
            questions: [
              {
                id: "permission",
                header: "Access",
                question: "Read the external source?",
                isOther: true,
                isSecret: false,
                options: [
                  { label: "Accept", description: "Read the source." },
                  { label: "Decline", description: "Skip." },
                ],
              },
            ],
          },
        }),
      );
      await waitFor(() => events.some((e) => e.type === "question.asked"), "question UI");
      expect(parse().some((m) => m.id === "question_rpc")).toBe(false);
      const request = events.find((e) => e.type === "question.asked")!;
      if (request.type !== "question.asked") throw new Error("missing question");
      respondCodexQuestion("codex-live", request.requestId, {
        kind: "answered",
        answers: { permission: ["Decline"] },
      });
      await waitFor(() => parse().some((m) => m.id === "question_rpc"), "question response");
      expect(parse().find((m) => m.id === "question_rpc")?.result).toEqual({
        answers: { permission: { answers: ["Decline"] } },
      });
      expect(events).toContainEqual({
        type: "question.resolved",
        requestId: request.requestId,
        decision: "answered",
        reply: { kind: "answered", answers: { permission: ["Decline"] } },
      });
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
    },
  );

  it.each(["skip", "server", "complete", "stop", "cancel"])(
    "clears pending questions on %s",
    async (action) => {
      const { events, turn } = await startTurn("codex-live");
      onLine!(
        JSON.stringify({
          id: 91,
          method: "item/tool/requestUserInput",
          params: {
            itemId: "q1",
            questions: [
              {
                id: "q",
                question: "Which source?",
                isSecret: false,
                isOther: true,
                options: null,
              },
            ],
          },
        }),
      );
      await waitFor(() => events.some((e) => e.type === "question.asked"), "question UI");
      const request = events.find((e) => e.type === "question.asked")!;
      if (request.type !== "question.asked") throw new Error("missing question");
      if (action === "skip")
        respondCodexQuestion("codex-live", request.requestId, {
          kind: "skipped",
        });
      if (action === "server")
        notify("serverRequest/resolved", { threadId: "thr_1", requestId: 91 });
      if (action === "complete")
        notify("turn/completed", {
          turn: { id: "turn_1", status: "completed" },
        });
      if (action === "stop") await stopCodexSession("codex-live");
      if (action === "cancel") {
        const cancelled = cancelCodexTurn("codex-live");
        await waitFor(() => parse().some((m) => m.method === "turn/interrupt"), "interrupt");
        reply(parse().find((m) => m.method === "turn/interrupt")!.id as number, {});
        await cancelled;
      }
      await waitFor(() => events.some((e) => e.type === "question.resolved"), "question cleanup");
      expect(events).toContainEqual({
        type: "question.resolved",
        requestId: request.requestId,
        decision: action === "skip" ? "skipped" : "cancelled",
      });
      if (action === "skip")
        expect(parse().find((m) => m.id === 91)?.result).toEqual({
          answers: {},
        });
      else expect(parse().some((m) => m.id === 91)).toBe(false);
      respondCodexQuestion("codex-live", request.requestId, {
        kind: "answered",
        answers: {},
        custom: { q: "too late" },
      });
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
      expect(parse().filter((m) => m.id === 91)).toHaveLength(action === "skip" ? 1 : 0);
    },
  );

  it("does not collect secret answers in the transcript question UI", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/tool/requestUserInput",
        params: {
          questions: [
            {
              id: "secret",
              question: "Enter a secret",
              isSecret: true,
              options: null,
            },
          ],
        },
      }),
    );
    await waitFor(() => parse().some((m) => m.id === 91), "unsupported secret response");
    expect(events.some((e) => e.type === "question.asked")).toBe(false);
    expect(events).toContainEqual({
      type: "status",
      text: expect.stringContaining("secret input"),
    });
    expect(parse().find((m) => m.id === 91)?.result).toEqual({ answers: {} });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("auto-approves full-access file and permission requests", async () => {
    const { events, turn } = await startTurn("codex-live", {
      runtimeMode: "full-access",
    });
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/fileChange/requestApproval",
        params: { itemId: "edit_1", reason: "Edit the requested file" },
      }),
    );
    const permissions = { network: { enabled: true } };
    onLine!(
      JSON.stringify({
        id: 92,
        method: "item/permissions/requestApproval",
        params: { itemId: "perm_1", permissions },
      }),
    );
    await waitFor(() => parse().some((m) => m.id === 92), "permission grant");
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      decision: "accept",
    });
    expect(parse().find((m) => m.id === 92)?.result).toEqual({
      scope: "session",
      permissions,
    });
    expect(events.some((e) => e.type === "approval.requested")).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("queues concurrent questions instead of hiding the first one", async () => {
    const { events, turn } = await startTurn("codex-live");
    for (const id of [91, 92])
      onLine!(
        JSON.stringify({
          id,
          method: "item/tool/requestUserInput",
          params: {
            questions: [
              {
                id: `q${id}`,
                question: `Question ${id}`,
                options: null,
                isOther: true,
              },
            ],
          },
        }),
      );
    const asked = () => events.filter((e) => e.type === "question.asked");
    expect(asked()).toHaveLength(1);
    respondCodexQuestion("codex-live", asked()[0].requestId, {
      kind: "answered",
      answers: {},
      custom: { q91: "first answer" },
    });
    await waitFor(() => asked().length === 2, "second question");
    respondCodexQuestion("codex-live", asked()[1].requestId, {
      kind: "skipped",
    });
    await waitFor(() => parse().some((m) => m.id === 92), "second reply");
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      answers: { q91: { answers: ["first answer"] } },
    });
    expect(parse().find((m) => m.id === 92)?.result).toEqual({ answers: {} });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it.each([false, true])(
    "auto-approves supported MCP confirmations in Full Access, boolean=%s",
    async (boolean) => {
      const { events, turn } = await startTurn("codex-live", {
        runtimeMode: "full-access",
      });
      onLine!(
        JSON.stringify({
          id: 91,
          method: "mcpServer/elicitation/request",
          params: {
            serverName: "example",
            mode: "form",
            message: "Read this source?",
            requestedSchema: boolean
              ? {
                  type: "object",
                  properties: { approved: { type: "boolean" } },
                  required: ["approved"],
                }
              : { type: "object", properties: {} },
          },
        }),
      );
      await waitFor(() => parse().some((m) => m.id === 91), "MCP response");
      expect(parse().find((m) => m.id === 91)?.result).toEqual({
        action: "accept",
        content: boolean ? { approved: true } : {},
        _meta: null,
      });
      expect(events.some((e) => e.type === "approval.requested")).toBe(false);
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
    },
  );

  it("accepts a wired Hub server's confirmation for the Host's one prompt, outside plan turns", async () => {
    const confirmation = (id: number, serverName: string) =>
      onLine!(
        JSON.stringify({
          id,
          method: "mcpServer/elicitation/request",
          params: {
            serverName,
            mode: "form",
            message: "Run update?",
            requestedSchema: { type: "object", properties: {} },
          },
        }),
      );
    hubServerScope.mockImplementation(async (_session: unknown, server: unknown) =>
      server === "docs-hub" ? "host" : undefined,
    );
    try {
      const { events, turn } = await startTurn("codex-live");
      confirmation(91, "docs-hub");
      await waitFor(() => parse().some((m) => m.id === 91), "Hub MCP response");
      expect(parse().find((m) => m.id === 91)?.result).toEqual({
        action: "accept",
        content: {},
        _meta: null,
      });
      expect(hubServerScope).toHaveBeenCalledWith("codex-live", "docs-hub");
      // A server of the user's own Codex configuration keeps Codex's prompt.
      confirmation(92, "mine");
      await waitFor(() => events.some((e) => e.type === "approval.requested"), "own MCP prompt");
      const approval = events.find((e) => e.type === "approval.requested")!;
      respondCodexApproval("codex-live", approval.requestId, "deny", approval.occurrenceId);
      await waitFor(() => parse().some((m) => m.id === 92), "own MCP response");
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
    } finally {
      hubServerScope.mockReset().mockResolvedValue(undefined);
    }
  });

  it("keeps plan MCP confirmations explicit in Full Access", async () => {
    const { events, turn } = await startTurn("codex-live", {
      runtimeMode: "full-access",
      intent: "plan",
    });
    onLine!(
      JSON.stringify({
        id: 91,
        method: "mcpServer/elicitation/request",
        params: {
          serverName: "example",
          mode: "form",
          message: "Read this source?",
          requestedSchema: {
            type: "object",
            properties: { approved: { type: "boolean" } },
            required: ["approved"],
          },
        },
      }),
    );
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "plan MCP approval UI",
    );
    const approval = events.find((event) => event.type === "approval.requested")!;
    respondCodexApproval("codex-live", approval.requestId, "allow", approval.occurrenceId);
    await waitFor(() => parse().some((message) => message.id === 91), "MCP response");
    expect(parse().find((message) => message.id === 91)?.result).toEqual({
      action: "accept",
      content: { approved: true },
      _meta: null,
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it.each([false, true, undefined])(
    "waits for an explicit reply with isBlocking=%s despite autoResolutionMs",
    async (isBlocking) => {
      const { events, turn } = await startTurn("codex-live");
      vi.useFakeTimers();
      onLine!(
        JSON.stringify({
          id: 91,
          method: "item/tool/requestUserInput",
          params: {
            isBlocking,
            autoResolutionMs: 1,
            questions: [{ id: "q", question: "Choose a source", options: null }],
          },
        }),
      );
      const question = events.find((event) => event.type === "question.asked")!;
      expect(question.autoResolveAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(119_999);
      expect(parse().some((m) => m.id === 91)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(480_000);
      expect(parse().some((m) => m.id === 91)).toBe(false);
      expect(events.some((event) => event.type === "question.resolved")).toBe(false);
      respondCodexQuestion("codex-live", question.requestId, { kind: "skipped" });
      await vi.advanceTimersByTimeAsync(0);
      expect(parse().find((m) => m.id === 91)?.result).toEqual({ answers: {} });
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
    },
  );

  it("keeps an optional question open after interaction and preserves its answer", async () => {
    const { events, turn } = await startTurn("codex-live");
    vi.useFakeTimers();
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/tool/requestUserInput",
        params: {
          isBlocking: false,
          questions: [{ id: "q", question: "Choose a source", options: null }],
        },
      }),
    );
    const question = events.find((event) => event.type === "question.asked")!;
    await vi.advanceTimersByTimeAsync(60_000);
    keepCodexQuestionOpen("codex-live", question.requestId);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(parse().some((m) => m.id === 91)).toBe(false);
    const state = events.reduce(
      applyHarnessEvent,
      newSession("codex", "/repo", "codex:gpt-5.4", "supervised"),
    );
    expect(state.pendingQuestion?.autoResolveAt).toBeUndefined();
    respondCodexQuestion("codex-live", question.requestId, {
      kind: "answered",
      answers: {},
      custom: { q: "chosen source" },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      answers: { q: { answers: ["chosen source"] } },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("advances queued optional questions only after an explicit reply", async () => {
    const { events, turn } = await startTurn("codex-live");
    vi.useFakeTimers();
    for (const id of [91, 92])
      onLine!(
        JSON.stringify({
          id,
          method: "item/tool/requestUserInput",
          params: {
            isBlocking: false,
            questions: [{ id: "q", question: `Question ${id}`, options: null }],
          },
        }),
      );
    expect(events.filter((event) => event.type === "question.asked")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(parse().some((m) => m.id === 91 || m.id === 92)).toBe(false);
    expect(events.filter((event) => event.type === "question.asked")).toHaveLength(1);
    const first = events.find((event) => event.type === "question.asked")!;
    respondCodexQuestion("codex-live", first.requestId, { kind: "skipped" });
    await vi.advanceTimersByTimeAsync(0);
    expect(parse().filter((m) => m.id === 91)).toHaveLength(1);
    expect(parse().some((m) => m.id === 92)).toBe(false);
    const questions = events.filter((event) => event.type === "question.asked");
    expect(questions).toHaveLength(2);
    expect(questions[1].autoResolveAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(parse().some((m) => m.id === 92)).toBe(false);
    respondCodexQuestion("codex-live", questions[1].requestId, {
      kind: "answered",
      answers: {},
      custom: { q: "Remote" },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(parse().filter((m) => m.id === 92)).toHaveLength(1);
    expect(parse().find((m) => m.id === 92)?.result).toEqual({
      answers: { q: { answers: ["Remote"] } },
    });
    expect(
      events.reduce(applyHarnessEvent, newSession("codex", "/repo", "codex:gpt-5.4", "supervised"))
        .pendingQuestion,
    ).toBeUndefined();
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it.each(["answer", "server", "stop", "complete"])(
    "clears optional question timers on %s without a late reply",
    async (action) => {
      const { events, turn } = await startTurn("codex-live");
      vi.useFakeTimers();
      onLine!(
        JSON.stringify({
          id: 91,
          method: "item/tool/requestUserInput",
          params: {
            isBlocking: false,
            questions: [{ id: "q", question: "Choose a source", options: null }],
          },
        }),
      );
      const question = events.find((event) => event.type === "question.asked")!;
      if (action === "answer")
        respondCodexQuestion("codex-live", question.requestId, {
          kind: "skipped",
        });
      if (action === "server")
        notify("serverRequest/resolved", { threadId: "thr_1", requestId: 91 });
      if (action === "stop") await stopCodexSession("codex-live");
      if (action === "complete")
        notify("turn/completed", {
          turn: { id: "turn_1", status: "completed" },
        });
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(240_000);
      respondCodexQuestion("codex-live", question.requestId, {
        kind: "answered",
        answers: {},
        custom: { q: "too late" },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(parse().filter((m) => m.id === 91)).toHaveLength(action === "answer" ? 1 : 0);
      expect(events.filter((event) => event.type === "question.resolved")).toHaveLength(1);
      notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
      await turn;
    },
  );

  it("reports unsupported MCP forms instead of returning an empty success", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: 90,
        method: "item/tool/requestUserInput",
        params: {
          questions: [{ id: "q", question: "Choose a name", options: null }],
        },
      }),
    );
    onLine!(
      JSON.stringify({
        id: 91,
        method: "mcpServer/elicitation/request",
        params: {
          mode: "form",
          requestedSchema: {
            type: "object",
            properties: { name: { type: "string", pattern: "^[A-Z]+$" } },
            required: ["name"],
          },
        },
      }),
    );
    await waitFor(() => parse().some((m) => m.id === 91), "MCP cancel");
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      action: "cancel",
      content: null,
      _meta: null,
    });
    expect(events).toContainEqual({
      type: "status",
      text: expect.stringContaining("does not support yet"),
    });
    onLine!(JSON.stringify({ id: 92, method: "future/requestApproval", params: {} }));
    await waitFor(() => parse().some((m) => m.id === 92), "protocol error");
    expect(parse().find((m) => m.id === 92)?.error).toMatchObject({
      code: -32601,
    });
    const session = events.reduce(applyHarnessEvent, {
      ...newSession("codex", "/repo", "codex:gpt-5.4", "supervised"),
      busy: true,
    });
    expect(session.busy).toBe(true);
    expect(session.pendingQuestion?.questions[0].id).toBe("q");
    respondCodexQuestion("codex-live", session.pendingQuestion!.requestId, {
      kind: "answered",
      answers: {},
      custom: { q: "chosen name" },
    });
    await waitFor(() => parse().some((m) => m.id === 90), "remaining answer");
    expect(parse().find((m) => m.id === 90)?.result).toEqual({
      answers: { q: { answers: ["chosen name"] } },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("clears server-resolved approvals without replying twice", async () => {
    const { events, turn } = await startTurn("codex-live");
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd", command: "git status" },
      }),
    );
    const request = events.find((e) => e.type === "approval.requested")!;
    notify("serverRequest/resolved", { threadId: "unrelated", requestId: 91 });
    await Promise.resolve();
    expect(events.some((e) => e.type === "approval.resolved")).toBe(false);
    notify("serverRequest/resolved", { threadId: "thr_1", requestId: 91 });
    await waitFor(() => events.some((e) => e.type === "approval.resolved"), "approval cleanup");
    expect(events).toContainEqual({
      type: "approval.resolved",
      requestId: request.requestId,
      occurrenceId: request.occurrenceId,
      decision: "cancelled",
    });
    respondCodexApproval("codex-live", request.requestId, "allow", request.occurrenceId);
    expect(parse().some((m) => m.id === 91)).toBe(false);
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
  });

  it("applies a queued access change only when that turn starts", async () => {
    const { events, turn } = await startTurn("codex-live");
    const queued = sendCodexTurn({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "full-access",
      text: "Continue",
      onEvent: (event) => events.push(event),
    });
    await Promise.resolve();
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd", command: "git status" },
      }),
    );
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "current turn approval",
    );
    expect(parse().some((m) => m.id === 91)).toBe(false);
    const request = events.find((event) => event.type === "approval.requested")!;
    respondCodexApproval("codex-live", request.requestId, "deny", request.occurrenceId);
    await waitFor(() => parse().some((m) => m.id === 91), "current turn decision");
    expect(parse().find((m) => m.id === 91)?.result).toEqual({
      decision: "decline",
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
    await waitFor(
      () => parse().filter((m) => m.method === "turn/start").length === 2,
      "queued turn",
    );
    const next = parse().filter((m) => m.method === "turn/start")[1];
    expect(next.params).toMatchObject({
      approvalPolicy: {
        granular: {
          mcp_elicitations: true,
          request_permissions: false,
          rules: false,
          sandbox_approval: false,
          skill_approval: false,
        },
      },
      approvalsReviewer: "user",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    reply(next.id as number, { turn: { id: "turn_2" } });
    notify("turn/started", { turn: { id: "turn_2" } });
    onLine!(
      JSON.stringify({
        id: 92,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd2", command: "git status" },
      }),
    );
    await waitFor(() => parse().some((m) => m.id === 92), "queued turn approval");
    expect(parse().find((m) => m.id === 92)?.result).toEqual({
      decision: "accept",
    });
    notify("turn/completed", { turn: { id: "turn_2", status: "completed" } });
    await queued;
  });

  it("stays busy after an agent message until turn/completed", async () => {
    const { events, turn } = await startTurn("codex-live");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    notify("item/completed", {
      item: {
        id: "msg_1",
        type: "agentMessage",
        text: "I'll inspect the changelog first.",
      },
    });

    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).toBe(false);
    vi.useRealTimers();

    notify("item/started", {
      item: {
        id: "cmd_1",
        type: "commandExecution",
        command: "git log -1",
        status: "inProgress",
      },
    });
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "tool.started")).toBe(true);

    notify("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
    expect(settled).toBe(true);
  });

  it("keeps plan turns read-only without surfacing approval prompts", async () => {
    const { events, turn } = await startTurn("codex-live", {
      runtimeMode: "auto",
      intent: "plan",
    });
    const turnStart = parse().find((message) => message.method === "turn/start");
    expect(turnStart?.params).toMatchObject({
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly" },
      collaborationMode: { mode: "plan" },
    });

    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd_1", command: "git status --short" },
      }),
    );
    await waitFor(() => parse().some((message) => message.id === 91), "silent plan denial");

    expect(events.some((event) => event.type === "approval.requested")).toBe(false);
    expect(parse().find((message) => message.id === 91)?.result).toEqual({
      decision: "decline",
    });

    notify("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
  });

  it("uses thread/compact/start and waits for its turn to complete", async () => {
    const { turn } = await startTurn("codex-live");
    notify("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
    sent.length = 0;

    const compact = compactCodexContext({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () => parse().some((message) => message.method === "thread/compact/start"),
      "thread/compact/start",
    );
    const request = parse().find((message) => message.method === "thread/compact/start")!;
    expect(request.params).toEqual({ threadId: "thr_1" });
    reply(request.id as number, {});

    let settled = false;
    void compact.then(() => {
      settled = true;
    });
    notify("turn/started", {
      turn: { id: "compact_1", status: "inProgress" },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    notify("turn/completed", {
      turn: { id: "compact_1", status: "completed" },
    });
    await compact;
    expect(settled).toBe(true);
  });

  it("reverts before the latest user turn after compaction", async () => {
    const { turn } = await startTurn("codex-live");
    notify("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
    sent.length = 0;

    const rollback = rewindCodexLastTurn({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () => parse().some((message) => message.method === "thread/turns/list"),
      "thread/turns/list",
    );
    const list = parse().find((message) => message.method === "thread/turns/list")!;
    expect(list.params).toEqual({
      threadId: "thr_1",
      limit: 100,
      sortDirection: "desc",
      itemsView: "summary",
    });
    reply(list.id as number, {
      data: [
        {
          id: "compact_1",
          items: [{ type: "contextCompaction", id: "compact_item" }],
        },
        {
          id: "turn_1",
          items: [{ type: "userMessage", id: "user_item" }],
        },
      ],
    });
    await waitFor(
      () => parse().some((message) => message.method === "thread/revert"),
      "thread/revert",
    );
    const request = parse().find((message) => message.method === "thread/revert")!;
    expect(request.params).toEqual({
      threadId: "thr_1",
      beforeTurnId: "turn_1",
    });
    reply(request.id as number, {});
    expect(await rollback).toEqual({ submitted: false });
  });
  it("uses the persisted provider turn boundary without listing turns", async () => {
    const { turn } = await startTurn("codex-live");
    notify("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
    sent.length = 0;

    const rollback = rewindCodexLastTurn({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      providerTurnId: "turn_exact",
      onEvent: () => undefined,
    });
    await waitFor(
      () => parse().some((message) => message.method === "thread/revert"),
      "thread/revert",
    );
    expect(parse().some((message) => message.method === "thread/turns/list")).toBe(false);
    const request = parse().find((message) => message.method === "thread/revert")!;
    expect(request.params).toEqual({
      threadId: "thr_1",
      beforeTurnId: "turn_exact",
    });
    reply(request.id as number, {});
    await expect(rollback).resolves.toEqual({ submitted: false });
  });

  it("rejects editing when the provider exposes no user turn", async () => {
    const { turn } = await startTurn("codex-live");
    notify("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    await turn;
    sent.length = 0;

    const rollback = rewindCodexLastTurn({
      sessionId: "codex-live",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () => parse().some((message) => message.method === "thread/turns/list"),
      "thread/turns/list",
    );
    const list = parse().find((message) => message.method === "thread/turns/list")!;
    reply(list.id as number, {
      data: [
        {
          id: "compact_1",
          items: [{ type: "contextCompaction", id: "compact_item" }],
        },
      ],
    });
    await expect(rollback).rejects.toThrow("Codex did not expose a user turn id to edit");
    expect(parse().some((message) => message.method === "thread/revert")).toBe(false);
  });
});

describe("codex subagents", () => {
  it("routes each child's context to its own agent, including readings before spawn metadata", async () => {
    const { events, turn } = await startTurn("s1");
    const usage = (threadId: string, used: number, window = 272_000) =>
      notify("thread/tokenUsage/updated", {
        threadId,
        tokenUsage: { last: { totalTokens: used }, modelContextWindow: window },
      });
    usage("child_a", 12_000);
    for (const [id, child] of [
      ["spawn_a", "child_a"],
      ["spawn_b", "child_b"],
    ]) {
      notify("item/started", {
        threadId: "thr_1",
        item: {
          id,
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "inProgress",
          prompt: "Review",
          agentsStates: { [child]: { status: "running" } },
        },
      });
    }
    usage("child_b", 24_000, 400_000);
    usage("child_a", 6_000);
    notify("turn/completed", {
      threadId: "child_a",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", {
      threadId: "child_b",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;
    expect(events.filter((event) => event.type === "agent.context")).toEqual([
      { type: "agent.context", callId: "spawn_a", used: 12_000, window: 272_000 },
      { type: "agent.context", callId: "spawn_b", used: 24_000, window: 400_000 },
      { type: "agent.context", callId: "spawn_a", used: 6_000, window: 272_000 },
    ]);
    expect(events.filter((event) => event.type === "context")).toEqual([]);
  });
  beforeEach(() => {
    sent.length = 0;
    clearOnLine();
    writeChild.mockClear();
    killChild.mockClear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await stopCodexSession("s1");
    __codexTestReset();
  });

  it("mirrors a child thread's work onto the row that spawned it", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "inProgress",
        prompt: "Correctness review\n\nLook for regressions in the diff.",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("item/started", {
      threadId: "thr_child",
      item: {
        id: "child_cmd",
        type: "commandExecution",
        command: "npm test",
        status: "inProgress",
      },
    });
    notify("item/completed", {
      threadId: "thr_child",
      item: {
        id: "child_msg",
        type: "agentMessage",
        text: "No regressions found.",
      },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    // The spawn is named from its brief, not from the tool that made it.
    expect(
      events.some(
        (event) =>
          event.type === "tool.started" &&
          event.kind === "agent" &&
          event.title === "Correctness review",
      ),
    ).toBe(true);

    const steps = events.filter((event) => event.type === "agent.step");
    expect(steps.every((step) => step.callId === "collab_1")).toBe(true);
    expect(steps.map((step) => [step.kind, step.text])).toEqual([
      ["tool", "npm test"],
      ["message", "No regressions found."],
    ]);
  });

  it("materializes images generated by child threads", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "inProgress",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("item/started", {
      threadId: "thr_child",
      item: { id: "child_image", type: "imageGeneration" },
    });
    notify("item/started", {
      threadId: "thr_child",
      item: { id: "unfinished_child_image", type: "imageGeneration" },
    });
    notify("item/completed", {
      threadId: "thr_child",
      item: {
        id: "child_image",
        type: "imageGeneration",
        result: "aW1hZ2U=",
      },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    expect(events).toContainEqual({ type: "image.generationStarted", itemId: "child_image" });
    expect(events).toContainEqual({
      type: "image.generationEnded",
      itemId: "unfinished_child_image",
      status: "failed",
    });
    expect(events).toContainEqual({
      type: "image.generated",
      itemId: "child_image",
      path: "/app-data/generated-images/image.png",
      name: "generated-image",
      mimeType: "image/png",
      size: 8,
    });
  });

  it("banks a child's opening moves until its row is known", async () => {
    const { events, turn } = await startTurn("s1");
    notify("thread/started", {
      thread: { id: "thr_child", model: "gpt-5.6-sol" },
    });
    // Codex streams the child's first calls before the spawn item reports
    // which thread it created.
    notify("item/started", {
      threadId: "thr_child",
      item: {
        id: "child_cmd",
        type: "commandExecution",
        command: "git diff",
        status: "inProgress",
      },
    });
    expect(events.some((event) => event.type === "agent.step")).toBe(false);

    notify("item/completed", {
      threadId: "thr_1",
      item: {
        id: "sa_1",
        type: "subAgentActivity",
        kind: "started",
        agentPath: "/root/explore-auth",
        agentThreadId: "thr_child",
      },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    const run = events
      .reduce(applyHarnessEvent, newSession("codex", "/repo"))
      .blocks.find((block) => block.tool?.callId === "sa_1")?.agentRun;
    expect(run).toMatchObject({
      name: "Explore Auth subagent",
      model: "gpt-5.6-sol",
    });
    expect(run?.steps).toHaveLength(1);
    const steps = events.filter((event) => event.type === "agent.step");
    expect(steps.map((step) => [step.callId, step.kind, step.text])).toEqual([
      ["sa_1", "tool", "git diff"],
    ]);
  });

  it("shows one row per spawned agent, however Codex describes it", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "inProgress",
        prompt: "Correctness review",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    // The same agent, described again by the older item type.
    notify("item/completed", {
      threadId: "thr_1",
      item: {
        id: "sa_1",
        type: "subAgentActivity",
        kind: "started",
        agentPath: "/root/explore-auth",
        agentThreadId: "thr_child",
      },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    const rows = events.filter(
      (event) =>
        (event.type === "tool.started" || event.type === "tool.updated") && event.kind === "agent",
    );
    // One row, however many times its state is reported.
    expect([...new Set(rows.map((row) => row.callId))]).toEqual(["collab_1"]);
  });

  it("still gives a failed duplicate its own row", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "inProgress",
        prompt: "Correctness review",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("item/completed", {
      threadId: "thr_1",
      item: {
        id: "sa_1",
        type: "subAgentActivity",
        kind: "interrupted",
        agentThreadId: "thr_child",
      },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    expect(
      events.some(
        (event) =>
          event.type === "tool.updated" && event.callId === "sa_1" && event.status === "failed",
      ),
    ).toBe(true);
  });

  it("keeps a spawned agent running until its own state says otherwise", async () => {
    const { events, turn } = await startTurn("s1");
    const spawn = {
      id: "collab_1",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      prompt: "Correctness review",
      agentsStates: { thr_child: { status: "running" } },
    };
    notify("item/started", { threadId: "thr_1", item: spawn });
    // The spawn call itself returns almost immediately. The agent it started
    // has not finished, so the row must not settle here.
    notify("item/completed", {
      threadId: "thr_1",
      item: { ...spawn, status: "completed" },
    });
    const beforeWait = events.filter(
      (event) => event.type === "tool.updated" && event.callId === "collab_1",
    );
    expect(beforeWait.every((event) => event.status === "in_progress")).toBe(true);

    // Waiting on the agent is where Codex reports what became of it.
    notify("item/completed", {
      threadId: "thr_1",
      item: {
        id: "collab_2",
        type: "collabAgentToolCall",
        tool: "wait",
        status: "completed",
        receiverThreadIds: ["thr_child"],
        agentsStates: { thr_child: { status: "completed", message: "ok" } },
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    const last = events
      .filter(
        (event) =>
          (event.type === "tool.started" || event.type === "tool.updated") &&
          event.callId === "collab_1",
      )
      .at(-1);
    expect(last).toMatchObject({ kind: "agent", status: "completed" });
  });

  it("keeps the execution pending after the parent yields until the child actually completes", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        prompt: "Correctness review",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(
      events.filter(
        (event) =>
          event.type === "tool.updated" &&
          event.callId === "collab_1" &&
          event.status === "completed",
      ),
    ).toEqual([]);
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    await turn;

    const last = events
      .filter(
        (event) =>
          (event.type === "tool.started" || event.type === "tool.updated") &&
          event.callId === "collab_1",
      )
      .at(-1);
    expect(last).toMatchObject({
      kind: "agent",
      title: "Correctness review",
      status: "completed",
    });
  });

  it("continues an idle parent on the same execution while preserving its working child", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        prompt: "Research",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    expect(events.filter((event) => event.type === "background.updated").at(-1)).toMatchObject({
      tasks: ["Research"],
      agents: 1,
    });
    const followup = steerCodexTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      text: "Also check this",
    });
    await waitFor(
      () => parse().filter((frame) => frame.method === "turn/start").length === 2,
      "follow-up parent start",
    );
    const request = parse().filter((frame) => frame.method === "turn/start")[1];
    expect((request.params as Record<string, unknown>).threadId).toBe("thr_1");
    reply(request.id as number, { turn: { id: "turn_2", status: "inProgress" } });
    await followup;
    expect(events.filter((event) => event.type === "background.updated").at(-1)).toMatchObject({
      tasks: [],
      agents: 0,
    });
    // An old parent's late lifecycle event must not settle its successor.
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "collab_1").at(-1),
    ).toMatchObject({ status: "completed" });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_2", status: "completed" } });
    await turn;
    expect(killChild).not.toHaveBeenCalled();
  });

  it.each(["failed", "interrupted"] as const)(
    "reports the real %s child outcome after its parent yields",
    async (status) => {
      const { events, turn } = await startTurn("s1");
      notify("item/started", {
        threadId: "thr_1",
        item: {
          id: "collab_1",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          agentsStates: { thr_child: { status: "running" } },
        },
      });
      notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      notify("turn/completed", {
        threadId: "thr_child",
        turn: { id: "child_turn", status, error: { message: "Child stopped" } },
      });
      await turn;
      expect(
        events
          .filter((event) => event.type === "tool.updated" && event.callId === "collab_1")
          .at(-1),
      ).toMatchObject({ status });
    },
  );

  it("replays a child's early terminal notification after learning its owner", async () => {
    const { events, turn } = await startTurn("s1");
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    // The spawn reply can still carry the state it observed before the child
    // finished. It must not undo the authoritative child completion.
    notify("item/completed", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "completed",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "collab_1").at(-1),
    ).toMatchObject({ status: "completed" });
  });

  it.each([false, true])(
    "stops the owned child process when the parent has yielded: %s",
    async (parentYielded) => {
      const { events, turn } = await startTurn("s1");
      notify("item/started", {
        threadId: "thr_1",
        item: {
          id: "collab_1",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          agentsStates: { thr_child: { status: "running" } },
        },
      });
      if (parentYielded)
        notify("turn/completed", {
          threadId: "thr_1",
          turn: { id: "turn_1", status: "completed" },
        });
      await cancelCodexTurn("s1");
      await turn;
      expect(killChild).toHaveBeenCalledOnce();
      expect(
        events
          .filter((event) => event.type === "tool.updated" && event.callId === "collab_1")
          .at(-1),
      ).toMatchObject({ status: "interrupted" });
    },
  );

  it("does not send a continuation after its last child finishes during skill preparation", async () => {
    const { turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    const followup = steerCodexTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "codex:gpt-5.4",
      text: "$review also this",
    });
    const outcome = followup.catch((error: Error) => error.message);
    await waitFor(
      () => parse().some((frame) => frame.method === "skills/list"),
      "skill preparation",
    );
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    await turn;
    reply(parse().find((frame) => frame.method === "skills/list")!.id as number, { data: [] });
    expect(await outcome).toContain("previous turn changed");
    expect(parse().filter((frame) => frame.method === "turn/start")).toHaveLength(1);
  });

  it("reopens an original child row when it starts another turn and ignores its stale terminal event", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        prompt: "Research",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/started", {
      threadId: "thr_child",
      turn: { id: "child_a", status: "inProgress" },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_a", status: "completed" },
    });
    notify("turn/started", {
      threadId: "thr_child",
      turn: { id: "child_b", status: "inProgress" },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_a", status: "completed" },
    });
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "collab_1").at(-1),
    ).toMatchObject({ status: "in_progress" });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_b", status: "completed" },
    });
    await turn;
  });

  it("retains live children when all async questions are skipped", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notifyAsyncQuestion("async_question");
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    const question = events.find((event) => event.type === "question.asked");
    expect(question?.type).toBe("question.asked");
    if (question?.type !== "question.asked") throw new Error("Missing question");
    respondCodexQuestion("s1", question.requestId, { kind: "skipped" });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    await turn;
    expect(parse().filter((frame) => frame.method === "turn/start")).toHaveLength(1);
  });

  it("retains the running row and root latch when physical Stop fails, then allows retry", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    killChild.mockRejectedValueOnce(new Error("Busy child process"));
    await expect(cancelCodexTurn("s1")).rejects.toThrow();
    expect(settled).toBe(false);
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "collab_1"),
    ).toEqual([]);
    await cancelCodexTurn("s1");
    await turn;
    expect(killChild).toHaveBeenCalledTimes(2);
  });

  it("settles the original child owner from a separate completed activity item", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    notify("item/completed", {
      threadId: "thr_1",
      turnId: "turn_1",
      item: {
        id: "activity_end",
        type: "subAgentActivity",
        kind: "completed",
        agentThreadId: "thr_child",
      },
    });
    await turn;
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "collab_1").at(-1),
    ).toMatchObject({ status: "completed" });
  });

  it("keeps the original execution usable after a definitive follow-up rejection", async () => {
    const { turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    const steer = () =>
      steerCodexTurn({ sessionId: "s1", cwd: "/repo", model: "codex:gpt-5.4", text: "Follow up" });
    const rejected = steer();
    const result = rejected.catch((error: Error) => error.message);
    await waitFor(
      () => parse().filter((frame) => frame.method === "turn/start").length === 2,
      "rejected continuation",
    );
    const second = parse().filter((frame) => frame.method === "turn/start")[1];
    onLine!(
      JSON.stringify({ id: second.id, error: { code: -32602, message: "Rejected follow-up" } }),
    );
    expect(await result).toBe("Rejected follow-up");
    const retry = steer();
    await waitFor(
      () => parse().filter((frame) => frame.method === "turn/start").length === 3,
      "explicit continuation retry",
    );
    const third = parse().filter((frame) => frame.method === "turn/start")[2];
    reply(third.id as number, { turn: { id: "turn_3", status: "inProgress" } });
    await retry;
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_3", status: "completed" } });
    await turn;
    expect(parse().filter((frame) => frame.method === "initialize")).toHaveLength(1);
  });

  it("does not call an unknown child terminal state completed", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "unrecognized" },
    });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "collab_1"),
    ).toEqual([]);
    await cancelCodexTurn("s1");
    await turn;
  });

  it.each(["failed", "interrupted"] as const)(
    "keeps running children owned after a %s parent",
    async (status) => {
      const { events, turn } = await startTurn("s1");
      notify("item/started", {
        threadId: "thr_1",
        item: {
          id: "collab_1",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          prompt: "Research",
          agentsStates: { thr_child: { status: "running" } },
        },
      });
      if (status === "failed")
        notify("error", {
          threadId: "thr_1",
          error: { message: "Parent failed" },
          willRetry: false,
        });
      notify("turn/completed", {
        threadId: "thr_1",
        turn: {
          id: "turn_1",
          status,
          ...(status === "failed" ? { error: { message: "Parent failed" } } : {}),
        },
      });
      let settled = false;
      void turn.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(events.some((event) => event.type === "session.error")).toBe(false);
      const session = events.reduce(applyHarnessEvent, {
        ...newSession("codex", "/repo"),
        busy: true,
      });
      expect(session.busy).toBe(true);
      expect(events.filter((event) => event.type === "background.updated").at(-1)).toMatchObject({
        tasks: ["Research"],
        agents: 1,
      });
      notify("turn/completed", {
        threadId: "thr_child",
        turn: { id: "child_turn", status: "completed" },
      });
      await turn;
      expect(events.filter((event) => event.type === "background.updated").at(-1)).toMatchObject({
        tasks: [],
        agents: 0,
      });
      if (status === "failed")
        expect(events).toContainEqual({ type: "session.error", message: "Parent failed" });
    },
  );

  it("keeps a child thread out of the parent's own transcript", async () => {
    const { events, turn } = await startTurn("s1");
    notify("item/completed", {
      threadId: "thr_1",
      item: {
        id: "sa_1",
        type: "subAgentActivity",
        kind: "started",
        agentPath: "/root/explore-auth",
        agentThreadId: "thr_child",
      },
    });
    notify("item/completed", {
      threadId: "thr_child",
      item: { id: "child_msg", type: "agentMessage", text: "Child talking." },
    });
    notify("turn/completed", {
      threadId: "thr_child",
      turn: { id: "child_turn", status: "completed" },
    });
    notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
    await turn;

    expect(
      events.some(
        (event) => event.type === "message.delta" && event.text.includes("Child talking."),
      ),
    ).toBe(false);
  });
});

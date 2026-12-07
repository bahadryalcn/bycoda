import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostChildBackend } from "../child-backend";
import { HostStore } from "../store";
import { HostEngine } from "../engine";
import { HostRunWriters } from "../execution/run-writers";
import { hostProviders } from "./providers";
import { readAttachmentChunk } from "../attachments/attachments";
import { discoverCodexModels } from "../../src/integrations/harness/providers/codex/codexCatalog";
import {
  runCodexTextPrompt,
  stopCodexTextPrompt,
} from "../../src/integrations/harness/providers/codex/codexText";
import { discoverClaudeModels } from "../../src/integrations/harness/providers/claude/claudeCatalog";
import {
  discoverPiModels,
  discoverOmpModels,
  piCatalogTiming,
} from "../../src/integrations/harness/providers/pi/piCatalog";
import {
  acquireHarnessBridge,
  configureChildBackend,
} from "../../src/integrations/harness/core/child";

// Real subprocesses exercise framing, startup, stdout delivery and teardown
// through the existing production adapters without contacting a paid model.
// Windows taskkill cleanup has a 10s deadline; settlement includes teardown.
const SETTLE_TIMEOUT_MS = process.platform === "win32" ? 12_000 : 4_000;
const fixture = `#!/usr/bin/env node
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
// Records what each turn actually received, so tests can prove that settings
// applied between turns reach the provider.
const record = value => require('node:fs').appendFileSync(require('node:path').join(__dirname, 'calls.log'), JSON.stringify(value) + '\\n');
// Echo effective per-process -c overrides; an absent isolation flag stays absent.
const overrides = {};
for (let index = 2; index < process.argv.length; index++) {
  if (process.argv[index] !== '-c') continue;
  const value = process.argv[++index], equal = value.indexOf('=');
  overrides[value.slice(0, equal)] = JSON.parse(value.slice(equal + 1));
}
if (!process.argv.includes('app-server')) record({claudeArgs: process.argv.slice(2)});
// A version probe gets no version, as before, but at once instead of at its 10 s deadline.
if (process.argv.includes('--version')) process.exit(1);
let turnCounter = 0;
readline.createInterface({input: process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  if (request.type) record({piType: request.type});
  if (request.method) record({rpcMethod: request.method, pid: process.pid});
  if (request.jsonrpc === '2.0') {
    if (request.id == null) return;
    if (request.method === 'session/prompt') {
      send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 'fixture_acp', update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: 'Headless ACP completed'}}}});
      setTimeout(() => send({jsonrpc: '2.0', id: request.id, result: {stopReason: 'end_turn'}}), 30);
    } else {
      send({jsonrpc: '2.0', id: request.id, result: request.method === 'session/new' || request.method === 'session/load' || request.method === 'session/resume' ? {sessionId: 'fixture_acp', configOptions: []} : {}});
    }
    return;
  }
  if (request.method === 'initialize') send({id: request.id, result: {}});
  if (request.method === 'config/read') send({id: request.id, result: {config: {
    skills: {config: []},
    web_search: overrides.web_search,
    features: Object.fromEntries(Object.entries(overrides).filter(([key]) => key.startsWith('features.')).map(([key, value]) => [key.slice(9), value])),
  }}});
  if (request.method === 'mcpServerStatus/list') send({id: request.id, result: {data: [], nextCursor: null}});
  if (request.method === 'skills/list') send({id: request.id, result: {data: []}});
  if (request.method === 'account/read') send({id: request.id, result: {account: {type: 'fixture'}, requiresOpenaiAuth: false}});
  if (request.method === 'model/list') send({id: request.id, result: {data: [{model: 'fixture-model', displayName: 'Fixture model', supportedReasoningEfforts: ['low', 'high']}], nextCursor: null}});
  if (request.method === 'thread/start' || request.method === 'thread/resume') {
    // Model a stored image-heavy transcript larger than the unchanged 64 MiB
    // transport limit. A metadata-only resume never serializes this payload.
    const turns = request.method === 'thread/resume' && request.params.excludeTurns !== true
      ? [{items: [{type: 'imageGeneration', result: 'a'.repeat(65 * 1024 * 1024)}]}]
      : [];
    if (request.method === 'thread/resume') record({resumeThreadId: request.params.threadId, excludeTurns: request.params.excludeTurns});
    send({id: request.id, result: {thread: {id: 'fixture-thread', turns}}});
  }
  if (request.method === 'turn/start') {
    // Real Codex issues a distinct id for every turn; the provider ignores late events of completed ones.
    const turnId = 'fixture-turn-' + (++turnCounter);
    record({codexEffort: request.params.effort ?? null, fixtureTurn: request.params.input?.some(item => typeof item.text === 'string' && item.text.trimEnd().endsWith('hello'))});
    send({id: request.id, result: {turn: {id: turnId}}});
    const finish = () => {
      send({method: 'item/agentMessage/delta', params: {threadId: 'fixture-thread', turnId: turnId, itemId: 'message', delta: 'Headless Codex completed'}});
      send({method: 'turn/completed', params: {threadId: 'fixture-thread', turn: {id: turnId, status: 'completed'}}});
    };
    if (JSON.stringify(request.params.input).includes('generate-fixture-image')) {
      const item = {id: 'generated-image', type: 'imageGeneration', aspectRatio: '4:5'};
      send({method: 'item/started', params: {threadId: 'fixture-thread', turnId, item}});
      const release = require('node:path').join(__dirname, 'release-image');
      const wait = setInterval(() => {
        if (!require('node:fs').existsSync(release)) return;
        clearInterval(wait);
        send({method: 'item/completed', params: {threadId: 'fixture-thread', turnId, item: {...item, result: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lX8AAAAASUVORK5CYII='}}});
        finish();
      }, 20);
    } else {
      setTimeout(finish, 30);
    }
  }
  if (request.type === 'control_request' && request.request.subtype === 'initialize') {
    send({type: 'system', subtype: 'init', session_id: 'fixture-claude'});
    send({type: 'control_response', response: {subtype: 'success', request_id: request.request_id}});
  }
  if (request.type === 'control_request' && request.request.subtype === 'list_models') send({type: 'control_response', response: {subtype: 'success', request_id: request.request_id, response: {models: [{value: 'claude-fixture-model', resolvedModel: 'claude-fixture-model', displayName: 'Fixture Claude'}]}}});
  if (request.type === 'user') setTimeout(() => {
    send({type: 'assistant', session_id: 'fixture-claude', message: {content: [{type: 'text', text: 'Headless Claude completed'}]}});
    send({type: 'result', subtype: 'success', session_id: 'fixture-claude'});
  }, 30);
  if (request.type === 'get_state') send({type: 'response', id: request.id, command: 'get_state', success: true, data: {sessionId: 'fixture_pi', model: {provider: 'openai', id: 'fixture-model', contextWindow: 100000}}});
  if (request.type === 'new_session') send({type: 'response', id: request.id, command: 'new_session', success: true, data: {sessionId: 'fixture_pi'}});
  if (request.type === 'get_commands') send({type: 'response', id: request.id, command: 'get_commands', success: true, data: {commands: []}});
  if (request.type === 'get_available_commands') send({type: 'response', id: request.id, command: 'get_available_commands', success: true, data: {commands: []}});
  if (request.type === 'get_session_stats') send({type: 'response', id: request.id, command: 'get_session_stats', success: true, data: {contextWindow: 100000}});
  if (request.type === 'get_available_models') send({type: 'response', id: request.id, command: 'get_available_models', success: true, data: {models: [{provider: 'openai', id: 'fixture-model', name: 'Fixture model'}]}});
  if (request.type === 'prompt') {
    send({type: 'response', id: request.id, command: 'prompt', success: true, data: {}});
    setTimeout(() => {
      send({type: 'message_update', assistantMessageEvent: {type: 'text_delta', delta: 'Headless Pi completed'}});
      send({type: 'agent_settled'});
    }, 30);
  }
});
`;

describe("existing providers over headless process I/O", () => {
  let directory: string;
  let backend: HostChildBackend;
  let release: () => void;
  let store: HostStore;
  let engine: HostEngine;
  beforeAll(async () => {
    directory = realpathSync(mkdtempSync(join(tmpdir(), "bycoda-provider-test-")));
    const binary = join(directory, "provider.cjs");
    writeFileSync(binary, fixture, { mode: 0o700 });
    const runWriters = new HostRunWriters();
    backend = new HostChildBackend(
      {
        codex: binary,
        claude: binary,
        pi: binary,
        omp: binary,
        cursor: binary,
        grok: binary,
        fx: binary,
        hermes: binary,
        antigravity: binary,
      },
      join(directory, "attachments"),
      undefined,
      runWriters,
    );
    configureChildBackend(backend);
    release = await acquireHarnessBridge();
    store = new HostStore(join(directory, "host.db"));
    engine = new HostEngine(store, hostProviders, undefined, undefined, runWriters);
    await engine.ready;
  });
  afterAll(async () => {
    await stopCodexTextPrompt();
    await engine?.close();
    await backend?.close();
    release?.();
    await store?.close();
    // Windows may briefly retain file handles after the child processes exit.
    if (directory)
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  });

  it("resumes the text helper without transferring a transcript above 64 MiB", async () => {
    try {
      const output = await runCodexTextPrompt({
        cwd: directory,
        threadId: "fixture-thread",
        ephemeral: false,
        prompt: "hello",
      });
      expect(output).toBe("Headless Codex completed");
      const calls = readFileSync(join(directory, "calls.log"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls).toContainEqual({
        resumeThreadId: "fixture-thread",
        excludeTurns: true,
      });
      const methods = calls.filter((call) => call.rpcMethod).map((call) => call.rpcMethod);
      expect(methods.indexOf("config/read")).toBeGreaterThan(-1);
      expect(methods.indexOf("mcpServerStatus/list")).toBeGreaterThan(
        methods.indexOf("thread/resume"),
      );
      expect(methods.indexOf("turn/start")).toBeGreaterThan(
        methods.indexOf("mcpServerStatus/list"),
      );
    } finally {
      await stopCodexTextPrompt();
    }
  });

  it("discovers host models in parallel without probe process collisions", async () => {
    // The fixture answers with its whole catalog at once, so the production
    // startup window would only add waiting; piCatalog.test.ts proves the windows.
    const productionTiming = { ...piCatalogTiming };
    Object.assign(piCatalogTiming, { startupWindowMs: 100, quietMs: 40, pollMs: 20 });
    const [codexA, codexB, claudeA, claudeB, piA, piB, ompA, ompB] = await Promise.all([
      discoverCodexModels(directory),
      discoverCodexModels(directory),
      discoverClaudeModels(directory),
      discoverClaudeModels(directory),
      discoverPiModels(directory),
      discoverPiModels(directory),
      discoverOmpModels(directory),
      discoverOmpModels(directory),
    ]).finally(() => Object.assign(piCatalogTiming, productionTiming));
    expect(codexA).toEqual(codexB);
    expect(codexA[0]).toMatchObject({ id: "codex:fixture-model" });
    expect(claudeA).toEqual(claudeB);
    expect(claudeA[0]).toMatchObject({ nativeId: "claude-fixture-model" });
    expect(piA).toEqual(piB);
    expect(piA[0]).toMatchObject({ id: "pi:openai/fixture-model" });
    expect(ompA).toEqual(ompB);
    expect(ompA[0]).toMatchObject({ id: "omp:openai/fixture-model" });
  });

  it.each(["codex", "claude"] as const)(
    "completes and resumes %s with no React or Tauri process",
    async (harness) => {
      const project = await engine.openProject(directory);
      const { sessionId } = await engine.command({
        type: "create",
        commandId: `create-${harness}`,
        projectId: project.id,
        harness,
        model: `${harness}:test`,
        runtimeMode: "supervised",
      });
      for (let turn = 0; turn < 2; turn++) {
        await engine.command({
          type: "send",
          commandId: `${harness}-${turn}`,
          sessionId,
          text: "hello",
        });
        await vi
          .waitFor(async () => expect((await store.session(sessionId)).status).toBe("idle"), {
            timeout: SETTLE_TIMEOUT_MS,
          })
          .catch((error) => {
            console.info(
              "fixture-pi-command-types",
              JSON.stringify(
                readFileSync(join(directory, "calls.log"), "utf8")
                  .trim()
                  .split("\n")
                  .map((line) => JSON.parse(line).piType)
                  .filter(Boolean),
              ),
            );
            throw error;
          });
        const state = (await store.session(sessionId)).session;
        expect(state.blocks.filter((block) => block.role === "assistant")).toHaveLength(turn + 1);
        expect(state.blocks.at(-1)?.text).toContain("completed");
        expect(state.providerSessionId).toBeTruthy();
      }
    },
  );

  it("replaces an image placeholder headlessly and serves only that session's image", async () => {
    const project = await engine.openProject(directory);
    const { sessionId } = await engine.command({
      type: "create",
      commandId: "create-image",
      projectId: project.id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    await engine.command({
      type: "send",
      commandId: "send-image",
      sessionId,
      text: "generate-fixture-image",
    });
    const pending = await vi.waitFor(
      async () => {
        const block = (await store.session(sessionId)).session.blocks.find(
          ({ role }) => role === "image",
        );
        expect(block).toMatchObject({
          imageGeneration: { status: "running", aspectRatio: 0.8 },
        });
        expect(block?.image).toBeUndefined();
        return block!;
      },
      { timeout: SETTLE_TIMEOUT_MS },
    );
    writeFileSync(join(directory, "release-image"), "");
    await vi.waitFor(async () => expect((await store.session(sessionId)).status).toBe("idle"), {
      timeout: SETTLE_TIMEOUT_MS,
    });
    const session = (await store.session(sessionId)).session;
    const image = session.blocks.find((block) => block.role === "image")!;
    expect(image.id).toBe(pending.id);
    expect(image.imageGeneration).toMatchObject({ status: "completed", aspectRatio: 0.8 });
    expect(image.image?.mimeType).toBe("image/png");
    expect(session.blocks.filter((block) => block.notice === "error")).toEqual([]);
    const chunk = await readAttachmentChunk(store, {
      sessionId,
      id: image.id,
      offset: 0,
    });
    expect(Buffer.from(chunk.data, "base64")).toEqual(readFileSync(image.image!.path));
    await expect(
      readAttachmentChunk(store, { sessionId, id: "unknown-image", offset: 0 }),
    ).rejects.toThrow("not found");
  });

  it.each(["pi", "omp"] as const)(
    "completes and resumes %s over the host RPC transport",
    async (harness) => {
      const project = await engine.openProject(directory);
      const { sessionId } = await engine.command({
        type: "create",
        commandId: `create-${harness}`,
        projectId: project.id,
        harness,
        model: `${harness}:default`,
        runtimeMode: "supervised",
      });
      for (let turn = 0; turn < 2; turn++) {
        await engine.command({
          type: "send",
          commandId: `${harness}-send-${turn}`,
          sessionId,
          text: "hello",
        });
        await vi
          .waitFor(async () => expect((await store.session(sessionId)).status).toBe("idle"), {
            timeout: SETTLE_TIMEOUT_MS,
          })
          .catch((error) => {
            console.info(
              "fixture-pi-command-types",
              JSON.stringify(
                readFileSync(join(directory, "calls.log"), "utf8")
                  .trim()
                  .split("\n")
                  .map((line) => JSON.parse(line).piType)
                  .filter(Boolean),
              ),
            );
            throw error;
          });
        const state = (await store.session(sessionId)).session;
        expect(state.blocks.filter((block) => block.role === "assistant")).toHaveLength(turn + 1);
        expect(state.blocks.at(-1)?.text).toContain("Headless Pi completed");
        expect(state.providerSessionId).toBe("fixture_pi");
      }
    },
  );

  it.each(["cursor", "grok", "fx", "hermes", "antigravity"] as const)(
    "completes a %s turn over the headless ACP transport",
    async (harness) => {
      const project = await engine.openProject(directory);
      const { sessionId } = await engine.command({
        type: "create",
        commandId: `create-${harness}`,
        projectId: project.id,
        harness,
        model: `${harness}:default`,
        runtimeMode: "supervised",
      });
      await engine.command({
        type: "send",
        commandId: `${harness}-send`,
        sessionId,
        text: "hello",
      });
      await vi.waitFor(async () => expect((await store.session(sessionId)).status).toBe("idle"), {
        timeout: SETTLE_TIMEOUT_MS,
      });
      const state = (await store.session(sessionId)).session;
      expect(state.blocks.at(-1)?.text).toContain("Headless ACP completed");
      expect(state.providerSessionId).toBe("fixture_acp");
    },
  );

  it.each([
    ["codex", "reasoningEffort"],
    ["claude", "effort"],
  ] as const)(
    "uses %s reasoning effort applied between turns on the next turn",
    async (harness, setting) => {
      const log = join(directory, "calls.log");
      const project = await engine.openProject(directory);
      const { sessionId } = await engine.command({
        type: "create",
        commandId: `effort-create-${harness}`,
        projectId: project.id,
        harness,
        model: `${harness}:test`,
        modelSettings: { [setting]: "low" },
        runtimeMode: "supervised",
      });
      const efforts: Array<string | null> = [];
      for (const [turn, effort] of ["low", "high"].entries()) {
        if (turn)
          await engine.command({
            type: "configure",
            commandId: `effort-configure-${harness}`,
            sessionId,
            model: `${harness}:test`,
            modelSettings: { [setting]: effort },
            runtimeMode: "supervised",
          });
        writeFileSync(log, "");
        await engine.command({
          type: "send",
          commandId: `effort-${harness}-${turn}`,
          sessionId,
          text: "hello",
        });
        await vi.waitFor(async () => expect((await store.session(sessionId)).status).toBe("idle"), {
          timeout: SETTLE_TIMEOUT_MS,
        });
        const calls = readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        if (harness === "codex") efforts.push(calls.find((call) => call.fixtureTurn).codexEffort);
        else {
          const args: string[] = calls.find((call) =>
            call.claudeArgs?.includes("--effort"),
          ).claudeArgs;
          efforts.push(args[args.indexOf("--effort") + 1] ?? null);
        }
      }
      expect(efforts).toEqual(["low", "high"]);
      expect((await store.session(sessionId)).session.modelSettings).toEqual({
        [setting]: "high",
      });
    },
  );
});

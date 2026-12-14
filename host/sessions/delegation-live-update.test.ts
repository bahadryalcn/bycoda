import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { HostEngine } from "../engine";
import { HostDomainRefusalError } from "../domains/context";
import { HostStore } from "../store";
import type { HostProvider } from "../providers/providers";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import {
  AUTOMATIC_SUBAGENTS,
  BACKGROUND_OWNER_KEY,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  DELEGATION_PARENT_KEY,
  encodeAdvisor,
  encodeSubagents,
} from "../../src/shared/model/host-contracts/delegation";
import { IMAGE_MODELS_KEY } from "../../src/shared/model/host-contracts/image-models";
import { EMPTY_MODEL_ROUTING } from "../../src/shared/model/host-contracts/model-routing";
import { createHostModelRoutingService } from "../model-routing/runtime";
import { saveProviderAccountStyles } from "../providers/provider-account-styles";
import {
  handleModelRoutingRpc,
  pruneRemovedAccountsFromSessions,
} from "../server/rpc-model-routing";
import type { OwnerRpcRequest } from "../server/owner-rpc-context";

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-delegation-live-update-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = await store.addProject(directory, "Delegation live update fixture");
  const turns: { input: SendTurnInput; finish: () => void }[] = [];
  const provider: HostProvider = {
    send: vi.fn((input) => new Promise<void>((finish) => turns.push({ input, finish }))),
    cancel: vi.fn(async () => {
      turns.at(-1)?.finish();
    }),
    stop: vi.fn(async () => {
      turns.at(-1)?.finish();
    }),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { codex: provider, claude: provider });
  await engine.ready;
  createHostModelRoutingService({
    store,
    catalog: async () => ({ models: {} }),
    readLimits: vi.fn(),
    command: vi.fn(),
  });
  cleanup.push(async () => {
    turns.forEach((turn) => turn.finish());
    await engine.close();
    await store.close();
    expect(resolve(directory).startsWith(resolve(tmpdir()) + sep)).toBe(true);
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, project, store, engine, provider, turns };
}

it("allows delegation-only configure while running without clearing approval grants and rejects non-delegation changes", async () => {
  const f = await fixture();
  const created = await f.engine.command({
    type: "create",
    commandId: "create-1",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "claude",
    model: "claude:sonnet",
    runtimeMode: "supervised",
    modelSettings: {
      effort: "high",
      [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS,
    },
  });

  await f.engine.command({
    type: "send",
    commandId: "send-1",
    sessionId: created.sessionId,
    text: "Run a long turn",
  });
  await vi.waitFor(() => expect(f.turns).toHaveLength(1));
  expect((await f.store.session(created.sessionId)).status).toBe("running");

  const grantsEndSpy = vi.spyOn(
    (f.engine as unknown as { sessionApprovalGrants: { end: (id: string) => void } })
      .sessionApprovalGrants,
    "end",
  );

  const subagentsJson = JSON.stringify([{ harness: "codex", model: "codex:gpt-5" }]);
  await f.engine.command({
    type: "configure",
    commandId: "cfg-delegation-1",
    sessionId: created.sessionId,
    harness: "claude",
    model: "claude:sonnet",
    runtimeMode: "supervised",
    modelSettings: {
      effort: "high",
      [CROSS_SUBAGENTS_KEY]: subagentsJson,
      [CROSS_SUBAGENT_MAX_EFFORT_KEY]: "medium",
      [CROSS_ADVISOR_KEY]: "null",
      advisor: "off",
      [IMAGE_MODELS_KEY]: JSON.stringify(["openai:gpt-image-1"]),
    },
  });

  const updated = await f.store.session(created.sessionId);
  expect(updated.status).toBe("running");
  expect(updated.session.modelSettings).toEqual({
    effort: "high",
    [CROSS_SUBAGENTS_KEY]: subagentsJson,
    [CROSS_SUBAGENT_MAX_EFFORT_KEY]: "medium",
    [CROSS_ADVISOR_KEY]: "null",
    advisor: "off",
    [IMAGE_MODELS_KEY]: JSON.stringify(["openai:gpt-image-1"]),
  });
  expect(grantsEndSpy).not.toHaveBeenCalled();

  // Non-delegation changes are still rejected while running.
  for (const [id, patch] of [
    ["cfg-mode", { runtimeMode: "auto" }],
    ["cfg-model", { model: "claude:opus" }],
    ["cfg-harness", { harness: "codex", model: "codex:gpt-5" }],
    [
      "cfg-effort",
      {
        modelSettings: {
          effort: "low",
          [CROSS_SUBAGENTS_KEY]: subagentsJson,
        },
      },
    ],
    [
      "cfg-advisor-without-cross-null",
      {
        modelSettings: {
          effort: "high",
          [CROSS_SUBAGENTS_KEY]: subagentsJson,
          advisor: "sonnet",
        },
      },
    ],
  ] as const) {
    const caught = await f.engine
      .command({
        type: "configure",
        commandId: id,
        sessionId: created.sessionId,
        harness: "claude",
        model: "claude:sonnet",
        runtimeMode: "supervised",
        modelSettings: updated.session.modelSettings,
        ...patch,
      })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(HostDomainRefusalError);
    expect(caught).toMatchObject({
      code: "COMMAND_BUSY",
      category: "conflict",
      retryable: true,
      message: "Wait for the current turn before changing settings",
    });
  }
});

it("propagates modelRouting.save delegation changes to non-overridden interactive sessions only", async () => {
  const f = await fixture();
  const customList = JSON.stringify([{ harness: "codex", model: "codex:custom" }]);
  const nextGlobalList = JSON.stringify([{ harness: "claude", model: "claude:haiku" }]);

  // 1. Interactive idle session following Settings default ("auto")
  const idleDefault = await f.engine.command({
    type: "create",
    commandId: "create-idle-default",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: { [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS },
  });

  // 2. Interactive running session following Settings default ("auto")
  const runningDefault = await f.engine.command({
    type: "create",
    commandId: "create-running-default",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: { [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS },
  });
  await f.engine.command({
    type: "send",
    commandId: "send-running-default",
    sessionId: runningDefault.sessionId,
    text: "Working...",
  });
  await vi.waitFor(() => expect(f.turns).toHaveLength(1));

  // 3. Interactive session with per-session custom subagents override
  const customized = await f.engine.command({
    type: "create",
    commandId: "create-custom",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: { [CROSS_SUBAGENTS_KEY]: customList },
  });

  // 4. Archived interactive session following Settings default
  const archived = await f.engine.command({
    type: "create",
    commandId: "create-archived",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: { [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS },
  });
  await f.engine.updateSession(archived.sessionId, { archived: true });

  // 5. Delegated child session
  const child = await f.engine.command({
    type: "create",
    commandId: "create-child",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: {
      [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS,
      [DELEGATION_PARENT_KEY]: JSON.stringify({
        parentSessionId: idleDefault.sessionId,
        runId: "run-1",
        kind: "subagent",
        model: "codex:gpt-5",
        startedAt: Date.now(),
      }),
    },
  });

  // 6. Background-owned session
  const background = await f.engine.command({
    type: "create",
    commandId: "create-background",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: {
      [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS,
      [BACKGROUND_OWNER_KEY]: JSON.stringify({
        kind: "task",
        id: "task-1",
        role: "worker",
      }),
    },
  });

  const request = {
    input: { method: "modelRouting.save" },
    params: {
      expectedVersion: 0,
      draft: {
        ...EMPTY_MODEL_ROUTING,
        delegation: {
          global: {
            [CROSS_SUBAGENTS_KEY]: nextGlobalList,
            [CROSS_SUBAGENT_MAX_EFFORT_KEY]: "low",
          },
          providers: {},
          accounts: {},
        },
      },
    },
    domainContext: { authorized: async () => true },
  } as unknown as OwnerRpcRequest;

  await handleModelRoutingRpc({ engine: f.engine } as never, request);

  // Non-overridden interactive sessions (both idle and running) are updated.
  expect((await f.store.session(idleDefault.sessionId)).session.modelSettings).toEqual({
    [CROSS_SUBAGENTS_KEY]: nextGlobalList,
    [CROSS_SUBAGENT_MAX_EFFORT_KEY]: "low",
  });
  expect((await f.store.session(runningDefault.sessionId)).session.modelSettings).toEqual({
    [CROSS_SUBAGENTS_KEY]: nextGlobalList,
    [CROSS_SUBAGENT_MAX_EFFORT_KEY]: "low",
  });

  // Customized session keeps its custom subagents, while picking up the non-overridden effort cap.
  expect((await f.store.session(customized.sessionId)).session.modelSettings).toEqual({
    [CROSS_SUBAGENTS_KEY]: customList,
    [CROSS_SUBAGENT_MAX_EFFORT_KEY]: "low",
  });

  // Archived, delegated child, and background-owned sessions are untouched.
  expect((await f.store.session(archived.sessionId)).session.modelSettings).toEqual({
    [CROSS_SUBAGENTS_KEY]: AUTOMATIC_SUBAGENTS,
  });
  expect((await f.store.session(child.sessionId)).session.modelSettings[CROSS_SUBAGENTS_KEY]).toBe(
    AUTOMATIC_SUBAGENTS,
  );
  expect(
    (await f.store.session(background.sessionId)).session.modelSettings[CROSS_SUBAGENTS_KEY],
  ).toBe(AUTOMATIC_SUBAGENTS);
});

it("strips removed provider accounts from both inherited and custom open sessions without touching live accounts", async () => {
  const f = await fixture();
  const kept = { harness: "codex" as const, model: "codex:gpt-6-luna" };
  const liveClaude = {
    harness: "claude" as const,
    model: "claude:opus-5-5",
    providerAccountId: "account-live",
  };
  const removedClaude = {
    harness: "claude" as const,
    model: "claude:haiku-5-5",
    providerAccountId: "account-removed",
  };

  await saveProviderAccountStyles(f.store, {
    claude: { "account-live": { label: "Personal", isDefault: true } },
  });

  // Seed initial Host routing delegation with the soon-to-be-removed account.
  const seed = {
    input: { method: "modelRouting.save" },
    params: {
      expectedVersion: 0,
      draft: {
        ...EMPTY_MODEL_ROUTING,
        delegation: {
          global: {
            [CROSS_SUBAGENTS_KEY]: encodeSubagents([kept, removedClaude])!,
          },
          providers: {},
          accounts: {},
        },
      },
    },
    domainContext: { authorized: async () => true },
  } as unknown as OwnerRpcRequest;
  await handleModelRoutingRpc({ engine: f.engine } as never, seed);

  // Open session with its OWN custom subagent list containing both a live and a removed Claude account.
  const custom = await f.engine.command({
    type: "create",
    commandId: "create-custom-removed",
    workspaceMode: "current",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:gpt-5",
    runtimeMode: "supervised",
    modelSettings: {
      [CROSS_SUBAGENTS_KEY]: encodeSubagents([kept, liveClaude, removedClaude])!,
      [CROSS_ADVISOR_KEY]: encodeAdvisor(removedClaude)!,
    },
  });

  // Saving pruned routing removes `account-removed` (absent from styles) from custom open sessions too.
  const savePruned = {
    input: { method: "modelRouting.save" },
    params: {
      expectedVersion: 1,
      draft: {
        ...EMPTY_MODEL_ROUTING,
        delegation: {
          global: {
            [CROSS_SUBAGENTS_KEY]: encodeSubagents([kept])!,
          },
          providers: {},
          accounts: {},
        },
      },
    },
    domainContext: { authorized: async () => true },
  } as unknown as OwnerRpcRequest;
  await handleModelRoutingRpc({ engine: f.engine } as never, savePruned);

  const afterSave = (await f.store.session(custom.sessionId)).session.modelSettings;
  expect(afterSave[CROSS_SUBAGENTS_KEY]).toBe(encodeSubagents([kept, liveClaude]));
  expect(afterSave[CROSS_ADVISOR_KEY]).toBeUndefined();

  // Direct Host session prune (used when providerAccountStyles drops an account) also removes it cleanly.
  await pruneRemovedAccountsFromSessions(
    f.engine,
    (harness, id) => harness === "claude" && id === "account-live",
  );
  const afterDirect = (await f.store.session(custom.sessionId)).session.modelSettings;
  expect(afterDirect[CROSS_SUBAGENTS_KEY]).toBe(encodeSubagents([kept]));
});

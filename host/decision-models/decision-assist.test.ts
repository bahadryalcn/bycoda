import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DECISION_ASSIST_KINDS,
  DECISION_ASSIST_MAX_STATE_BYTES,
  type DecisionAssistKind,
  type DecisionAssistParams,
} from "../../src/shared/model/host-contracts/decision-assist";
import type { SecretValueStore } from "../secrets/secret-store";
import {
  DECISION_ASSIST_SPECS,
  boundAssistState,
  buildDecisionAssistRequest,
  runDecisionAssist,
} from "./decision-assist";
import { defaultDecisionConfig } from "./decision-config";
import { createDecisionGateway } from "./decision-gateway";
import { DecisionModelsService } from "./decision-service";
import type { DecisionConfig, DecisionQuestion, DecisionSource } from "./decision-types";

const HOSTED_ENDPOINT = "https://decisions.example.test/v1/systemone";
const LOCAL_ENDPOINT = "http://127.0.0.1:8767/v1/systemone";
const TEST_API_KEY = "sk-hosted-test-key-never-logged";

const hostedSource: DecisionSource = {
  id: "hosted-systemone",
  name: "Hosted System One",
  kind: "api",
  adapter: "systemone",
  endpoint: HOSTED_ENDPOINT,
  model: "clef-hosted",
  secretRef: "decision-models.hosted-systemone",
  status: "ready",
};

const localSource: DecisionSource = {
  id: "local-clef",
  name: "Local Clef",
  kind: "local",
  adapter: "systemone",
  endpoint: LOCAL_ENDPOINT,
  model: "clef-flash",
  status: "ready",
};

function memorySecrets(initial: Record<string, string> = {}): SecretValueStore {
  const store = new Map(Object.entries(initial));
  return {
    async get(ref) {
      return store.get(ref);
    },
    async set(ref, value) {
      store.set(ref, value);
    },
    async delete(ref) {
      store.delete(ref);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function choiceAnswer(criteria: Record<string, string>, picked: string, hot = 0.97) {
  const keys = Object.keys(criteria);
  const rest = (1 - hot) / Math.max(1, keys.length - 1);
  const probabilities = Object.fromEntries(keys.map((key) => [key, key === picked ? hot : rest]));
  return { type: "choice", choice: picked, probabilities };
}

function uniformAnswer(criteria: Record<string, string>) {
  const keys = Object.keys(criteria);
  const weight = 1 / keys.length;
  return {
    type: "choice",
    choice: keys[0],
    probabilities: Object.fromEntries(keys.map((key) => [key, weight])),
  };
}

const TEN_KIND_SCENARIOS: ReadonlyArray<{
  kind: DecisionAssistKind;
  state: string;
  choices: Record<string, string>;
  expected: string;
}> = [
  {
    kind: "model",
    state: "Task: rename one local variable in a 30-line helper and re-run its unit test.",
    choices: {
      fast_cheap: "Fast low-cost model for mechanical single-file edits",
      balanced: "Mid-tier model for multi-file feature work",
      frontier: "High-cost reasoning model for complex architecture or subtle bugs",
    },
    expected: "fast_cheap",
  },
  {
    kind: "session",
    state:
      "Current session: fixing OAuth token refresh. New prompt: also add a dark mode toggle to settings.",
    choices: {
      reuse_session: "Continue in the active session",
      new_session: "Start a fresh session to avoid unrelated context",
    },
    expected: "new_session",
  },
  {
    kind: "error",
    state: "HTTP 429 Too Many Requests; retry-after: 12s while querying upstream API.",
    choices: {
      transient_rate_limit: "Temporary rate limit or network outage",
      auth_failure: "Expired or invalid credentials",
      code_bug: "Deterministic application or test regression",
    },
    expected: "transient_rate_limit",
  },
  {
    kind: "loop",
    state:
      "Last 5 tool calls ran `pnpm test foo.test.ts` with identical unchanged files and identical failure output.",
    choices: {
      making_progress: "Agent is converging with distinct edits",
      stuck_loop: "Unproductive repetition loop; advise pausing and rethinking",
    },
    expected: "stuck_loop",
  },
  {
    kind: "completion",
    state:
      "Diff adds endpoint and unit tests; `vitest run` passed 14/14 and `tsrs --noEmit --fast` exited 0.",
    choices: {
      sufficient_evidence: "Concrete checks verify the stated requirements",
      missing_evidence: "Claims completion without test or build verification",
    },
    expected: "sufficient_evidence",
  },
  {
    kind: "context",
    state: "Question: where are Host RPC schemas validated for wire export?",
    choices: {
      manifest_ts: "src/shared/model/host-contracts/manifest.ts",
      styles_css: "src/styles/tokens.css",
      readme_md: "README.md",
    },
    expected: "manifest_ts",
  },
  {
    kind: "mcp",
    state: "User asked to capture a screenshot of the active desktop window.",
    choices: {
      byshoot_capture: "Capture desktop screens, regions or windows",
      bykit_sql: "Run read-only SQLite queries",
      none: "No MCP tool needed",
    },
    expected: "byshoot_capture",
  },
  {
    kind: "notification",
    state: "Background linter finished with 0 warnings on an idle branch.",
    choices: {
      interrupt_now: "Requires immediate owner action",
      digest: "Include in periodic summary",
      quiet: "Record silently without interrupting",
    },
    expected: "quiet",
  },
  {
    kind: "git",
    state:
      "Branch feat/decision-assist modifies host/decision-models/decision-assist.ts and host/server/rpc-decision-models.ts.",
    choices: {
      task_decision_assist: "Implement Bycoda Decision Assist Host RPC",
      task_mobile_theme: "Adjust mobile dark theme contrast",
    },
    expected: "task_decision_assist",
  },
  {
    kind: "visual",
    state:
      "800px dark theme diff shows Save button clipped 18px past modal border and overlapping Cancel.",
    choices: {
      regression: "Clear layout or visual regression",
      acceptable: "Expected visual update with no defect",
      manual_check: "Ambiguous diff needing human inspection",
    },
    expected: "regression",
  },
];

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("decision.assist hosted HTTPS advisory decisions", () => {
  it("covers all ten advisory kinds with distinct instructions via hosted POST /v1/systemone and API key", async () => {
    expect(TEN_KIND_SCENARIOS.map((item) => item.kind)).toEqual([...DECISION_ASSIST_KINDS]);
    const instructionsSeen = new Set<string>();

    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(HOSTED_ENDPOINT);
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TEST_API_KEY}`);
      const body = JSON.parse(String(init.body)) as {
        state: { kind: DecisionAssistKind; context: string };
        questions: Record<string, Extract<DecisionQuestion, { type: "choice" }>>;
      };
      const scenario = TEN_KIND_SCENARIOS.find((entry) => entry.kind === body.state.kind);
      expect(scenario).toBeDefined();
      expect(body.questions.assist.instructions).toBe(
        DECISION_ASSIST_SPECS[body.state.kind].instructions,
      );
      instructionsSeen.add(body.questions.assist.instructions);
      return jsonResponse({
        answers: {
          assist: choiceAnswer(body.questions.assist.criteria, scenario!.expected),
        },
      });
    });

    const cfg: DecisionConfig = {
      ...defaultDecisionConfig(),
      sources: [localSource, hostedSource],
      localOnlyPersonalData: false,
    };
    const gateway = createDecisionGateway({
      loadConfig: async () => cfg,
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: fetcher as unknown as typeof fetch,
    });

    for (const scenario of TEN_KIND_SCENARIOS) {
      const result = await runDecisionAssist(gateway, {
        kind: scenario.kind,
        state: scenario.state,
        choices: scenario.choices,
      });
      expect(result.status).toBe("ok");
      expect(result.choice).toBe(scenario.expected);
      expect(result.confidence).toBeGreaterThanOrEqual(0.85);
    }

    expect(fetcher).toHaveBeenCalledTimes(10);
    expect(instructionsSeen.size).toBe(10);
    // Audit never retains state text, choices or API keys.
    const auditJson = JSON.stringify(gateway.recentAudit());
    expect(auditJson).not.toContain(TEST_API_KEY);
    expect(auditJson).not.toContain("OAuth token refresh");
  });

  it("supports 17..32 choices via a 2-round tournament and runoff within adapter limits", async () => {
    const choices = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [`tool_${index}`, `MCP tool capability ${index}`]),
    );
    const seenBatchSizes: number[] = [];
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        questions: Record<string, Extract<DecisionQuestion, { type: "choice" }>>;
      };
      const answers: Record<string, unknown> = {};
      for (const [name, question] of Object.entries(body.questions)) {
        const keys = Object.keys(question.criteria);
        seenBatchSizes.push(keys.length);
        expect(keys.length).toBeLessThanOrEqual(16);
        const picked = keys.includes("tool_27")
          ? "tool_27"
          : keys.includes("tool_4")
            ? "tool_4"
            : keys[0];
        answers[name] = choiceAnswer(question.criteria, picked);
      }
      return jsonResponse({ answers });
    });

    const gateway = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [hostedSource],
        localOnlyPersonalData: false,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: fetcher as unknown as typeof fetch,
    });

    const result = await runDecisionAssist(gateway, {
      kind: "mcp",
      state: "Select the best MCP tool for issue tracking.",
      choices,
    });

    expect(result.status).toBe("ok");
    expect(result.choice).toBe("tool_27");
    expect(result.confidence).toBeGreaterThanOrEqual(0.85);
    expect(seenBatchSizes).toEqual([16, 16, 2]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("returns single-half winner in 17..32 mode when the other half is below_threshold, and unavailable if one half fails", async () => {
    const choices = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`file_${index}`, `Candidate file ${index}`]),
    );
    const singleHalfGateway = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [hostedSource],
        localOnlyPersonalData: false,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as {
          questions: Record<string, Extract<DecisionQuestion, { type: "choice" }>>;
        };
        return jsonResponse({
          answers: {
            group_0: uniformAnswer(body.questions.group_0.criteria),
            group_1: choiceAnswer(body.questions.group_1.criteria, "file_14"),
          },
        });
      }) as unknown as typeof fetch,
    });

    const singleWinner = await runDecisionAssist(singleHalfGateway, {
      kind: "context",
      state: "Looking for file_14",
      choices,
    });
    expect(singleWinner.status).toBe("ok");
    expect(singleWinner.choice).toBe("file_14");

    // If one group is unavailable (missing answer), never declare the other half the winner.
    const partialFailGateway = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [hostedSource],
        localOnlyPersonalData: false,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as {
          questions: Record<string, Extract<DecisionQuestion, { type: "choice" }>>;
        };
        return jsonResponse({
          answers: {
            group_1: choiceAnswer(body.questions.group_1.criteria, "file_14"),
          },
        });
      }) as unknown as typeof fetch,
    });

    expect(
      await runDecisionAssist(partialFailGateway, {
        kind: "context",
        state: "Looking for file_14",
        choices,
      }),
    ).toEqual({ choice: null, confidence: 0, status: "unavailable" });
  });

  it("enforces privacy, refuses local/HTTP/loopback/LLM/damaged configs, and never returns below-threshold values", async () => {
    const params: DecisionAssistParams = {
      kind: "error",
      state: "ECONNREFUSED 127.0.0.1:5432",
      choices: { network: "Network/service unreachable", syntax: "Syntax error" },
    };

    const fetcher = vi.fn(async () => jsonResponse({ answers: {} }));

    // 1. Privacy switch on -> never contacts remote HTTPS API.
    const privateGw = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [localSource, hostedSource],
        localOnlyPersonalData: true,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await runDecisionAssist(privateGw, params)).toEqual({
      choice: null,
      confidence: 0,
      status: "unavailable",
    });

    // 2. Only local model configured -> never runs local model in product.
    const localOnlyGw = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [localSource],
        localOnlyPersonalData: false,
      }),
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await runDecisionAssist(localOnlyGw, params)).toEqual({
      choice: null,
      confidence: 0,
      status: "unavailable",
    });

    // 3. Explicit generic route pointing only to local source -> never bypassed to hostedSource.
    const routedLocalGw = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [localSource, hostedSource],
        routing: { generic: { sourceIds: [localSource.id], threshold: 0.85 } },
        localOnlyPersonalData: false,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await runDecisionAssist(routedLocalGw, params)).toEqual({
      choice: null,
      confidence: 0,
      status: "unavailable",
    });

    // 4. Non-HTTPS or loopback API source or LLM source -> refused.
    const nonHttpsGw = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [
          {
            ...hostedSource,
            id: "http-only",
            endpoint: "http://decisions.example.test/v1/systemone",
          },
          { ...hostedSource, id: "loop-https", endpoint: "https://127.0.0.1:8767/v1/systemone" },
          { id: "llm-1", name: "LLM", kind: "llm", adapter: "llm-structured", status: "ready" },
        ],
        localOnlyPersonalData: false,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await runDecisionAssist(nonHttpsGw, params)).toEqual({
      choice: null,
      confidence: 0,
      status: "unavailable",
    });

    expect(fetcher).not.toHaveBeenCalled();

    // 5. Damaged config on disk -> unavailable, no network call.
    const dir = mkdtempSync(join(tmpdir(), "decision-assist-damaged-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "config.json"), "{not-valid-json", "utf8");
    const damagedService = new DecisionModelsService({
      directory: dir,
      secrets: memorySecrets(),
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(await damagedService.assist(params)).toEqual({
      choice: null,
      confidence: 0,
      status: "unavailable",
    });
    expect(fetcher).not.toHaveBeenCalled();

    // 6. Below threshold -> returns choice: null and status: "below_threshold".
    const belowGw = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [hostedSource],
        localOnlyPersonalData: false,
      }),
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: (async () =>
        jsonResponse({
          answers: { assist: uniformAnswer(params.choices) },
        })) as unknown as typeof fetch,
    });
    expect(await runDecisionAssist(belowGw, params)).toEqual({
      choice: null,
      confidence: 0,
      status: "below_threshold",
    });
  });

  it("test-only local model flow: verifies all ten assist questions against a local loopback Clef fixture (never enabled in product)", async () => {
    const localFetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(LOCAL_ENDPOINT);
      const body = JSON.parse(String(init.body)) as {
        state: { kind: DecisionAssistKind };
        questions: Record<string, Extract<DecisionQuestion, { type: "choice" }>>;
      };
      const scenario = TEN_KIND_SCENARIOS.find((entry) => entry.kind === body.state.kind)!;
      return jsonResponse({
        answers: {
          assist: choiceAnswer(body.questions.assist.criteria, scenario.expected),
        },
      });
    });

    const localGateway = createDecisionGateway({
      loadConfig: async () => ({
        ...defaultDecisionConfig(),
        sources: [localSource],
        localOnlyPersonalData: true,
      }),
      fetcher: localFetcher as unknown as typeof fetch,
    });

    // Production assist path refuses local-only config.
    expect(
      await runDecisionAssist(localGateway, {
        kind: TEN_KIND_SCENARIOS[0].kind,
        state: TEN_KIND_SCENARIOS[0].state,
        choices: TEN_KIND_SCENARIOS[0].choices,
      }),
    ).toEqual({ choice: null, confidence: 0, status: "unavailable" });
    expect(localFetcher).not.toHaveBeenCalled();

    // Test-only flow exercises the generated System One question payloads against the local model.
    for (const scenario of TEN_KIND_SCENARIOS) {
      const request = buildDecisionAssistRequest({
        kind: scenario.kind,
        state: scenario.state,
        choices: scenario.choices,
      });
      const result = await localGateway.decide({ ...request, remoteHttpsApiOnly: false });
      expect(result.answers.assist).toMatchObject({
        value: scenario.expected,
        sourceId: localSource.id,
      });
    }
    expect(localFetcher).toHaveBeenCalledTimes(10);
  });

  it("bounds multi-byte state text within the 16 KiB UTF-8 budget", () => {
    const huge = boundAssistState([
      ["Summary", "\u20ac".repeat(8_000)],
      ["Empty", "   "],
      ["Extra", "details"],
    ]);
    expect(new TextEncoder().encode(huge).byteLength).toBeLessThanOrEqual(
      DECISION_ASSIST_MAX_STATE_BYTES,
    );
    expect(huge.length).toBeGreaterThan(0);
    expect(huge).not.toContain("Empty:");

    // Extreme grapheme clusters (combining marks) still stay strictly within the 16 KiB byte cap.
    const combiningCluster = `a${"\u0301".repeat(200)}`;
    const clustered = boundAssistState([["Cluster", combiningCluster.repeat(100)]]);
    expect(new TextEncoder().encode(clustered).byteLength).toBeLessThanOrEqual(
      DECISION_ASSIST_MAX_STATE_BYTES,
    );
  });

  it("preserves older unrelated user settings on disk and guards invalid gateway confidence values", async () => {
    const dir = mkdtempSync(join(tmpdir(), "decision-assist-preserve-"));
    tempDirs.push(dir);
    const savedConfig: DecisionConfig = {
      ...defaultDecisionConfig(),
      sources: [localSource, hostedSource],
      routing: {
        screen_state: { sourceIds: [localSource.id], threshold: 0.9 },
      },
      localOnlyPersonalData: false,
      discovery: { extraPorts: [9123], extraFolders: [dir] },
      firstRunDismissed: true,
    };
    const configPath = join(dir, "config.json");
    writeFileSync(configPath, `${JSON.stringify(savedConfig, null, 2)}\n`, "utf8");
    const service = new DecisionModelsService({
      directory: dir,
      secrets: memorySecrets({ "decision-models.hosted-systemone": TEST_API_KEY }),
      fetcher: (async (url: string | URL | Request) => {
        expect(String(url)).toBe(HOSTED_ENDPOINT);
        return jsonResponse({
          answers: {
            assist: choiceAnswer({ fast: "Fast", strong: "Strong" }, "fast"),
          },
        });
      }) as typeof fetch,
    });

    const result = await service.assist({
      kind: "model",
      state: "One-line typo fix",
      choices: { fast: "Fast", strong: "Strong" },
    });
    expect(result).toMatchObject({ choice: "fast", status: "ok" });
    expect(await service.getRouting()).toEqual({
      routing: savedConfig.routing,
      localOnlyPersonalData: false,
    });
    expect(await service.discoverySettings()).toEqual(savedConfig.discovery);
    expect(await service.getFirstRun()).toEqual({ dismissed: true });

    // Non-finite or out-of-range confidence from an unexpected service response degrades cleanly.
    const badConfidenceService = {
      async decide() {
        return {
          answers: {
            assist: {
              value: "fast",
              confidence: Number.NaN,
              sourceId: "hosted-systemone",
              model: "clef-hosted",
            },
          },
          sourceChain: ["hosted-systemone"],
          durationMs: 1,
        };
      },
    };
    expect(
      await runDecisionAssist(badConfidenceService, {
        kind: "model",
        state: "One-line typo fix",
        choices: { fast: "Fast", strong: "Strong" },
      }),
    ).toEqual({ choice: null, confidence: 0, status: "unavailable" });
  });
});

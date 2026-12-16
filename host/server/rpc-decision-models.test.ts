import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SecretValueStore } from "../secrets/secret-store";
import { DecisionModelsService } from "../decision-models/decision-service";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { handleDecisionModelsRpc } from "./rpc-decision-models";

let directory: string;
let stored: Map<string, string>;
let dependencies: Pick<ServerBindings, "decisionModels">;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "rpc-decision-models-"));
  stored = new Map();
  const secrets: SecretValueStore = {
    async get(ref) {
      return stored.get(ref);
    },
    async set(ref, value) {
      stored.set(ref, value);
    },
    async delete(ref) {
      stored.delete(ref);
    },
  };
  dependencies = { decisionModels: new DecisionModelsService({ directory, secrets }) };
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** `thisComputer` is what the HTTP gate derives: the local desktop credential, sent directly. */
type Caller = { thisComputer: boolean; origin?: string };

/** Only the fields the handler reads; the cast keeps the fixture free of transport details. */
function rpc(
  method: string,
  params: Record<string, unknown>,
  caller: Caller = { thisComputer: true },
): OwnerRpcRequest {
  return {
    input: { method },
    params,
    result: undefined,
    request: {
      headers: caller.origin ? { origin: caller.origin } : {},
      // Every forwarder reaches the Host from loopback; the address must grant nothing.
      socket: { remoteAddress: "127.0.0.1" },
    },
    thisComputer: caller.thisComputer && !caller.origin,
  } as unknown as OwnerRpcRequest;
}

const source = {
  name: "Clef",
  kind: "local",
  adapter: "systemone",
  local: { modelPath: "C:/models/clef.gguf" },
};

describe("decision model owner RPC", () => {
  it("handles cancellation when no scan is active", async () => {
    const request = rpc("decisionModels.discovery.cancel", {});
    await handleDecisionModelsRpc(dependencies, request);
    expect(request.result).toEqual({ cancelled: false });
  });
  it("accepts an API key only from this computer", async () => {
    // A paired phone or a tunnelled request arrives from loopback too.
    const remote: Caller = { thisComputer: false };
    const browser: Caller = { thisComputer: true, origin: "https://example.test" };

    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.sources.add", { source, apiKey: "sk-remote" }, remote),
      ),
    ).rejects.toThrow("available only on this computer");

    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.sources.add", { source, apiKey: "sk-browser" }, browser),
      ),
    ).rejects.toThrow("available only on this computer");

    expect(stored.size).toBe(0);
  });

  it("adds a source without a key from any caller and returns it", async () => {
    const request = rpc("decisionModels.sources.add", { source }, { thisComputer: false });

    await handleDecisionModelsRpc(dependencies, request);

    expect(request.result).toMatchObject({ name: "Clef", kind: "local", status: "unknown" });
  });

  it("stores a key sent from this computer", async () => {
    const request = rpc("decisionModels.sources.add", { source, apiKey: "sk-local" });

    await handleDecisionModelsRpc(dependencies, request);

    expect([...stored.values()]).toEqual(["sk-local"]);
  });

  it("rejects malformed params before they reach the service", async () => {
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.sources.add", { source: { name: "" } }),
      ),
    ).rejects.toThrow();
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.install", { modelId: "clef", confirm: false }),
      ),
    ).rejects.toThrow();
  });

  it("can prepare the preferred local route without identifying a source or installing anything", async () => {
    const request = rpc("decisionModels.local.start", { taskType: "generic" });
    await handleDecisionModelsRpc(dependencies, request);
    expect(request.result).toEqual({ state: "not_installed" });
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.start", { taskType: "generic", id: "other" }),
      ),
    ).rejects.toThrow();
  });

  it("returns a per-question unavailable answer for decide", async () => {
    const request = rpc("decisionModels.decide", {
      taskType: "screen_state",
      personalData: false,
      state: { page: "login" },
      questions: {
        isLogin: {
          type: "noul",
          instructions: "Is this a login form?",
          criteria: { true: "login", false: "other" },
        },
      },
    });

    await handleDecisionModelsRpc(dependencies, request);

    expect(request.result).toEqual({
      answers: { isLogin: { error: "unavailable" } },
      sourceChain: [],
      durationMs: expect.any(Number),
    });
  });

  it("accepts only the exact install confirmation before the catalog gate", async () => {
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.install", { modelId: "clef-flash-9b", confirm: true }),
      ),
    ).rejects.toThrow();

    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.install", {
          modelId: "clef-flash-9b",
          confirm: "INSTALL_DECISION_MODEL",
        }),
      ),
    ).rejects.toThrow("unverified model");
  });

  it("starts an install only with the exact confirmation and the catalog gate", async () => {
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.installStart", { modelId: "clef-flash-9b", confirm: true }),
      ),
    ).rejects.toThrow();
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.installStart", {
          modelId: "clef-flash-9b",
          confirm: "INSTALL_DECISION_MODEL",
        }),
      ),
    ).rejects.toThrow("unverified model");
  });

  it("reports an idle install and cancels nothing when no install runs", async () => {
    const progress = rpc("decisionModels.local.installProgress", { modelId: "clef-flash-9b" });
    const cancel = rpc("decisionModels.local.cancelInstall", { modelId: "clef-flash-9b" });

    await handleDecisionModelsRpc(dependencies, progress);
    await handleDecisionModelsRpc(dependencies, cancel);

    expect(progress.result).toEqual({ state: "idle" });
    expect(cancel.result).toEqual({ cancelled: false });
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.local.cancelInstall", { modelId: "clef", extra: 1 }),
      ),
    ).rejects.toThrow();
  });

  it("plans a local install without downloading anything", async () => {
    const request = rpc("decisionModels.local.plan", { modelId: "clef-flash-9b" });

    await handleDecisionModelsRpc(dependencies, request);

    expect(request.result).toMatchObject({ modelId: "clef-flash-9b", installable: false });
  });

  it("lists catalog providers that have a contract adapter", async () => {
    const request = rpc("decisionModels.catalog.get", {});

    await handleDecisionModelsRpc(dependencies, request);

    const entries = (request.result as { entries: { id: string }[] }).entries;
    expect(entries.map((entry) => entry.id)).toContain("clef-local");
    expect(entries.map((entry) => entry.id)).not.toContain("aimlapi");
  });

  it("stores scan settings and the first-run decision through the owner RPC", async () => {
    const folder = join(directory, "models");

    await handleDecisionModelsRpc(
      dependencies,
      rpc("decisionModels.discovery.settings.set", { extraPorts: [9000], extraFolders: [folder] }),
    );
    await handleDecisionModelsRpc(
      dependencies,
      rpc("decisionModels.firstRun.set", { dismissed: true }),
    );

    const settings = rpc("decisionModels.discovery.settings.get", {});
    const firstRun = rpc("decisionModels.firstRun.get", {});
    await handleDecisionModelsRpc(dependencies, settings);
    await handleDecisionModelsRpc(dependencies, firstRun);

    expect(settings.result).toEqual({ extraPorts: [9000], extraFolders: [folder] });
    expect(firstRun.result).toEqual({ dismissed: true });
  });

  it("rejects a manual endpoint that carries credentials", async () => {
    await expect(
      handleDecisionModelsRpc(
        dependencies,
        rpc("decisionModels.manual.verify", {
          kind: "endpoint",
          url: "https://user:secret@example.test/v1/systemone",
        }),
      ),
    ).rejects.toThrow("without credentials");
  });

  it("handles decision.assist via configured remote HTTPS API and enforces privacy and input bounds", async () => {
    // Unconfigured host returns unavailable without calling any provider.
    const empty = rpc("decision.assist", {
      kind: "model",
      state: "Small typo fix in README",
      choices: { fast: "Fast low-cost model", strong: "High-cost reasoning model" },
    });
    await handleDecisionModelsRpc(dependencies, empty);
    expect(empty.result).toEqual({ choice: null, confidence: 0, status: "unavailable" });

    // Configure a hosted HTTPS System One API source with API key in the vault.
    const fetcher = async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.authorization).toBe("Bearer sk-hosted-rpc");
      return new Response(
        JSON.stringify({
          answers: {
            assist: {
              type: "choice",
              choice: "fast",
              probabilities: { fast: 0.96, strong: 0.04 },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const hostedDeps: Pick<ServerBindings, "decisionModels"> = {
      decisionModels: new DecisionModelsService({
        directory,
        secrets: {
          async get(ref) {
            return stored.get(ref);
          },
          async set(ref, value) {
            stored.set(ref, value);
          },
          async delete(ref) {
            stored.delete(ref);
          },
        },
        fetcher: fetcher as typeof fetch,
      }),
    };
    await handleDecisionModelsRpc(
      hostedDeps,
      rpc("decisionModels.sources.add", {
        source: {
          name: "Hosted API",
          kind: "api",
          adapter: "systemone",
          endpoint: "https://decisions.example.test/v1/systemone",
        },
        apiKey: "sk-hosted-rpc",
      }),
    );

    const okRequest = rpc("decision.assist", {
      kind: "model",
      state: "Small typo fix in README",
      choices: { fast: "Fast low-cost model", strong: "High-cost reasoning model" },
    });
    await handleDecisionModelsRpc(hostedDeps, okRequest);
    expect(okRequest.result).toMatchObject({ choice: "fast", status: "ok" });

    // Enabling local-only personal data blocks remote assist calls cleanly.
    await handleDecisionModelsRpc(
      hostedDeps,
      rpc("decisionModels.routing.set", { localOnlyPersonalData: true }),
    );
    const blocked = rpc("decision.assist", {
      kind: "model",
      state: "Small typo fix in README",
      choices: { fast: "Fast low-cost model", strong: "High-cost reasoning model" },
    });
    await handleDecisionModelsRpc(hostedDeps, blocked);
    expect(blocked.result).toEqual({ choice: null, confidence: 0, status: "unavailable" });

    // Rejects malformed params before reaching the service.
    await expect(
      handleDecisionModelsRpc(
        hostedDeps,
        rpc("decision.assist", { kind: "model", state: "x", choices: { only_one: "one" } }),
      ),
    ).rejects.toThrow("DECISION_ASSIST_INVALID");
    await expect(
      handleDecisionModelsRpc(
        hostedDeps,
        rpc("decision.assist", { kind: "model", state: "   ", choices: { a: "A", b: "B" } }),
      ),
    ).rejects.toThrow("DECISION_ASSIST_INVALID");
    await expect(
      handleDecisionModelsRpc(
        hostedDeps,
        rpc("decision.assist", {
          kind: "model",
          state: "a".repeat(16 * 1024 + 1),
          choices: { a: "A", b: "B" },
        }),
      ),
    ).rejects.toThrow();

    // Rejects saving URL credentials in source endpoints via RPC.
    await expect(
      handleDecisionModelsRpc(
        hostedDeps,
        rpc("decisionModels.sources.add", {
          source: {
            name: "Leaked Creds",
            kind: "api",
            adapter: "systemone",
            endpoint: "https://user:pass@decisions.example.test/v1/systemone",
          },
        }),
      ),
    ).rejects.toThrow("Credentials in the endpoint URL are not allowed.");
  });
});

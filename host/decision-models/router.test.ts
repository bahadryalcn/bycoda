import { describe, expect, it } from "vitest";
import { defaultDecisionConfig } from "./decision-config";
import type { DecisionSource } from "./decision-types";
import { DEFAULT_THRESHOLD } from "./decision-types";
import { isLocalSource, isRemoteHttpsApiSource, planRoute } from "./router";

const source = (id: string, kind: DecisionSource["kind"], endpoint?: string): DecisionSource => ({
  id,
  name: id,
  kind,
  adapter: "systemone",
  endpoint,
  status: "ready",
});

const localClef = source("local-clef", "local", "http://127.0.0.1:8767/v1/systemone");
const localNoEndpoint = source("local-pending", "local");
const localButRemote = source("local-remote", "local", "https://remote.example.test/v1/systemone");
const api = source("api", "api", "https://api.example.test/v1/systemone");
const gateway = source("gateway", "gateway", "https://gw.example.test/v1/systemone");
const llm = source("llm", "llm");

const allSources = [api, llm, localButRemote, gateway, localClef, localNoEndpoint];

describe("isLocalSource", () => {
  it("accepts local sources on loopback or without an endpoint yet", () => {
    expect(isLocalSource(localClef)).toBe(true);
    expect(isLocalSource(localNoEndpoint)).toBe(true);
  });

  it("refuses a local-labeled source that points at a remote host, and any non-local kind", () => {
    expect(isLocalSource(localButRemote)).toBe(false);
    expect(isLocalSource(api)).toBe(false);
    expect(isLocalSource(llm)).toBe(false);
  });
});

describe("planRoute", () => {
  it("never sends voice classification to a remote source even with general local-only disabled", () => {
    const config = {
      ...defaultDecisionConfig(),
      sources: [api, localButRemote, localClef, llm],
      localOnlyPersonalData: false,
    };
    expect(planRoute(config, "generic", true, { localOnly: true }).map((x) => x.source.id)).toEqual(
      ["local-clef"],
    );
    expect(planRoute({ ...config, sources: [api] }, "generic", true, { localOnly: true })).toEqual(
      [],
    );
  });
  it("orders sources without a route as local, API, gateway, LLM", () => {
    const config = { ...defaultDecisionConfig(), sources: allSources };
    const ids = planRoute(config, "generic", false).map((entry) => entry.source.id);
    expect(ids).toEqual(["local-remote", "local-clef", "local-pending", "api", "gateway", "llm"]);
    expect(
      planRoute(config, "generic", false).every((entry) => entry.threshold === DEFAULT_THRESHOLD),
    ).toBe(true);
  });

  it("follows a task route in its order, skips unknown ids and removes duplicates", () => {
    const config = {
      ...defaultDecisionConfig(),
      sources: allSources,
      routing: {
        screen_state: { sourceIds: ["api", "local-clef", "missing", "api"], threshold: 0.9 },
      },
    };
    const plan = planRoute(config, "screen_state", false);
    expect(plan.map((entry) => entry.source.id)).toEqual(["api", "local-clef"]);
    expect(plan.every((entry) => entry.threshold === 0.9)).toBe(true);
  });

  it("tries no other connected source after a route loses its last assignment", () => {
    const config = {
      ...defaultDecisionConfig(),
      sources: allSources,
      routing: { generic: { sourceIds: [], threshold: 0.85 } },
    };
    expect(planRoute(config, "generic", false)).toEqual([]);
    expect(planRoute({ ...config, routing: {} }, "generic", false)).toHaveLength(allSources.length);
  });

  it.each([0.01, 0.876, 1])("honors the editor's exact threshold %s", (threshold) => {
    const config = {
      ...defaultDecisionConfig(),
      sources: allSources,
      routing: { generic: { sourceIds: ["api"], threshold } },
    };
    expect(planRoute(config, "generic", false)[0].threshold).toBe(threshold);
  });

  it("falls back to the default threshold when the route threshold is out of range", () => {
    const config = {
      ...defaultDecisionConfig(),
      sources: allSources,
      routing: { optout: { sourceIds: ["api"], threshold: 0 } },
    };
    expect(planRoute(config, "optout", false)[0].threshold).toBe(DEFAULT_THRESHOLD);
  });

  it("keeps only local, loopback sources for personal data when local-only is on", () => {
    const config = { ...defaultDecisionConfig(), sources: allSources, localOnlyPersonalData: true };
    const ids = planRoute(config, "generic", true).map((entry) => entry.source.id);
    expect(ids).toEqual(["local-clef", "local-pending"]);
  });

  it("returns nothing for personal data when only remote sources are routed, so nothing is sent remotely", () => {
    const config = {
      ...defaultDecisionConfig(),
      sources: allSources,
      localOnlyPersonalData: true,
      routing: { inbox_priority: { sourceIds: ["api", "gateway"], threshold: DEFAULT_THRESHOLD } },
    };
    expect(planRoute(config, "inbox_priority", true)).toEqual([]);
  });

  it("does not filter personal data when the local-only setting is off", () => {
    const config = {
      ...defaultDecisionConfig(),
      sources: allSources,
      localOnlyPersonalData: false,
    };
    expect(planRoute(config, "generic", true)).toHaveLength(allSources.length);
  });

  it("restricts remoteHttpsApiOnly routes to remote HTTPS api/gateway sources", () => {
    const httpApi = source("http-api", "api", "http://api.example.test/v1/systemone");
    const httpsLoopback = source("https-loop", "api", "https://127.0.0.1:8767/v1/systemone");
    const httpsIpv6Loop = source("https-v6", "api", "https://[::1]:8767/v1/systemone");
    const httpsSubLocalhost = source("https-sub", "api", "https://api.localhost/v1/systemone");
    const stoppedApi: DecisionSource = { ...api, id: "api-stopped", status: "stopped" };
    const ollamaApi: DecisionSource = {
      ...api,
      id: "ollama-remote",
      adapter: "ollama-systemone",
    };
    const config = {
      ...defaultDecisionConfig(),
      sources: [
        ...allSources,
        httpApi,
        httpsLoopback,
        httpsIpv6Loop,
        httpsSubLocalhost,
        stoppedApi,
        ollamaApi,
      ],
      localOnlyPersonalData: false,
    };
    expect(
      planRoute(config, "generic", true, { remoteHttpsApiOnly: true }).map(
        (entry) => entry.source.id,
      ),
    ).toEqual(["api", "gateway"]);

    // Privacy local-only and remoteHttpsApiOnly intersect to nothing: no bypass.
    expect(
      planRoute({ ...config, localOnlyPersonalData: true }, "generic", true, {
        remoteHttpsApiOnly: true,
      }),
    ).toEqual([]);

    // Explicit local-only route on generic is never bypassed to pick another API source.
    expect(
      planRoute(
        {
          ...config,
          routing: { generic: { sourceIds: ["local-clef"], threshold: DEFAULT_THRESHOLD } },
        },
        "generic",
        true,
        { remoteHttpsApiOnly: true },
      ),
    ).toEqual([]);
  });
});

describe("isRemoteHttpsApiSource", () => {
  it("accepts remote HTTPS api and gateway sources and rejects local, LLM, HTTP and loopback endpoints", () => {
    expect(isRemoteHttpsApiSource(api)).toBe(true);
    expect(isRemoteHttpsApiSource(gateway)).toBe(true);
    expect(isRemoteHttpsApiSource(localClef)).toBe(false);
    expect(isRemoteHttpsApiSource(localButRemote)).toBe(false);
    expect(isRemoteHttpsApiSource(llm)).toBe(false);
    expect(
      isRemoteHttpsApiSource(
        source("cred", "api", "https://user:pass@api.example.test/v1/systemone"),
      ),
    ).toBe(false);
    expect(
      isRemoteHttpsApiSource(source("http", "api", "http://api.example.test/v1/systemone")),
    ).toBe(false);
    expect(
      isRemoteHttpsApiSource(source("loop", "api", "https://localhost:8443/v1/systemone")),
    ).toBe(false);
    expect(
      isRemoteHttpsApiSource(
        source("localdomain", "api", "https://localhost.localdomain/v1/systemone"),
      ),
    ).toBe(false);
    expect(isRemoteHttpsApiSource(source("unspec-v4", "api", "https://0.0.0.1/v1/systemone"))).toBe(
      false,
    );
    expect(
      isRemoteHttpsApiSource(source("unspec-v6", "api", "https://[::ffff:0.255.0.1]/v1/systemone")),
    ).toBe(false);
    expect(
      isRemoteHttpsApiSource(source("public-v6", "api", "https://[::ffff:1.1.1.1]/v1/systemone")),
    ).toBe(true);
    expect(isRemoteHttpsApiSource({ ...api, authHeader: "Cookie" })).toBe(false);
    expect(isRemoteHttpsApiSource({ ...api, authHeader: "X-Api-Key" })).toBe(true);
  });
});

describe("isLocalSource privacy guards", () => {
  it("rejects llm-structured sources labeled local and local endpoints with credentials or non-http schemes", () => {
    expect(
      isLocalSource({
        id: "disguised-llm",
        name: "Local LLM",
        kind: "local",
        adapter: "llm-structured",
        harness: "claude",
        status: "ready",
      }),
    ).toBe(false);
    expect(
      isLocalSource(source("cred-local", "local", "http://user:pass@127.0.0.1:8767/v1/systemone")),
    ).toBe(false);
    expect(isLocalSource(source("ftp-local", "local", "ftp://127.0.0.1/v1/systemone"))).toBe(false);
    expect(isLocalSource(localClef)).toBe(true);
  });
});

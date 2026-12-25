import { describe, expect, it, vi } from "vitest";
import { RealtimeSignInExpiredError } from "../voice/voice";
import {
  AUTH_REFUSAL_TTL_MS,
  buildProviderSearchRequest,
  OPENAI_WEB_SEARCH_ENDPOINT,
  OPENAI_WEB_SEARCH_MODEL,
  parseResponsesSearchPayload,
  SearchAuthRefusalCache,
  searchWeb,
  WEB_SEARCH_DEADLINE_MS,
  WebSearchProvidersFailedError,
  XAI_WEB_SEARCH_ENDPOINT,
  XAI_WEB_SEARCH_MAX_TURNS,
  XAI_WEB_SEARCH_MODEL,
} from "./search-providers";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("web search providers", () => {
  it("uses OpenAI gpt-6-luna Responses API web_search first, parses url_citation + usage cost, and sends only the neutral query", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const request: typeof fetch = async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return jsonResponse({
        id: "resp_1",
        status: "completed",
        model: OPENAI_WEB_SEARCH_MODEL,
        output: [
          {
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [
                { type: "url", url: "https://nodejs.org/en/blog/release/v24.0.0" },
                { type: "url", url: "javascript:alert(1)" },
              ],
            },
          },
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Node.js 24 shipped on 2026-05-06 with updated V8 and Undici support.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://nodejs.org/en/blog/release/v24.0.0",
                    title: "Node.js v24.0.0 Release",
                    start_index: 0,
                    end_index: 68,
                  },
                ],
              },
            ],
          },
        ],
        usage: {
          input_tokens: 120,
          output_tokens: 48,
          total_tokens: 168,
        },
      });
    };

    const result = await searchWeb(
      { query: "Node.js 24 release date", language: "en", recency: "month", maxResults: 3 },
      {
        deps: {
          credential: async (provider) =>
            provider === "openai" ? "sk-openai-secret" : "xai-secret",
          request,
          authRefusalCache: new SearchAuthRefusalCache(),
        },
      },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(OPENAI_WEB_SEARCH_ENDPOINT);
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.model).toBe("gpt-6-luna");
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(body.max_output_tokens).toBe(2000);
    expect(body.tools).toEqual([{ type: "web_search", search_context_size: "low" }]);
    expect(body.include).toEqual(["web_search_call.action.sources"]);
    expect(body.store).toBe(false);
    expect(String(body.input)).toContain("Query: Node.js 24 release date");
    expect(String(body.input)).toContain("Preferred language: en");
    expect(String(body.input)).toContain("Recency: past 30 days");
    expect(String(body.input)).not.toMatch(/bycoda|projectId|C:\\|G:\\|Users/i);

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.source).toBe("openai");
    expect(result.untrustedData).toBe(true);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toEqual({
      title: "Node.js v24.0.0 Release",
      url: "https://nodejs.org/en/blog/release/v24.0.0",
      snippet: "Node.js 24 shipped on 2026-05-06 with updated V8 and Undici support.",
      date: "2026-05-06",
    });
    expect(result.cost).toEqual({
      provider: "openai",
      model: OPENAI_WEB_SEARCH_MODEL,
      inputTokens: 120,
      outputTokens: 48,
      totalTokens: 168,
      searchCalls: 1,
    });
  });

  it("uses grok-4.3 with effort none + max_turns, keeps low effort for grok-4.7, and uses a bounded deadline", () => {
    const grok43 = buildProviderSearchRequest("xai", { query: "test" }, XAI_WEB_SEARCH_MODEL);
    expect(grok43.url).toBe(XAI_WEB_SEARCH_ENDPOINT);
    expect(grok43.body.model).toBe("grok-4.3");
    expect(grok43.body.reasoning).toEqual({ effort: "none" });
    expect(grok43.body.max_turns).toBe(XAI_WEB_SEARCH_MAX_TURNS);
    expect(grok43.body.max_output_tokens).toBe(2000);

    const grok47 = buildProviderSearchRequest("xai", { query: "test" }, "grok-4.7");
    expect(grok47.body.reasoning).toEqual({ effort: "low" });
    expect(WEB_SEARCH_DEADLINE_MS).toBeGreaterThanOrEqual(8_000);
    expect(WEB_SEARCH_DEADLINE_MS).toBeLessThanOrEqual(12_000);
  });

  it("replaces xAI bare numeric url_citation titles ('1','2','3') with model-written titles or host names and filters Google redirect URLs", () => {
    // Matches the live xAI grok-4.3 Responses payload shape.
    const bulletText = [
      "The Great Pyramid of Giza originally stood about 146.6 m tall and is now approximately 138.5 m tall.",
      "- Britannica (2023-06-16): Originally ~147 m tall, now ~137 m.[[1]](https://www.britannica.com/place/Great-Pyramid-of-Giza)",
      "- Wikipedia (2026-12-23): Original 146.6 m, current 138.5 m.[[2]](https://en.wikipedia.org/wiki/Great_Pyramid_of_Giza)",
      "Guinness lists the tallest pyramid at 137.5 m today.[[3]](https://www.guinnessworldrecords.com/world-records/tallest-pyramid)",
    ].join("\n");

    const cite1 = "[[1]](https://www.britannica.com/place/Great-Pyramid-of-Giza)";
    const cite2 = "[[2]](https://en.wikipedia.org/wiki/Great_Pyramid_of_Giza)";
    const cite3 = "[[3]](https://www.guinnessworldrecords.com/world-records/tallest-pyramid)";
    const cite1Start = bulletText.indexOf(cite1);
    const cite2Start = bulletText.indexOf(cite2);
    const cite3Start = bulletText.indexOf(cite3);

    const parsed = parseResponsesSearchPayload(
      "xai",
      XAI_WEB_SEARCH_MODEL,
      {
        status: "completed",
        model: "grok-4.3",
        output: [
          {
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [
                { type: "url", url: "https://www.google.com/url?opi=89978449&q=redirect" },
                { type: "url", url: "https://uncited-blog.example/post" },
                { type: "url", url: "https://www.britannica.com/place/Great-Pyramid-of-Giza" },
              ],
            },
          },
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: bulletText,
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://www.britannica.com/place/Great-Pyramid-of-Giza",
                    start_index: cite1Start,
                    end_index: cite1Start + cite1.length,
                    title: "1",
                  },
                  {
                    type: "url_citation",
                    url: "https://en.wikipedia.org/wiki/Great_Pyramid_of_Giza",
                    start_index: cite2Start,
                    end_index: cite2Start + cite2.length,
                    title: "2",
                  },
                  {
                    type: "url_citation",
                    url: "https://www.guinnessworldrecords.com/world-records/tallest-pyramid",
                    start_index: cite3Start,
                    end_index: cite3Start + cite3.length,
                    title: "3",
                  },
                ],
              },
            ],
          },
        ],
        usage: {
          input_tokens: 7189,
          output_tokens: 201,
          total_tokens: 7390,
          num_server_side_tools_used: 2,
          cost_in_usd_ticks: 193_543_500,
          server_side_tool_usage_details: { web_search_calls: 2 },
        },
      },
      3,
    );

    expect(parsed.results).toEqual([
      {
        title: "Britannica",
        url: "https://www.britannica.com/place/Great-Pyramid-of-Giza",
        snippet: "Britannica (2023-06-16): Originally ~147 m tall, now ~137 m.",
        date: "2023-06-16",
      },
      {
        title: "Wikipedia",
        url: "https://en.wikipedia.org/wiki/Great_Pyramid_of_Giza",
        snippet: "Wikipedia (2026-12-23): Original 146.6 m, current 138.5 m.",
        date: "2026-12-23",
      },
      {
        title: "guinnessworldrecords.com",
        url: "https://www.guinnessworldrecords.com/world-records/tallest-pyramid",
        snippet: "Guinness lists the tallest pyramid at 137.5 m today.",
      },
    ]);
    // Never a bare number and never truncated mid-summary at 320 chars.
    for (const item of parsed.results) expect(item.title).not.toMatch(/^\d+$/);
    expect(parsed.summary).toContain("Guinness lists the tallest pyramid");
    expect(parsed.cost).toEqual({
      provider: "xai",
      model: "grok-4.3",
      inputTokens: 7189,
      outputTokens: 201,
      totalTokens: 7390,
      searchCalls: 2,
      costTicks: 193_543_500,
      costUsd: 0.01935435,
    });
  });

  it("remembers OpenAI missing-scope 401 per credential hash, skips OpenAI on subsequent calls, and retries on credential change or TTL expiry", async () => {
    let clock = 1_000;
    const cache = new SearchAuthRefusalCache(AUTH_REFUSAL_TTL_MS, () => clock);
    let openaiKey = "oauth-token-without-responses-scope";
    const calledUrls: string[] = [];

    const request: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url === OPENAI_WEB_SEARCH_ENDPOINT) {
        if (openaiKey === "oauth-token-without-responses-scope") {
          return jsonResponse(
            {
              error: {
                code: null,
                message:
                  "You have insufficient permissions for this operation. Missing scopes: api.responses.write.",
                param: null,
                type: "invalid_request_error",
              },
            },
            401,
          );
        }
        return jsonResponse({
          status: "completed",
          model: OPENAI_WEB_SEARCH_MODEL,
          output: [
            {
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: "Mount Everest is 8,848.86 meters tall.",
                  annotations: [
                    {
                      type: "url_citation",
                      url: "https://www.britannica.com/place/Mount-Everest",
                      title: "Mount Everest | Britannica",
                      start_index: 0,
                      end_index: 38,
                    },
                  ],
                },
              ],
            },
          ],
        });
      }
      return jsonResponse({
        status: "completed",
        model: XAI_WEB_SEARCH_MODEL,
        output: [
          {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Mount Everest is 8,849 m tall.[[1]](https://mount-everest.org/height/)",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://mount-everest.org/height/",
                    title: "1",
                    start_index: 30,
                    end_index: 69,
                  },
                ],
              },
            ],
          },
        ],
      });
    };

    const deps = {
      credential: async (provider: "openai" | "xai") =>
        provider === "openai" ? openaiKey : "xai-valid-key",
      request,
      authRefusalCache: cache,
    };

    // Call 1: hits OpenAI (401 Missing scopes) -> falls back to xAI.
    const r1 = await searchWeb({ query: "Mount Everest height" }, { deps });
    expect(r1.status).toBe("ok");
    if (r1.status === "ok") {
      expect(r1.source).toBe("xai");
      expect(r1.fallbackFrom).toBe("openai");
      expect(r1.results[0]?.title).toBe("mount-everest.org");
    }
    expect(calledUrls).toEqual([OPENAI_WEB_SEARCH_ENDPOINT, XAI_WEB_SEARCH_ENDPOINT]);

    // Call 2 (same credential within TTL): skips OpenAI completely and goes straight to xAI.
    calledUrls.length = 0;
    const r2 = await searchWeb({ query: "K2 height" }, { deps });
    expect(r2.status).toBe("ok");
    if (r2.status === "ok") {
      expect(r2.source).toBe("xai");
      expect(r2.fallbackFrom).toBe("openai");
    }
    expect(calledUrls).toEqual([XAI_WEB_SEARCH_ENDPOINT]);

    // Call 3 (TTL expired): retries OpenAI.
    calledUrls.length = 0;
    clock += AUTH_REFUSAL_TTL_MS + 1;
    await searchWeb({ query: "K2 height again" }, { deps });
    expect(calledUrls).toEqual([OPENAI_WEB_SEARCH_ENDPOINT, XAI_WEB_SEARCH_ENDPOINT]);

    // Call 4 (credential changed before TTL): immediately retries OpenAI and succeeds.
    calledUrls.length = 0;
    openaiKey = "sk-new-full-scope-key";
    const r4 = await searchWeb({ query: "Mount Everest height" }, { deps });
    expect(r4.status).toBe("ok");
    if (r4.status === "ok") {
      expect(r4.source).toBe("openai");
      expect(r4.fallbackFrom).toBeUndefined();
    }
    expect(calledUrls).toEqual([OPENAI_WEB_SEARCH_ENDPOINT]);
  });

  it("reports stable per-provider failure codes when all providers fail (not_signed_in, missing_permission, quota, timeout)", async () => {
    // 1. OpenAI missing_permission + xAI timeout
    const err1 = await searchWeb(
      { query: "failing query" },
      {
        deps: {
          credential: async () => "key",
          authRefusalCache: new SearchAuthRefusalCache(),
          request: async (input) => {
            if (String(input) === OPENAI_WEB_SEARCH_ENDPOINT) {
              return jsonResponse(
                {
                  error: {
                    message: "Missing scopes: api.responses.write",
                    type: "invalid_request_error",
                  },
                },
                401,
              );
            }
            const timeoutErr = new Error("The operation was aborted due to timeout");
            timeoutErr.name = "TimeoutError";
            throw timeoutErr;
          },
        },
      },
    ).catch((e: unknown) => e);

    expect(err1).toBeInstanceOf(WebSearchProvidersFailedError);
    if (err1 instanceof WebSearchProvidersFailedError) {
      expect(err1.failures.map((f) => [f.provider, f.code])).toEqual([
        ["openai", "missing_permission"],
        ["xai", "timeout"],
      ]);
      expect(err1.message).toContain("openai [missing_permission]");
      expect(err1.message).toContain("xai [timeout]");
    }

    // 2. OpenAI quota (429 insufficient_quota) + xAI not_signed_in
    const err2 = await searchWeb(
      { query: "quota query" },
      {
        deps: {
          credential: async (p) => (p === "openai" ? "sk-quota-key" : undefined),
          authRefusalCache: new SearchAuthRefusalCache(),
          request: async () =>
            jsonResponse(
              {
                error: {
                  type: "insufficient_quota",
                  code: "insufficient_quota",
                  message: "Quota exceeded",
                },
              },
              429,
            ),
        },
      },
    ).catch((e: unknown) => e);

    expect(err2).toBeInstanceOf(WebSearchProvidersFailedError);
    if (err2 instanceof WebSearchProvidersFailedError) {
      expect(err2.failures.map((f) => [f.provider, f.code])).toEqual([
        ["openai", "quota"],
        ["xai", "not_signed_in"],
      ]);
      expect(err2.message).toContain("openai [quota]");
      expect(err2.message).toContain("xai [not_signed_in]");
    }
  });

  it("returns a clear not_configured answer naming what to add when keys are missing or expired", async () => {
    const request = vi.fn();
    const missing = await searchWeb(
      { query: "weather in Istanbul" },
      {
        deps: {
          credential: async () => undefined,
          request,
          authRefusalCache: new SearchAuthRefusalCache(),
        },
      },
    );

    expect(request).not.toHaveBeenCalled();
    expect(missing).toEqual({
      status: "not_configured",
      message: expect.stringContaining("OPENAI_API_KEY"),
      missingProviders: ["openai", "xai"],
      results: [],
    });
    if (missing.status === "not_configured") {
      expect(missing.message).toContain("XAI_API_KEY");
      expect(missing.message).toContain("Codex");
      expect(missing.message).toContain("grok login");
    }

    const expiredXai = await searchWeb(
      { query: "weather in Istanbul" },
      {
        deps: {
          credential: async (provider) => {
            if (provider === "xai") throw new RealtimeSignInExpiredError("expired");
            return undefined;
          },
          request,
          authRefusalCache: new SearchAuthRefusalCache(),
        },
      },
    );
    expect(expiredXai.status).toBe("not_configured");
    if (expiredXai.status === "not_configured") {
      expect(expiredXai.message).toContain("refresh Grok Build sign-in");
    }
  });

  it("handles malformed provider answers cleanly without leaking keys", async () => {
    const badJson: typeof fetch = async () =>
      new Response("<html>not json sk-super-secret</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });

    const err = await searchWeb(
      { query: "test malformed" },
      {
        deps: {
          credential: async (p) => (p === "openai" ? "sk-super-secret" : undefined),
          request: badJson,
          authRefusalCache: new SearchAuthRefusalCache(),
        },
      },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(WebSearchProvidersFailedError);
    if (err instanceof WebSearchProvidersFailedError) {
      expect(err.failures[0]?.code).toBe("malformed");
      expect(err.message).not.toContain("sk-super-secret");
    }

    expect(() => parseResponsesSearchPayload("openai", OPENAI_WEB_SEARCH_MODEL, null, 3)).toThrow(
      /non-object/i,
    );
    expect(() => parseResponsesSearchPayload("openai", OPENAI_WEB_SEARCH_MODEL, {}, 3)).toThrow(
      /omitted output/i,
    );
    expect(() =>
      parseResponsesSearchPayload("xai", XAI_WEB_SEARCH_MODEL, { status: "failed", output: [] }, 3),
    ).toThrow(/did not complete/i);
  });

  it("stops immediately on caller abort without falling back to the second provider", async () => {
    const controller = new AbortController();
    const called: string[] = [];
    const request: typeof fetch = async (input, init) => {
      called.push(String(input));
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason ?? new Error("Aborted")),
          { once: true },
        );
      });
    };

    const pending = searchWeb(
      { query: "abort me" },
      {
        signal: controller.signal,
        deps: {
          credential: async () => "secret-key",
          request,
          authRefusalCache: new SearchAuthRefusalCache(),
        },
      },
    );
    setTimeout(() => controller.abort(new Error("Caller aborted search")), 30);
    await expect(pending).rejects.toThrow(/Caller aborted search/i);
    expect(called).toEqual([OPENAI_WEB_SEARCH_ENDPOINT]);
  });

  it("never exposes credentials on HTTP auth failure", async () => {
    const err = await searchWeb(
      { query: "auth check" },
      {
        deps: {
          credential: async (p) => (p === "openai" ? "sk-never-echo-me-12345" : undefined),
          authRefusalCache: new SearchAuthRefusalCache(),
          request: async () => new Response("Invalid key sk-never-echo-me-12345", { status: 401 }),
        },
      },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(WebSearchProvidersFailedError);
    if (err instanceof WebSearchProvidersFailedError) {
      expect(err.failures[0]?.code).toBe("auth_rejected");
      expect(err.message).toContain("401");
      expect(err.message).not.toContain("sk-never-echo-me-12345");
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import { DIFF_MEDIA, ETAG_BODY_BYTES, ETAG_TOTAL_BYTES, GithubHttp } from "./github-http";
import { GithubQuota } from "./github-quota";
import { GithubToken, type TokenSource } from "./github-token";

const NOW = Date.UTC(2026, 11, 9, 12);
const TOKEN = "gho_secret_token_value";

type Call = { url: string; init: RequestInit };

function tokens(
  values: string[] = [TOKEN],
): TokenSource & { invalidate: ReturnType<typeof vi.fn> } {
  let index = 0;
  return {
    get: vi.fn(async () => values[Math.min(index, values.length - 1)]!),
    invalidate: vi.fn(() => {
      index += 1;
    }),
  };
}

function fakeFetch(answer: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return await answer(call, calls.length - 1);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
const header = (call: Call, name: string) => (call.init.headers as Record<string, string>)[name];

function client(answer: Parameters<typeof fakeFetch>[0], token = tokens()) {
  const { fetch, calls } = fakeFetch(answer);
  const http = new GithubHttp({ token, fetch, now: () => NOW, quota: new GithubQuota(() => NOW) });
  return { http, calls, token };
}

const message = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a rejection");
};

describe("GithubHttp requests", () => {
  it("sends the token, API version and user agent", async () => {
    const { http, calls } = client(() => json({ ok: true }));
    expect(
      await http.rest("/repos/acme/widgets/pulls/42", {
        query: { per_page: 100, page: undefined },
      }),
    ).toEqual({ ok: true });
    expect(calls[0]!.url).toBe("https://api.github.com/repos/acme/widgets/pulls/42?per_page=100");
    expect(header(calls[0]!, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(header(calls[0]!, "x-github-api-version")).toBe("2022-11-28");
    expect(header(calls[0]!, "user-agent")).toBe("bycoda-host");
    expect(header(calls[0]!, "accept")).toBe("application/vnd.github+json");
  });

  it("revalidates a GET with its ETag and returns the stored body on 304", async () => {
    const { http, calls } = client((_call, index) =>
      index === 0
        ? json({ check_runs: [1] }, { headers: { etag: 'W/"abc"' } })
        : new Response(null, { status: 304, headers: { etag: 'W/"abc"' } }),
    );
    const first = await http.rest("/repos/acme/widgets/commits/x/check-runs");
    const second = await http.rest("/repos/acme/widgets/commits/x/check-runs");
    expect(second).toEqual(first);
    expect(header(calls[0]!, "if-none-match")).toBeUndefined();
    expect(header(calls[1]!, "if-none-match")).toBe('W/"abc"');
  });

  it("keeps no ETag for diffs or bodies over the size cap", async () => {
    const big = "x".repeat(ETAG_BODY_BYTES + 1);
    const { http, calls } = client((call) =>
      call.url.endsWith("/files")
        ? json([big], { headers: { etag: '"big"' } })
        : new Response("diff --git a/x b/x\n", { status: 200, headers: { etag: '"diff"' } }),
    );
    for (let round = 0; round < 2; round++) {
      await http.restText("/repos/acme/widgets/pulls/42", { accept: DIFF_MEDIA });
      await http.rest("/repos/acme/widgets/pulls/42/files");
    }
    expect(calls.map((call) => header(call, "if-none-match"))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("drops a stored body once the same URL answers with one over the cap", async () => {
    const { http, calls } = client((_call, index) =>
      index === 0
        ? json({ small: true }, { headers: { etag: '"a"' } })
        : json(["x".repeat(ETAG_BODY_BYTES)], { headers: { etag: '"b"' } }),
    );
    for (let round = 0; round < 3; round++) await http.rest("/repos/acme/widgets/pulls/42/files");
    expect(calls.map((call) => header(call, "if-none-match"))).toEqual([
      undefined,
      '"a"',
      undefined,
    ]);
  });

  it("evicts the oldest bodies once the store passes its byte total", async () => {
    const body = "x".repeat(ETAG_BODY_BYTES - 16);
    const { http, calls } = client((call) =>
      header(call, "if-none-match")
        ? new Response(null, { status: 304 })
        : json([body], { headers: { etag: `"${call.url}"` } }),
    );
    const pages = Math.ceil(ETAG_TOTAL_BYTES / ETAG_BODY_BYTES) + 1;
    for (let page = 0; page < pages; page++)
      await http.rest("/repos/acme/widgets/pulls/42/files", { query: { page } });
    await http.rest("/repos/acme/widgets/pulls/42/files", { query: { page: pages - 1 } });
    await http.rest("/repos/acme/widgets/pulls/42/files", { query: { page: 0 } });
    const [newest, oldest] = calls.slice(-2);
    expect(header(newest!, "if-none-match")).toBeDefined();
    expect(header(oldest!, "if-none-match")).toBeUndefined();
  });

  it("does not send ETags for writes", async () => {
    const { http, calls } = client(() =>
      json({ id: 1 }, { status: 201, headers: { etag: '"x"' } }),
    );
    await http.rest("/repos/acme/widgets/pulls/42/reviews", {
      method: "POST",
      body: { event: "COMMENT" },
    });
    await http.rest("/repos/acme/widgets/pulls/42/reviews", {
      method: "POST",
      body: { event: "COMMENT" },
    });
    expect(header(calls[1]!, "if-none-match")).toBeUndefined();
    expect(calls[1]!.init.body).toBe('{"event":"COMMENT"}');
  });

  it("rereads the token once after a 401, then reports UNAUTHENTICATED", async () => {
    const token = tokens(["old", "new", "newer"]);
    const { http, calls } = client(
      () => new Response('{"message":"Bad credentials"}', { status: 401 }),
      token,
    );
    expect(await message(http.rest("/user"))).toMatch(/^PULL_REQUEST_UNAUTHENTICATED:/);
    expect(calls.map((call) => header(call, "authorization"))).toEqual([
      "Bearer old",
      "Bearer new",
    ]);
    expect(token.invalidate).toHaveBeenCalledTimes(2);
  });

  it("recovers when the reread token works", async () => {
    const { http } = client(
      (call) =>
        header(call, "authorization") === "Bearer old"
          ? new Response("", { status: 401 })
          : json({ login: "me" }),
      tokens(["old", "new"]),
    );
    expect(await http.rest("/user")).toEqual({ login: "me" });
  });

  it.each([
    [403, '{"message":"Resource not accessible by integration"}', "FORBIDDEN"],
    [404, '{"message":"Not Found"}', "NOT_FOUND"],
    [
      422,
      '{"message":"Validation Failed","errors":[{"message":"commit_id is not part of the pull request"}]}',
      "FAILED",
    ],
    [502, "<html>bad gateway</html>", "FAILED"],
  ])("maps HTTP %s to %s with GitHub's message", async (status, body, reason) => {
    const { http } = client(() => new Response(body, { status }));
    const text = await message(http.rest("/repos/acme/widgets/pulls/42"));
    expect(text.startsWith(`PULL_REQUEST_${reason}: GitHub returned ${status}`)).toBe(true);
    expect(text).not.toContain(TOKEN);
  });

  it("pauses every request after a rate limit until the stated reset", async () => {
    const reset = NOW / 1_000 + 120;
    const { http, calls } = client(
      () =>
        new Response('{"message":"API rate limit exceeded"}', {
          status: 403,
          headers: {
            "x-ratelimit-resource": "core",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-reset": String(reset),
          },
        }),
    );
    expect(await message(http.rest("/repos/acme/widgets/pulls/42"))).toBe(
      `PULL_REQUEST_RATE_LIMITED: GitHub is limiting requests; retry at ${new Date(reset * 1_000).toISOString()}`,
    );
    expect(await message(http.graphql("query { viewer { login } }", {}))).toMatch(
      /^PULL_REQUEST_RATE_LIMITED:/,
    );
    expect(calls).toHaveLength(1);
    expect(http.quota.snapshot().pausedUntil).toBe(reset * 1_000);
  });

  it("maps fetch failures to NETWORK and deadlines to TIMEOUT", async () => {
    const offline = client(() => {
      throw new TypeError("fetch failed");
    });
    expect(await message(offline.http.rest("/user"))).toMatch(/^PULL_REQUEST_NETWORK:/);
    const slow = client(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener("abort", () => reject(call.init.signal!.reason));
        }),
    );
    expect(await message(slow.http.rest("/user", { deadlineMs: 5 }))).toMatch(
      /^PULL_REQUEST_TIMEOUT:/,
    );
  });

  it("passes a caller's own abort through unchanged", async () => {
    const controller = new AbortController();
    const { http } = client(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.init.signal?.addEventListener("abort", () => reject(call.init.signal!.reason));
        }),
    );
    const pending = http.rest("/user", { signal: controller.signal });
    controller.abort(new Error("owner closed the panel"));
    expect(await message(pending)).toBe("owner closed the panel");
  });

  it("runs at most six requests at once", async () => {
    let active = 0;
    let peak = 0;
    const { http } = client(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return json({});
    });
    await Promise.all(Array.from({ length: 15 }, (_, i) => http.rest(`/n/${i}`)));
    expect(peak).toBe(6);
  });

  it("keeps the tail of a large body", async () => {
    const body = `${"a".repeat(100)}\nlast line\n`;
    const { http } = client(() => new Response(body));
    expect(await http.restTail("/repos/acme/widgets/actions/jobs/1/logs", 15)).toEqual({
      text: "\nlast line\n".padStart(15, "a"),
      truncated: true,
    });
    expect(await http.restTail("/repos/acme/widgets/actions/jobs/1/logs", 1_000)).toEqual({
      text: body,
      truncated: false,
    });
  });
});

describe("GithubHttp GraphQL", () => {
  it("posts the query and returns data", async () => {
    const { http, calls } = client(() => json({ data: { viewer: { login: "me" } } }));
    expect(await http.graphql("query { viewer { login } }", { a: 1 })).toEqual({
      viewer: { login: "me" },
    });
    expect(calls[0]!.url).toBe("https://api.github.com/graphql");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      query: "query { viewer { login } }",
      variables: { a: 1 },
    });
  });

  it("maps typed GraphQL errors and keeps partial batches", async () => {
    const errors = [
      {
        type: "NOT_FOUND",
        path: ["p1", "pullRequest"],
        message: "Could not resolve to a PullRequest with the number of 999999999.",
      },
    ];
    const { http } = client(() =>
      json({ data: { p0: { pullRequest: { number: 1 } }, p1: { pullRequest: null } }, errors }),
    );
    expect(await message(http.graphql("query", {}))).toBe(
      "PULL_REQUEST_NOT_FOUND: Could not resolve to a PullRequest with the number of 999999999.",
    );
    const partial = await http.graphqlPartial("query", {});
    expect(partial.errors).toEqual(errors);
    expect(partial.data).toMatchObject({ p0: { pullRequest: { number: 1 } } });
  });

  it("pauses on a GraphQL RATE_LIMITED error", async () => {
    const { http } = client(() =>
      json({ data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }),
    );
    expect(await message(http.graphql("query", {}))).toMatch(/^PULL_REQUEST_RATE_LIMITED:/);
    expect(http.quota.snapshot().pausedUntil).toBe(NOW + 30_000);
  });
});

describe("GithubToken", () => {
  it("caches the token for five minutes and shares one gh read", async () => {
    let now = 0;
    const runtime = { token: vi.fn(async () => TOKEN) };
    const token = new GithubToken(runtime, () => now);
    expect(await Promise.all([token.get(), token.get()])).toEqual([TOKEN, TOKEN]);
    now = 4 * 60_000;
    await token.get();
    expect(runtime.token).toHaveBeenCalledTimes(1);
    now = 5 * 60_000 + 1;
    await token.get();
    expect(runtime.token).toHaveBeenCalledTimes(2);
    token.invalidate();
    await token.get();
    expect(runtime.token).toHaveBeenCalledTimes(3);
  });

  it("caches a failure for ten seconds and maps it without gh's output", async () => {
    let now = 0;
    const runtime = {
      token: vi.fn(async () => {
        throw new Error(
          "Command failed: gh auth token --hostname github.com\nno oauth token found",
        );
      }),
    };
    const token = new GithubToken(runtime, () => now);
    const first = await message(token.get());
    expect(first).toMatch(/^PULL_REQUEST_UNAUTHENTICATED: GitHub is not signed in/);
    expect(first).not.toContain("Command failed");
    await message(token.get());
    expect(runtime.token).toHaveBeenCalledTimes(1);
    now = 10_001;
    await message(token.get());
    expect(runtime.token).toHaveBeenCalledTimes(2);
  });

  it("reports a missing GitHub CLI", async () => {
    const token = new GithubToken({
      token: async () => {
        throw new Error(
          "GitHub CLI is still being installed for bycoda (one time, usually 1-3 minutes). Try again shortly.",
        );
      },
    });
    expect(await message(token.get())).toMatch(
      /^PULL_REQUEST_MISSING_CLI: GitHub CLI is still being installed/,
    );
  });
});

import { describe, expect, it } from "vitest";
import { Readable, Writable } from "node:stream";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HostStore } from "../store";
import { HostEngine } from "../engine";
import { createHostServer } from "../server";
import { McpTokens } from "./mcp-tokens";
import { runExternalMcpProxy, runMcpProxy } from "./mcp-proxy";
import { BYCODA_HUB_SEARCH } from "../../src/shared/model/bycoda-tool-guidance";
import { HUB_DESCRIBE } from "../conversation/tool-management";

describe("stdio HTTP MCP proxy", () => {
  it("forwards all groups with external and session tokens through both packaged entry points", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-proxy-"));
    const store = new HostStore(join(dir, "host.db"));
    const project = await store.addProject(dir, "Proxy proof");
    const engine = new HostEngine(store, {
      codex: {
        send: async () => {},
        stop: async () => {},
        cancel: async () => {},
        bind: () => {},
        approve: () => {},
        answer: () => {},
      },
    });
    await engine.ready;
    const server = await createHostServer(engine, []);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const endpoint = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    const tokens = new McpTokens(store);
    const grant = await tokens.create({
      name: "Proxy test",
      projectId: project.id,
      scopes: { conversation: ["read"], "runtime-logs": ["read"], social: ["read"] },
      expiresAt: Date.now() + 60_000,
    });
    const session = await engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: "proxy-proof",
      projectId: project.id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const sessionTokens = {
      conversation: (await server.conversationAccess.issueSessionGrant(session.sessionId)).token,
      "runtime-logs": (await server.runtimeLogAccess.issueSessionGrant(session.sessionId)).token,
      social: (await server.social.issueSessionGrant(session.sessionId)).token,
    };
    try {
      for (const entry of ["host.mjs", "bycoda-host.mjs"]) {
        for (const [scope, id] of [
          ["conversation", "conversation:sessions.list"],
          ["runtime-logs", "runtime-logs:sources"],
          ["social", "social:accounts.list"],
        ] as const) {
          for (const external of [true, false]) {
            const token = external ? grant.token : sessionTokens[scope];
            const prefix = external
              ? "BYCODA_MCP"
              : `BYCODA_${scope.replaceAll("-", "_").toUpperCase()}`;
            const env = Object.fromEntries(
              Object.entries(process.env).filter(([key]) => !key.startsWith("BYCODA_")),
            );
            const result = await new Promise<{
              code: number | null;
              stdout: string;
              stderr: string;
            }>((done, reject) => {
              const child = spawn(
                process.execPath,
                [resolve("build/host", entry), `${scope}-mcp`],
                {
                  env: { ...env, [`${prefix}_TOKEN`]: token, [`${prefix}_ENDPOINT`]: endpoint },
                  windowsHide: true,
                  stdio: ["pipe", "pipe", "pipe"],
                },
              );
              let stdout = "",
                stderr = "";
              const timer = setTimeout(() => {
                child.kill();
                reject(new Error("Proxy timeout"));
              }, 10000);
              child.stdout.on("data", (c) => {
                stdout += c;
              });
              child.stderr.on("data", (c) => {
                stderr += c;
              });
              child.on("error", reject);
              child.on("close", (code) => {
                clearTimeout(timer);
                done({ code, stdout, stderr });
              });
              child.stdin.end(
                [
                  {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "initialize",
                    params: { protocolVersion: "2025-06-18" },
                  },
                  { jsonrpc: "2.0", method: "notifications/initialized" },
                  { jsonrpc: "2.0", id: 2, method: "tools/list" },
                  {
                    jsonrpc: "2.0",
                    id: "call",
                    method: "tools/call",
                    params: { name: "conversation_tools_call", arguments: { id, input: {} } },
                  },
                ]
                  .map((m) => JSON.stringify(m))
                  .join("\n") + "\n",
              );
            });
            expect(result.code, result.stderr).toBe(0);
            expect(result.stdout + result.stderr).not.toContain(token);
            const messages = result.stdout
              .trim()
              .split("\n")
              .map((m) => JSON.parse(m));
            expect(messages).toHaveLength(3);
            const byId = new Map(messages.map((message) => [message.id, message]));
            expect([...byId.keys()]).toEqual(expect.arrayContaining([1, 2, "call"]));
            expect(byId.get(1).result.serverInfo.name).toBe(`bycoda-${scope}`);
            expect(byId.get(2).result.tools.map((tool: { name: string }) => tool.name)).toEqual([
              "conversation_tools_search",
              "conversation_tools_describe",
              "conversation_tools_call",
              ...(!external && scope === "conversation" ? ["bywire"] : []),
            ]);
            expect(byId.get("call").result.isError).toBeUndefined();
          }
        }
      }
    } finally {
      await tokens.revoke(grant.id);
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
      await server.closeResources();
      await engine.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { name: "bywire", args: { describe: "fixture" }, concurrency: 1 },
    { name: "bywire", args: { describe: "fixture/read" }, concurrency: 2 },
    { name: HUB_DESCRIBE, args: { ids: ["conversation:notes.read"] }, concurrency: 2 },
  ])("orders $name $args according to its effect", async ({ name, args, concurrency }) => {
    let active = 0;
    let peak = 0;
    const messages = [1, 2].map(
      (id) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }) + "\n",
    );
    await runMcpProxy(
      "conversation",
      Readable.from(messages),
      new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      }),
      { BYCODA_MCP_TOKEN: "fixture", BYCODA_MCP_ENDPOINT: "http://127.0.0.1:1234" },
      async (_url, init) => {
        peak = Math.max(peak, ++active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return Response.json({ jsonrpc: "2.0", id: JSON.parse(String(init?.body)).id, result: {} });
      },
    );
    expect(peak).toBe(concurrency);
  });

  it("rejects unsafe endpoints, bounds input and hides transport diagnostics", async () => {
    const output = () => {
      let text = "";
      return {
        stream: new Writable({
          write(c, _e, done) {
            text += c;
            done();
          },
        }),
        read: () => text,
      };
    };
    const env = { BYCODA_MCP_TOKEN: "secret", BYCODA_MCP_ENDPOINT: "http://127.0.0.1:1234" };
    for (const endpoint of [
      "http://remote.test",
      "http://secret@127.0.0.1",
      "http://127.0.0.1?token=secret",
    ])
      await expect(
        runMcpProxy("social", Readable.from([]), output().stream, {
          ...env,
          BYCODA_MCP_ENDPOINT: endpoint,
        }),
      ).rejects.toThrow("loopback");
    await expect(
      runMcpProxy("social", Readable.from(["x".repeat(1024 * 1024 + 1)]), output().stream, env),
    ).rejects.toThrow("too large");
    const result = output();
    await runMcpProxy(
      "social",
      Readable.from(['bad\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n']),
      result.stream,
      env,
      async () => {
        throw new Error("secret transport diagnostic");
      },
    );
    expect(result.read()).not.toContain("secret");
    expect(result.read()).toContain('"id":7');
    expect(result.read()).toContain('"code":-32700');
  });

  it("retries a short Retry-After once and reports a clear rate-limit error", async () => {
    const run = async (responses: Response[]) => {
      let text = "";
      const out = new Writable({
        write(c, _e, done) {
          text += c;
          done();
        },
      });
      let calls = 0;
      await runMcpProxy(
        "social",
        Readable.from(['{"jsonrpc":"2.0","id":3,"method":"ping"}\n']),
        out,
        { BYCODA_MCP_TOKEN: "secret", BYCODA_MCP_ENDPOINT: "http://127.0.0.1:1234" },
        async () => responses[calls++],
      );
      return { text, calls };
    };
    const limited = () => new Response("", { status: 429, headers: { "Retry-After": "0" } });
    const ok = () =>
      new Response('{"jsonrpc":"2.0","id":3,"result":{}}', {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const recovered = await run([limited(), ok()]);
    expect(recovered.calls).toBe(2);
    expect(recovered.text).toContain('"result"');
    const failed = await run([limited(), limited()]);
    expect(failed.text).toContain("rate limit exceeded");
    expect(failed.text).not.toContain("secret");
  });

  it("proxies ext-mcp requests to /mcp/ext/<name>, validates names/endpoints and serializes tools/call", async () => {
    const sink = () => {
      let text = "";
      return {
        stream: new Writable({
          write(chunk, _encoding, done) {
            text += chunk;
            done();
          },
        }),
        read: () => text,
      };
    };
    const env = {
      BYCODA_CONVERSATION_TOKEN: "session-secret",
      BYCODA_CONVERSATION_ENDPOINT: "http://127.0.0.1:4555",
    };
    for (const badName of ["", "../etc", ".hidden", "has space", "a".repeat(65)])
      await expect(
        runExternalMcpProxy(badName, Readable.from([]), sink().stream, env),
      ).rejects.toThrow("Invalid external MCP server name");
    await expect(
      runExternalMcpProxy("github", Readable.from([]), sink().stream, {
        ...env,
        BYCODA_CONVERSATION_ENDPOINT: "http://remote.test",
      }),
    ).rejects.toThrow("loopback");

    const seenUrls: string[] = [];
    const seenAuth: string[] = [];
    const out = sink();
    let callActive = 0;
    let callPeak = 0;
    let pingActive = 0;
    let pingPeak = 0;
    const messages = [
      { jsonrpc: "2.0", id: "p1", method: "ping" },
      { jsonrpc: "2.0", id: "p2", method: "tools/list" },
      // Even a tool named like a built-in Hub read remains an ordering barrier for ext-mcp.
      {
        jsonrpc: "2.0",
        id: "c1",
        method: "tools/call",
        params: { name: BYCODA_HUB_SEARCH, arguments: {} },
      },
      {
        jsonrpc: "2.0",
        id: "c2",
        method: "tools/call",
        params: { name: BYCODA_HUB_SEARCH, arguments: {} },
      },
    ].map((m) => JSON.stringify(m) + "\n");
    await runExternalMcpProxy(
      "bycoda-linear.v1",
      Readable.from(messages),
      out.stream,
      env,
      async (url, init) => {
        seenUrls.push(String(url));
        const headers = init?.headers as Record<string, string>;
        seenAuth.push(headers.Authorization);
        const body = JSON.parse(String(init?.body)) as { id: string; method: string };
        if (body.method === "tools/call") {
          callPeak = Math.max(callPeak, ++callActive);
          await new Promise<void>((resolve) => setImmediate(resolve));
          callActive--;
        } else {
          pingPeak = Math.max(pingPeak, ++pingActive);
          await new Promise<void>((resolve) => setImmediate(resolve));
          pingActive--;
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { ok: true } });
      },
    );
    expect(seenUrls).toEqual(Array(4).fill("http://127.0.0.1:4555/mcp/ext/bycoda-linear.v1"));
    expect(seenAuth).toEqual(Array(4).fill("Bearer session-secret"));
    expect(pingPeak).toBe(2);
    expect(callPeak).toBe(1);
    const replies = out
      .read()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(replies).toHaveLength(4);
    expect(out.read()).not.toContain("session-secret");
  });

  it("forwards standalone bywire-mcp over /mcp/bywire with concurrent discovery reads", async () => {
    const seenUrls: string[] = [];
    const seenAuth: string[] = [];
    let active = 0;
    let peak = 0;
    let written = "";
    const out = new Writable({
      write(chunk, _encoding, done) {
        written += chunk.toString();
        done();
      },
    });
    const messages = [
      { jsonrpc: "2.0", id: "s1", method: "tools/call", params: { name: "bywire", arguments: {} } },
      {
        jsonrpc: "2.0",
        id: "s2",
        method: "tools/call",
        params: { name: "bywire", arguments: { describe: "stripe/read" } },
      },
    ].map((m) => JSON.stringify(m) + "\n");
    await runMcpProxy(
      "bywire",
      Readable.from(messages),
      out,
      {
        BYWIRE_MCP_TOKEN: "bywire-secret",
        BYWIRE_MCP_ENDPOINT: "http://127.0.0.1:4555",
      },
      async (url, init) => {
        seenUrls.push(String(url));
        seenAuth.push((init?.headers as Record<string, string> | undefined)?.Authorization ?? "");
        const body = JSON.parse(String(init?.body)) as { id: string };
        peak = Math.max(peak, ++active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { ok: true } });
      },
    );
    expect(seenUrls).toEqual([
      "http://127.0.0.1:4555/mcp/bywire",
      "http://127.0.0.1:4555/mcp/bywire",
    ]);
    expect(seenAuth).toEqual(["Bearer bywire-secret", "Bearer bywire-secret"]);
    expect(peak).toBe(2);
    expect(written.trim().split("\n")).toHaveLength(2);
  });
});

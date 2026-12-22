import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
export const model = "claude-sonnet-5-5";
export async function measure({ tools, invoke, instructions }, prompt, runner) {
  const calls = [],
    route = "/" + randomUUID();
  const server = createServer(async (req, res) => {
    if (req.url !== route || req.method !== "POST") return res.writeHead(405).end();
    let body = "";
    for await (const c of req) body += c;
    const { method, id, params } = JSON.parse(body);
    if (id === undefined) return res.writeHead(202).end();
    let result = {};
    if (method === "initialize")
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "bench", version: "1" },
        ...(instructions ? { instructions } : {}),
      };
    if (method === "tools/list") result = { tools };

    if (method === "tools/call") {
      const start = performance.now();
      const args = params.arguments ?? {};
      const details = {
        name: params.name,
        options: Object.keys(args),
        argumentBytes: Buffer.byteLength(JSON.stringify(args)),
        usedCode: !!args.code,
      };
      try {
        result = await invoke(params);
        calls.push({
          ...details,
          resultBytes: Buffer.byteLength(JSON.stringify(result)),
          error: !!result.isError,
          bytes: Buffer.byteLength(result.content.map((c) => c.text ?? "").join("")),
          ms: Math.round(performance.now() - start),
          ...(result.isError ? { reason: result.content[0].text.slice(0, 150) } : {}),
        });
      } catch (e) {
        result = { isError: true, content: [{ type: "text", text: String(e).slice(0, 150) }] };
        calls.push({
          ...details,
          resultBytes: Buffer.byteLength(JSON.stringify(result)),
          error: true,
          reason: result.content[0].text,
          bytes: Buffer.byteLength(result.content[0].text),
          ms: Math.round(performance.now() - start),
        });
      }
    }
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const proxyUrl = "http://127.0.0.1:" + server.address().port + route;
  if (runner) {
    try {
      return {
        ...(await runner(proxyUrl, prompt)),
        calls,
        toolHash: createHash("sha256").update(JSON.stringify(tools)).digest("hex"),
        toolBytes: Buffer.byteLength(JSON.stringify(tools)),
        responseBytes: calls.reduce((sum, c) => sum + c.bytes, 0),
      };
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }
  const isolatedCwd = mkdtempSync(join(tmpdir(), "sonnet55-"));
  const TARGET_MODEL = model,
    SHARED_PROMPT = prompt,
    claudeExe = process.env.CLAUDE_EXE || join(homedir(), ".local/bin/claude.exe");

  const flags = [
    "-p",
    "--model",
    TARGET_MODEL,
    "--effort",
    "high",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--settings",
    JSON.stringify({ disableAllHooks: true }),
    "--permission-mode",
    "dontAsk",
    "--tools",
    "",
    "--allowedTools",
    "mcp__bench",
    "--mcp-config",
    JSON.stringify({ mcpServers: { bench: { type: "http", url: proxyUrl } } }),
  ];

  const startedAt = Date.now();
  const child = spawn(claudeExe, flags, {
    windowsHide: true,
    cwd: isolatedCwd,
    timeout: 150_000,
    env: {
      ...process.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    },
  });

  let stdout = "";
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stdin.end(SHARED_PROMPT);

  let exitCode;
  try {
    exitCode = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code));
    });
  } finally {
    server.closeAllConnections();
    server.close();
    rmdirSync(isolatedCwd);
  }
  const wallMs = Date.now() - startedAt;
  const events = stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const final = events.findLast((e) => e.type === "result");
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const usage = final?.modelUsage?.[model];
  // A request can emit multiple assistant blocks. Keep only numeric usage for
  // the first request, before any tool response can affect the input.
  const first = events.find((e) => e.type === "assistant" && e.message?.usage)?.message.usage;
  const firstCounts = [
    first?.input_tokens,
    first?.cache_creation_input_tokens,
    first?.cache_read_input_tokens,
  ];
  let answer;
  try {
    answer = JSON.parse(
      final.result
        .trim()
        .replace(/^\x60{3}(json)?|\x60{3}$/gi, "")
        .trim(),
    );
  } catch {}
  return {
    answer,
    ...(answer === undefined && final?.result ? { answerText: final.result.slice(0, 500) } : {}),
    ...(final?.is_error && !usage
      ? {
          providerError: /hit your .*limit/i.test(final.result)
            ? "Provider quota exhausted"
            : "Provider returned no usage",
        }
      : {}),
    cliVersion: init?.claude_code_version,
    ...(Array.isArray(init?.tools)
      ? { listedTools: init.tools.filter((name) => name.startsWith("mcp__bench__")).length }
      : {}),
    usage,
    ...(firstCounts.every(Number.isSafeInteger)
      ? { firstInput: firstCounts.reduce((sum, n) => sum + n, 0) }
      : {}),
    wallMs,
    apiMs: final?.duration_api_ms,
    toolHash: createHash("sha256").update(JSON.stringify(tools)).digest("hex"),
    calls,
    exitCode,
    turns: final?.num_turns,
    toolBytes: Buffer.byteLength(JSON.stringify(tools)),
    responseBytes: calls.reduce((sum, c) => sum + (c.bytes ?? 0), 0),
  };
}

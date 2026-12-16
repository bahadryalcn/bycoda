import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
export const terra = "gpt-6.1-terra";
let version;
export async function runTerra(url, prompt) {
  const exe = process.env.CODEX_EXE || "codex";
  version ??= execFileSync(exe, ["--version"], { windowsHide: true, encoding: "utf8" }).trim();
  const cwd = mkdtempSync(join(tmpdir(), "byfuse-terra-"));
  try {
    const start = Date.now();
    const child = spawn(
      exe,
      [
        "exec",
        "--ignore-user-config",
        "--ignore-rules",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--json",
        "-m",
        terra,
        "-c",
        'model_reasoning_effort="high"',
        "-c",
        "features.shell_tool=false",
        "-c",
        "mcp_servers.bench.url=" + JSON.stringify(url),
        "-c",
        "mcp_servers.bench.required=true",
        "-c",
        'mcp_servers.bench.default_tools_approval_mode="approve"',
        "-c",
        'approval_policy="never"',
        "-",
      ],
      { cwd, windowsHide: true, timeout: 150000 },
    );
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (x) => (out += x));
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const events = out
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((x) => JSON.parse(x));
    const usage = events.findLast((e) => e.type === "turn.completed")?.usage;
    let answer;
    try {
      answer = JSON.parse(events.findLast((e) => e.item?.type === "agent_message").item.text);
    } catch {}
    const items = events.filter((e) => e.type === "item.completed").map((e) => e.item);
    return {
      exitCode,
      answer,
      rerouted: events.some((e) => e.type.includes("rerout") || (e.model && e.model !== terra)),
      wallMs: Date.now() - start,
      cliVersion: version,
      usage: usage && {
        inputTokens: usage.input_tokens - usage.cached_input_tokens,
        cacheReadInputTokens: usage.cached_input_tokens,
        outputTokens: usage.output_tokens,
        cacheCreationInputTokens: usage.cache_write_input_tokens ?? 0,
        reasoningTokens: usage.reasoning_output_tokens,
        requestedModel: terra,
      },
      observedItems: items.map((item) => item.type),
      // Keep only the known event category. No invocation arguments or model text.
      auxiliaryTools: items
        .filter((item) => item.type === "tool_call")
        .map((item) => (item.tool === "exec" ? "exec" : "other")),
    };
  } finally {
    rmdirSync(cwd);
  }
}

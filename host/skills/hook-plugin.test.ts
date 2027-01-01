import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { prepareHookPlugin } from "./hook-plugin";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A stand-in for the Host's command line that refuses a browser launch and names the folder. */
const HOST = `let text = "";
process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
  const { tool_input, cwd } = JSON.parse(text);
  if (process.argv.slice(2).join(" ") !== "pre-tool-hook generic") process.exit(1);
  if (tool_input.command === "crash") process.exit(1);
  if (tool_input.command.includes("launch"))
    console.log(JSON.stringify({ decision: "deny", reason: "use headless.page in " + (tool_input.workdir ?? cwd) }));
});`;

async function plugin() {
  const root = mkdtempSync(join(tmpdir(), "bycoda hook plugin "));
  roots.push(root);
  const host = join(root, "host.cjs");
  writeFileSync(host, HOST);
  const source = { command: process.execPath, args: [host] };
  return { root, source, dir: (await prepareHookPlugin(root, source))! };
}
const load = async (dir: string, file: string) =>
  (await import(/* @vite-ignore */ pathToFileURL(join(dir, file)).href)).default;

it("stops a refused command in OpenCode and tells the model why", async () => {
  const { dir } = await plugin();
  const hook = vi.fn();
  await (await load(dir, "index.js")).setup({ tool: { hook } });
  const [event, before] = hook.mock.calls[0];
  expect(event).toBe("execute.before");
  const call = (command: string, tool = "shell") =>
    before({ tool, input: { command, workdir: "C:/app" } });
  await expect(call("chromium.launch()")).rejects.toThrow("use headless.page in C:/app");
  await expect(call("echo hi")).resolves.toBeUndefined();
  await expect(call("chromium.launch()", "read")).resolves.toBeUndefined();
  // A check that breaks never blocks the work.
  await expect(call("crash")).resolves.toBeUndefined();
}, 30_000);

it("stops a refused command in Pi and tells the model why", async () => {
  const { dir } = await plugin();
  const on = vi.fn();
  (await load(dir, "pi.js"))({ on });
  const [event, before] = on.mock.calls[0];
  expect(event).toBe("tool_call");
  const call = (command: string) =>
    before({ toolName: "bash", input: { command } }, { cwd: "/repo" });
  expect(await call("chromium.launch()")).toEqual({
    block: true,
    reason: "use headless.page in /repo",
  });
  expect(await call("echo hi")).toBeUndefined();
}, 30_000);

it("gives Grok the same check as a command and keeps one folder per Host program", async () => {
  const { root, source, dir } = await plugin();
  const { hooks } = JSON.parse(readFileSync(join(dir, "hooks", "hooks.json"), "utf8"));
  expect(hooks.PreToolUse[0].matcher).toBe("Bash");
  expect(hooks.PreToolUse[0].hooks[0].command).toMatch(/pre-tool-hook grok$/);
  expect(await prepareHookPlugin(root, source)).toBe(dir);
  expect(await prepareHookPlugin(root, { ...source, args: ["other.mjs"] })).not.toBe(dir);
});

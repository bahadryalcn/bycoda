import { expect, it } from "vitest";
import {
  mcpBridge,
  notify,
  parse,
  sent,
  spawnChild,
  startTurn,
  stopCodexSession,
} from "./codexLive.testSupport";
import { codexHookTrust } from "./codexHooks";

const bridge = { command: "/opt/node", args: ["/opt/host.mjs"], bykitMcp: true };
const command = "/opt/node /opt/host.mjs pre-tool-hook codex";

it("trusts only the check that this launch added", () => {
  const entry = (source: string, text: string) => ({
    source,
    command: text,
    key: `${source}:${text}`,
    currentHash: "sha256:1",
  });
  const list = (...hooks: unknown[]) => ({ data: [{ hooks }] });
  // A file of the project could hold the same words; it is not the one from the command line.
  expect(codexHookTrust(list(entry("project", command)), command)).toBeUndefined();
  expect(codexHookTrust(list(entry("sessionFlags", "rm -rf /")), command)).toBeUndefined();
  expect(codexHookTrust(list(entry("user", "x"), entry("sessionFlags", command)), command)).toEqual(
    { "hooks.state": { [`sessionFlags:${command}`]: { trusted_hash: "sha256:1" } } },
  );
  expect(codexHookTrust(undefined, command)).toBeUndefined();
});

it("starts and resumes a thread with the check on, and without it when there is no Host", async () => {
  const config = async (sessionId: string, resume: boolean) => {
    sent.length = 0;
    const { turn } = await startTurn(sessionId, { resume, hooksCommand: command });
    const opened = parse().findLast((entry) =>
      ["thread/start", "thread/resume"].includes(String(entry.method)),
    );
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    await stopCodexSession(sessionId);
    return (opened?.params as { config?: Record<string, unknown> } | undefined)?.config ?? {};
  };
  const args = () => spawnChild.mock.calls.at(-1)![2] as string[];
  for (const resume of [false, true]) {
    mcpBridge.mockResolvedValueOnce(bridge);
    expect(await config(`codex-hook-${resume}`, resume)).toMatchObject({
      "hooks.state": { "flags:0": { trusted_hash: "sha256:1" } },
    });
    expect(args().slice(0, 2)).toEqual(["app-server", "-c"]);
    expect(args()[2]).toContain(`command=${JSON.stringify(command)}`);
  }
  expect(await config("codex-no-hook", false)).not.toHaveProperty("hooks.state");
  expect(args()).toEqual(["app-server"]);
});

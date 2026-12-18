import { tracingChannel } from "node:diagnostics_channel";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitExecPool } from "../git/git-exec-pool";
import { registerHostProcessExecution } from "../git/host-process-execution";
import { cancelProviderUpdate, runProviderUpdate, UPDATE_CANCELLED } from "./provider-updates";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("runProviderUpdate", () => {
  it("runs provider updaters off the Host main thread without firing child_process.spawn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-updater-"));
    dirs.push(dir);
    const script = join(dir, "fake-claude.mjs");
    await writeFile(script, 'process.stdout.write("updated claude " + process.argv[2] + "\\n");\n');

    const pool = new GitExecPool();
    const unregister = registerHostProcessExecution(pool);
    const spawns = tracingChannel("child_process.spawn");
    let mainThreadSpawns = 0;
    const onStart = () => {
      mainThreadSpawns += 1;
    };
    spawns.start.subscribe(onStart);
    try {
      const detail = await runProviderUpdate({ provider: "claude", command: script });
      expect(detail).toBe("updated claude update");
      expect(mainThreadSpawns).toBe(0);
    } finally {
      spawns.start.unsubscribe(onStart);
      unregister();
      await pool.close();
    }
  });

  it("reports non-zero updater exits and cancels an in-flight update cleanly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-updater-err-"));
    dirs.push(dir);
    const failing = join(dir, "fail.mjs");
    const slow = join(dir, "slow.mjs");
    await writeFile(failing, 'process.stderr.write("network down\\n"); process.exit(2);\n');
    await writeFile(slow, "setInterval(() => {}, 1000);\n");

    const pool = new GitExecPool();
    const unregister = registerHostProcessExecution(pool);
    try {
      await expect(runProviderUpdate({ provider: "claude", command: failing })).rejects.toThrow(
        /claude update failed \(exit code: 2\):\nnetwork down/,
      );

      const pending = runProviderUpdate({ provider: "claude", command: slow });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await expect(cancelProviderUpdate(slow)).resolves.toBe(true);
      await expect(pending).rejects.toThrow(UPDATE_CANCELLED);
    } finally {
      unregister();
      await pool.close();
    }
  });
});

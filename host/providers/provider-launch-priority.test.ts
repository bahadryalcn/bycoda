import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HostChildBackend } from "../child-backend";

const launches = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock("../execution/spawn-worker", async (importActual) => {
  const actual = await importActual<typeof import("../execution/spawn-worker")>();
  return {
    ...actual,
    spawnWindowsProviderGuard: (
      ...args: Parameters<typeof actual.spawnWindowsProviderGuard>
    ): ReturnType<typeof actual.spawnWindowsProviderGuard> => {
      launches.push(args[3]);
      return actual.spawnWindowsProviderGuard(...args);
    },
  };
});

// Only Windows creates provider processes one at a time.
it.runIf(process.platform === "win32")(
  "creates the agent of a turn before the model probes that wait beside it",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "bycoda-launch-priority-"));
    const backend = new HostChildBackend();
    const command = join(root, "cli.cjs");
    writeFileSync(command, "process.stdin.resume();");
    const start = (sessionId: string, purpose?: "management" | "utility") =>
      backend.invoke("harness_spawn", {
        command,
        cwd: root,
        sessionId,
        binaryProvider: "hermes",
        args: [],
        ...(purpose ? { purpose } : {}),
      });
    try {
      await start("probe", "management");
      await start("title", "utility");
      await start("chat");
      expect(launches).toEqual(["normal", "normal", "urgent"]);
    } finally {
      await backend.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  30_000,
);

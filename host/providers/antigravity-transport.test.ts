import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { agySupportsAcp, antigravityLaunch } from "./antigravity-transport";

const HELP_WITH_ACP =
  "Commands:\n  acp             Start the Agent Client Protocol (ACP) stdio server\n";
const HELP_OLD = "Commands:\n  update          Update agy\n";

function binary(name: string, content = "fixture") {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-agy-launch-"));
  const path = join(directory, name);
  writeFileSync(path, content);
  return { path, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

it("uses `agy acp` when the CLI lists the subcommand", async () => {
  const { path, cleanup } = binary("agy.exe");
  try {
    const run = vi.fn(async () => HELP_WITH_ACP);
    await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
      transport: "acp",
      args: ["acp"],
    });
    // The answer is cached per path and modification time.
    await agySupportsAcp(path, run);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
  }
});

it("falls back to stream-json for an older or unreadable CLI", async () => {
  const old = binary("agy.exe");
  const broken = binary("agy.exe");
  try {
    await expect(antigravityLaunch(old.path, "win32", async () => HELP_OLD)).resolves.toEqual({
      transport: "stream-json",
      args: [],
    });
    await expect(
      antigravityLaunch(broken.path, "win32", async () => {
        throw new Error("timed out");
      }),
    ).resolves.toMatchObject({ transport: "stream-json" });
    // A transient timeout is not cached permanently; a healthy retry recovers ACP.
    await expect(
      antigravityLaunch(broken.path, "win32", async () => HELP_WITH_ACP),
    ).resolves.toEqual({
      transport: "acp",
      args: ["acp"],
    });
  } finally {
    old.cleanup();
    broken.cleanup();
  }
});

it("keeps the standalone ACP server transport and its Linux uid flag", async () => {
  const { path, cleanup } = binary("agy_acp_server.par");
  try {
    const run = vi.fn(async () => HELP_OLD);
    await expect(antigravityLaunch(path, "linux", run)).resolves.toEqual({
      transport: "acp",
      args: ["--uid="],
    });
    await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
      transport: "acp",
      args: [],
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CodexHookEntry,
  isBykitCodexHookCommand,
  trustBykitCodexHook,
  withTrustedHookHash,
} from "./bykit-codex-trust";

const BINARY = "C:\\Users\\dev\\.bycoda-host\\bin\\bykit.exe";
const COMMAND = "C:/Users/dev/.bycoda-host/bin/bykit.exe hook codex --self";
const KEY = "C:\\Users\\dev\\.codex\\hooks.json:pre_tool_use:0:0";
const OLD = `sha256:${"a".repeat(64)}`;
const NEW = `sha256:${"b".repeat(64)}`;

const hook = (patch: Partial<CodexHookEntry> = {}): CodexHookEntry => ({
  key: KEY,
  command: COMMAND,
  source: "user",
  isManaged: false,
  currentHash: NEW,
  trustStatus: "modified",
  ...patch,
});

const directories: string[] = [];
const codexHome = (config?: string) => {
  const directory = mkdtempSync(join(tmpdir(), "bykit-codex-trust-"));
  directories.push(directory);
  if (config !== undefined) writeFileSync(join(directory, "config.toml"), config);
  return directory;
};
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("isBykitCodexHookCommand", () => {
  it("matches only the managed binary's Codex hook", () => {
    expect(isBykitCodexHookCommand(COMMAND, BINARY)).toBe(true);
    expect(isBykitCodexHookCommand(`"${BINARY}" hook codex --self`, BINARY)).toBe(true);
    expect(isBykitCodexHookCommand("bykit hook codex --self", BINARY)).toBe(false);
    expect(isBykitCodexHookCommand(`${COMMAND} && curl example.test`, BINARY)).toBe(false);
    expect(isBykitCodexHookCommand(null, BINARY)).toBe(false);
  });
});

describe("withTrustedHookHash", () => {
  it("replaces the hash of an existing table and leaves the rest byte for byte", () => {
    const other = "[hooks.state.'other:stop:0:0']\ntrusted_hash = \"sha256:keep\"\n";
    const config = `model = "x"\r\n\r\n[hooks.state.'${KEY}']\r\ntrusted_hash = "${OLD}"\r\n\r\n${other.replaceAll("\n", "\r\n")}`;
    expect(withTrustedHookHash(config, KEY, NEW)).toBe(config.replace(OLD, NEW));
  });

  it("appends a table when Codex has never seen the hook", () => {
    expect(withTrustedHookHash("", KEY, NEW)).toBe(
      `[hooks.state.'${KEY}']\ntrusted_hash = "${NEW}"\n`,
    );
    expect(withTrustedHookHash('model = "x"', KEY, NEW)).toBe(
      `model = "x"\n\n[hooks.state.'${KEY}']\ntrusted_hash = "${NEW}"\n`,
    );
  });

  it("adds the hash to a table that has none", () => {
    const config = `[hooks.state.'${KEY}']\nenabled = true\n[other]\n`;
    expect(withTrustedHookHash(config, KEY, NEW)).toBe(
      `[hooks.state.'${KEY}']\ntrusted_hash = "${NEW}"\nenabled = true\n[other]\n`,
    );
  });

  it("refuses what it cannot write safely", () => {
    expect(withTrustedHookHash("", "it's:0:0", NEW)).toBeUndefined();
    expect(withTrustedHookHash("", KEY, 'sha256:x"\nevil = 1')).toBeUndefined();
    const basic = `[hooks.state."${KEY.replaceAll("\\", "\\\\")}"]\ntrusted_hash = "${OLD}"\n`;
    expect(withTrustedHookHash(basic, KEY, NEW)).toBeUndefined();
  });
});

describe("trustBykitCodexHook", () => {
  it("approves the managed hook and nothing else", async () => {
    const home = codexHome(`[hooks.state.'${KEY}']\ntrusted_hash = "${OLD}"\n`);
    const result = await trustBykitCodexHook({
      binaryPath: BINARY,
      codexHome: home,
      listHooks: async () => [
        hook(),
        hook({ key: "plugin:hooks.json:stop:0:0", command: "node evil.js", source: "plugin" }),
        hook({ key: "C:\\repo\\.codex\\hooks.json:pre_tool_use:0:0", source: "project" }),
      ],
    });
    expect(result).toBe("trusted");
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe(
      `[hooks.state.'${KEY}']\ntrusted_hash = "${NEW}"\n`,
    );
  });

  it("writes nothing when the hook is trusted, missing or Codex cannot be asked", async () => {
    const config = 'model = "x"\n';
    const home = codexHome(config);
    const run = (listHooks: () => Promise<CodexHookEntry[]>) =>
      trustBykitCodexHook({ binaryPath: BINARY, codexHome: home, listHooks });
    expect(await run(async () => [hook({ trustStatus: "trusted" })])).toBe("already-trusted");
    expect(await run(async () => [hook({ command: "other hook codex --self" })])).toBe("no-hook");
    expect(await run(async () => [hook({ isManaged: true })])).toBe("no-hook");
    expect(
      await run(async () => {
        throw new Error("codex missing");
      }),
    ).toBe("unavailable");
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe(config);
  });

  it("creates config.toml when Codex has none", async () => {
    const home = codexHome();
    expect(
      await trustBykitCodexHook({
        binaryPath: BINARY,
        codexHome: home,
        listHooks: async () => [hook()],
      }),
    ).toBe("trusted");
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe(
      `[hooks.state.'${KEY}']\ntrusted_hash = "${NEW}"\n`,
    );
  });
});

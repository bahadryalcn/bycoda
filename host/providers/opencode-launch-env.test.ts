import { describe, expect, it } from "vitest";
import {
  opencodeLaunchEnv,
  opencodeSessionCompaction,
  opencodeCompactionEnv,
} from "./opencode-launch-env";

it("accepts compaction only for an isolated OpenCode serve process", () => {
  expect(
    opencodeSessionCompaction({ binaryProvider: "opencode", args: ["serve"], autoCompact: "off" }),
  ).toBe("off");
  expect(opencodeSessionCompaction({})).toBeUndefined();
  for (const input of [
    { binaryProvider: "opencode", args: ["service", "start"], autoCompact: "off" },
    { binaryProvider: "opencode", args: ["acp"], autoCompact: "on" },
    { binaryProvider: "codex", args: ["serve"], autoCompact: "on" },
    { binaryProvider: "opencode", args: ["serve"], autoCompact: "default" },
    { binaryProvider: "opencode", genericAcpId: "custom", args: ["serve"], autoCompact: "off" },
  ])
    expect(() => opencodeSessionCompaction(input)).toThrow("Invalid isolated OpenCode");
});

it("preserves Host config and keeps Default free of overrides", () => {
  const config = {
    mcp: { owner: { enabled: true } },
    compaction: { prune: false, reserved: 10000 },
  };
  expect(
    JSON.parse(opencodeCompactionEnv(JSON.stringify(config), "off").OPENCODE_CONFIG_CONTENT),
  ).toEqual({
    ...config,
    compaction: { ...config.compaction, auto: false },
  });
  expect(opencodeCompactionEnv("not JSON", undefined)).toEqual({});
  for (const content of ["null", "[]", "not JSON", '{"compaction":false}', " ".repeat(65537)]) {
    expect(() => opencodeCompactionEnv(content, "on")).toThrow();
  }
});

const published = {
  externalMcp: {
    servers: [
      {
        name: "blender",
        url: "http://127.0.0.1:3776/mcp/ext/blender",
        kind: "stdio",
        sources: ["claude", "opencode"],
      },
    ],
    disable: { claude: ["blender"], codex: [], opencode: ["blender", "rea"] },
  },
};

describe("opencode launch env", () => {
  it("adds the command check as a plugin, with or without MCP servers", () => {
    const config = (fragment: unknown) =>
      JSON.parse(
        opencodeLaunchEnv(fragment, 2, undefined, false, "/views/hooks").OPENCODE_CONFIG_CONTENT,
      );
    expect(config(undefined)).toEqual({ plugins: ["/views/hooks"] });
    expect(config(published)).toMatchObject({ plugins: ["/views/hooks"], mcp: expect.anything() });
  });

  it("turns the published hub fragment into an inline config that disables local copies", () => {
    const env = opencodeLaunchEnv(published, 2);
    const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
    expect(config.mcp.servers.rea).toEqual({
      type: "local",
      command: ["bycoda-hub-hosted"],
      disabled: true,
    });
    expect(config.mcp.servers.blender).toMatchObject({
      type: "remote",
      url: "http://127.0.0.1:3776/mcp/ext/blender",
      protocol: "legacy",
    });
    // The token travels by env reference only.
    expect(env.OPENCODE_CONFIG_CONTENT).toContain("{env:BYCODA_CONVERSATION_TOKEN}");
    expect(env.OPENCODE_CONFIG_CONTENT).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/);
  });

  it("ignores invalid or absent metadata", () => {
    expect(opencodeLaunchEnv(undefined, 2)).toEqual({});
    expect(opencodeLaunchEnv({ externalMcp: { servers: "x" } }, 2)).toEqual({});
  });

  it("wires default bykit MCP when provided, even without externalMcp", () => {
    const bykitMcp = { command: "/opt/bycoda/bin/bykit", args: ["mcp"] };
    const env = opencodeLaunchEnv(undefined, 2, bykitMcp);
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toEqual({
      mcp: {
        servers: {
          bykit: { type: "local", command: ["/opt/bycoda/bin/bykit", "mcp"] },
        },
      },
    });
  });
});

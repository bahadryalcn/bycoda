import { expect, it } from "vitest";
import { antigravityCompactionEnv } from "./antigravity-launch-env";

it("sets the Antigravity auto-compact override only for an isolated agy acp child", () => {
  expect(
    antigravityCompactionEnv({
      binaryProvider: "antigravity",
      args: ["acp"],
      autoCompactWindow: 300_000,
    }),
  ).toEqual({ AGY_CLI_AUTO_COMPACT_OVERRIDE: "300000" });
  expect(antigravityCompactionEnv({ binaryProvider: "antigravity", args: ["acp"] })).toEqual({});
  for (const input of [
    { binaryProvider: "antigravity", args: ["acp"], autoCompactWindow: "300000" },
    { binaryProvider: "antigravity", args: ["acp"], autoCompactWindow: 10_000 },
    { binaryProvider: "antigravity", args: ["acp"], autoCompactWindow: 2_000_000 },
    { binaryProvider: "antigravity", args: [], autoCompactWindow: 300_000 },
    { binaryProvider: "codex", args: ["acp"], autoCompactWindow: 300_000 },
    { binaryProvider: "antigravity", genericAcpId: "x", args: ["acp"], autoCompactWindow: 300_000 },
  ])
    expect(() => antigravityCompactionEnv(input)).toThrow("Invalid isolated Antigravity");
});

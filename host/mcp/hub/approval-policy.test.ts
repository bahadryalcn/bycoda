import { describe, expect, it } from "vitest";
import {
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
} from "../../../src/shared/model/host-contracts/delegation";
import {
  launchPermissionMode,
  mcpCallApproval,
  mcpDelegation,
  mcpToolAccess,
  narrowerMode,
  ToolAccessPins,
  trustsToolAnnotations,
  type McpCallRoute,
} from "./approval-policy";

const parent = (kind: "subagent" | "advisor") =>
  JSON.stringify({ parentSessionId: "p", runId: "r", kind, model: "m", startedAt: 1 });

describe("mcpCallApproval", () => {
  const routes: McpCallRoute[] = ["gateway", "wired", "app"];
  // [mode, provider, launch mode, route, access] -> decision
  const matrix: [string, string | undefined, string | undefined, McpCallRoute, string, string][] =
    [];
  for (const route of routes) {
    for (const access of ["read", "write"]) {
      matrix.push(["full-access", "codex", undefined, route, access, "allow"]);
      matrix.push([
        "supervised",
        "claude",
        "supervised",
        route,
        access,
        access === "read" ? "allow" : "ask",
      ]);
      matrix.push([
        "auto-accept-edits",
        "claude",
        "auto-accept-edits",
        route,
        access,
        access === "read" ? "allow" : "ask",
      ]);
      // Only Claude launched in auto mode has a reviewer that saw the call, and never an app call.
      matrix.push([
        "auto",
        "claude",
        "auto",
        route,
        access,
        access === "read" || route !== "app" ? "allow" : "ask",
      ]);
      matrix.push([
        "auto",
        "claude",
        "supervised",
        route,
        access,
        access === "read" ? "allow" : "ask",
      ]);
      matrix.push(["auto", "codex", undefined, route, access, access === "read" ? "allow" : "ask"]);
      matrix.push(["auto", "grok", "auto", route, access, access === "read" ? "allow" : "ask"]);
      matrix.push([
        "unknown",
        "claude",
        "auto",
        route,
        access,
        access === "read" ? "allow" : "ask",
      ]);
    }
  }
  it.each(matrix)(
    "%s %s launched %s via %s for a %s tool: %s",
    (mode, provider, launchMode, route, access, decision) => {
      expect(
        mcpCallApproval({
          mode,
          route,
          access: access as "read" | "write",
          provider,
          launchMode,
        }),
      ).toBe(decision);
    },
  );
});

describe("tool access", () => {
  const read = { readOnlyHint: true };

  it("trusts read annotations only from owner-level sources", () => {
    expect(mcpToolAccess(read, ["claude"])).toBe("read");
    expect(mcpToolAccess(read, ["bycoda", "claude-project"])).toBe("read");
    expect(mcpToolAccess(read, ["codex", "codex-project"])).toBe("write");
    expect(mcpToolAccess(read, ["cursor-project"])).toBe("write");
    expect(mcpToolAccess(read, [])).toBe("write");
    expect(mcpToolAccess({ readOnlyHint: true, destructiveHint: true }, ["claude"])).toBe("write");
    expect(mcpToolAccess({ readOnlyHint: "true" }, ["claude"])).toBe("write");
    expect(mcpToolAccess(undefined, ["claude"])).toBe("write");
    expect(trustsToolAnnotations(["bycoda-project"])).toBe(true);
  });

  it("takes the owner's word only for a tool its server says nothing about", () => {
    expect(mcpToolAccess(undefined, ["claude"], true)).toBe("read");
    expect(mcpToolAccess({ title: "List" }, ["bycoda"], true)).toBe("read");
    expect(mcpToolAccess({ readOnlyHint: false }, ["claude"], true)).toBe("write");
    expect(mcpToolAccess({ destructiveHint: true }, ["claude"], true)).toBe("write");
    expect(mcpToolAccess(undefined, ["claude-project"], true)).toBe("write");
  });

  it("keeps a tool first seen as a write a write for the session", () => {
    const pins = new ToolAccessPins();
    expect(pins.pin("s", "fs", "list", "write")).toBe("write");
    expect(pins.pin("s", "fs", "list", "read")).toBe("write");
    expect(pins.pin("other", "fs", "list", "read")).toBe("read");
    expect(pins.pin("other", "fs", "list", "write")).toBe("write");
    expect(pins.pin("other", "fs", "list", "read")).toBe("write");
  });

  it("counts a tool beyond the pin limit as a write", () => {
    const pins = new ToolAccessPins();
    for (let index = 0; index < 2_000; index++) pins.pin("s", "fs", `t${index}`, "read");
    expect(pins.pin("s", "fs", "late", "read")).toBe("write");
  });
});

describe("delegation", () => {
  it("never makes a child more permissive than its parent", () => {
    expect(narrowerMode("full-access", "supervised")).toBe("supervised");
    expect(narrowerMode("auto", "full-access")).toBe("auto");
    expect(narrowerMode("auto-accept-edits", "auto")).toBe("auto-accept-edits");
    expect(narrowerMode("full-access", undefined)).toBe("supervised");
  });

  it("gives advisors, chat-only and undecodable children read tools only", () => {
    expect(mcpDelegation(undefined)).toBeUndefined();
    expect(mcpDelegation({ [DELEGATION_PARENT_KEY]: parent("subagent") })).toEqual({
      kind: "subagent",
      parentSessionId: "p",
      readOnly: false,
    });
    expect(mcpDelegation({ [DELEGATION_PARENT_KEY]: parent("advisor") })?.readOnly).toBe(true);
    expect(
      mcpDelegation({
        [DELEGATION_PARENT_KEY]: parent("subagent"),
        [DELEGATION_CHAT_ONLY_KEY]: "on",
      })?.readOnly,
    ).toBe(true);
    expect(mcpDelegation({ [DELEGATION_PARENT_KEY]: "{" })).toEqual({
      kind: "advisor",
      parentSessionId: "",
      readOnly: true,
    });
  });
});

it("reads the permission mode a Claude process was launched with", () => {
  expect(launchPermissionMode("claude", ["--permission-mode", "auto"])).toBe("auto");
  expect(launchPermissionMode("claude", ["--permission-mode", "bypassPermissions"])).toBe(
    "full-access",
  );
  expect(launchPermissionMode("claude", ["--permission-mode", "acceptEdits"])).toBe(
    "auto-accept-edits",
  );
  expect(launchPermissionMode("claude", ["--print"])).toBe("supervised");
  expect(launchPermissionMode("codex", ["--permission-mode", "auto"])).toBeUndefined();
});

import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import {
  commandCopyText,
  commandText,
  currentExecutionTools,
  emptyOutputReason,
  inspectCommand,
  markCutText,
  reconcileToolText,
} from "./commandInspection";

function command(
  tool: Partial<NonNullable<Block["tool"]>> = {},
  patch: Partial<Block> = {},
): Block {
  return {
    id: "c1",
    role: "tool",
    text: "Run tests",
    tool: { callId: "call", kind: "execute", status: "in_progress", ...tool },
    ...patch,
  };
}

it("limits tool collection to the submitted execution across drafts and internal prompts", () => {
  let reads = 0;
  const old = command({}, { id: "old" });
  const user: Block = { id: "owner", role: "user", text: "go" };
  const tool = command();
  const result = currentExecutionTools([
    {
      ...old,
      get draft() {
        reads++;
        return false;
      },
    },
    user,
    tool,
    { ...user, id: "next", continuationOf: user.id },
    { ...user, id: "draft", draft: true },
    { ...user, id: "hidden", internal: true },
    command({}, { id: "hidden-tool", internal: true }),
  ]);
  expect(result).toEqual({ turnId: user.id, tools: [tool] });
  expect(reads).toBe(0);
});

describe("reconcileToolText", () => {
  it("keeps blank output alongside a distinct preview containing spaces", () => {
    expect(reconcileToolText([" ", "preview with spaces"])).toEqual([" ", "preview with spaces"]);
    expect(reconcileToolText(["preview with spaces", " "])).toEqual(["preview with spaces", " "]);
  });
  it("drops repeats and texts contained in a fuller one", () => {
    expect(reconcileToolText(["a", "a b", " a b ", undefined, ""])).toEqual(["a b"]);
  });
  it("keeps distinct texts in priority order", () => {
    expect(reconcileToolText(["3 passed", "Tests passed"])).toEqual(["3 passed", "Tests passed"]);
  });
  it("lets a fuller canonical text replace a stale preview in its slot", () => {
    expect(reconcileToolText(["tail", "head\ntail"])).toEqual(["head\ntail"]);
  });
});

describe("commandText", () => {
  it("prefers the retained exact command over the display title", () => {
    const block = command({
      preview: {
        kind: "shell",
        title: "Run tests",
        inspection: { kind: "command", text: "pnpm test --run", truncated: true },
      },
    });
    expect(commandText(block)).toEqual({ text: "pnpm test --run", exact: true, truncated: true });
  });
  it("falls back to titles and says it is not exact", () => {
    expect(commandText(command({ preview: { kind: "shell", title: "Run tests" } }))).toEqual({
      text: "Run tests",
      exact: false,
      truncated: false,
    });
  });
});

describe("inspectCommand", () => {
  it.each(["  item: value\n  next: value\n", " \t\n"])(
    "preserves exact output whitespace: %j",
    (output) => {
      const result = inspectCommand(command({ output, status: "completed" }), false);
      expect(result.output).toBe(output);
      expect(emptyOutputReason(result)).toBeNull();
      expect(commandCopyText(result, "Done").endsWith(output)).toBe(true);
    },
  );
  it("preserves indentation and trailing newlines in canonical detail", () => {
    const detail = "  first\n    second\n";
    expect(inspectCommand(command({ detail, status: "completed" }), false).output).toBe(detail);
  });
  it("does not drop a complete log merely because it contains the failure message", () => {
    const output = "starting\nexit 1\ncleanup finished\n";
    const result = inspectCommand(command({ output, detail: "exit 1", status: "failed" }), false);
    expect(result.output).toBe(output);
    expect(result.error).toBe("exit 1");
  });
  it("keeps the fuller canonical output over a stale preview", () => {
    const block = command(
      {
        status: "completed",
        output: "line 1\nline 2",
        preview: { kind: "shell", output: "line 2" },
      },
      {},
    );
    expect(inspectCommand(block, true).output).toBe("line 1\nline 2");
  });
  it("reports the failure once and keeps it out of the output", () => {
    const block = command({
      status: "failed",
      detail: "exit 1",
      preview: { kind: "shell", output: "exit 1" },
    });
    const result = inspectCommand(block, false);
    expect(result.error).toBe("exit 1");
    expect(result.output).toBe("");
    expect(result.lifecycle).toBe("failed");
  });
  it("carries the truncation flag and remote summary", () => {
    const block = command(
      { status: "completed", detail: "x", outputTruncated: true },
      { remoteContent: { revision: 4, bytes: 9000 } },
    );
    const result = inspectCommand(block, false);
    expect(result.outputTruncated).toBe(true);
    expect(result.remote).toEqual({ revision: 4, bytes: 9000 });
  });
});

describe("emptyOutputReason", () => {
  it("separates running, finished, interrupted and stopped silence", () => {
    expect(emptyOutputReason(inspectCommand(command(), true))).toBe("running");
    expect(emptyOutputReason(inspectCommand(command(), false))).toBe("interrupted");
    expect(emptyOutputReason(inspectCommand(command({ status: "completed" }), false))).toBe("done");
    expect(emptyOutputReason(inspectCommand(command({ status: "stopped" }), false))).toBe(
      "stopped",
    );
    expect(emptyOutputReason(inspectCommand(command({ detail: "out" }), true))).toBeNull();
  });
  it("does not read the shell text to claim silence", () => {
    const silent = command({}, { text: "gh run watch >/dev/null 2>&1" });
    expect(emptyOutputReason(inspectCommand(silent, true))).toBe("running");
  });
});

describe("markCutText", () => {
  it("ends cut text in an ellipsis and leaves whole or already marked text alone", () => {
    expect(markCutText("line one\n", true)).toBe("line one\n…");
    expect(markCutText("line one\n", false)).toBe("line one\n");
    expect(markCutText("", true)).toBe("");
    for (const marked of [
      "start\n… 4200 characters omitted …\nend",
      "start\n… [4200 characters omitted] …\nend",
    ])
      expect(markCutText(marked, true)).toBe(marked);
  });
});

describe("commandCopyText", () => {
  it("copies the exact command, status, error and output", () => {
    const block = command({
      status: "failed",
      detail: "boom",
      preview: { kind: "shell", inspection: { kind: "command", text: "make" } },
    });
    expect(commandCopyText(inspectCommand(block, false), "Failed")).toBe("make\n\nFailed\n\nboom");
  });
});

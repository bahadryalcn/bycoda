import { describe, expect, it } from "vitest";
import {
  codeShellKind,
  codeTerminalPollDelay,
  matchingCodeProfile,
  codeRunResult,
} from "./codeTerminal";

describe("code terminal", () => {
  it("only executes explicit shell fences", () => {
    expect(codeShellKind("PowerShell")).toBe("powershell");
    expect(codeShellKind("pwsh")).toBe("powershell");
    expect(codeShellKind("bash")).toBe("posix");
    expect(codeShellKind("shell")).toBe("posix");
    for (const language of [
      "",
      "text",
      "python",
      "js",
      "console",
      "shell-session",
      "cmd",
      "bat",
      "batch",
    ])
      expect(codeShellKind(language)).toBeUndefined();
  });
  it("honors matching preference but never sends PowerShell into bash", () => {
    const profiles = [
      { id: "bash", kind: "git-bash" },
      { id: "ps", kind: "pwsh" },
    ];
    expect(matchingCodeProfile(profiles, "powershell", "bash").id).toBe("ps");
    expect(() => matchingCodeProfile(profiles.slice(0, 1), "powershell")).toThrow();
  });
  it("reports a finished run as plain text with an honest unknown exit", () => {
    const run = { command: "echo hi", cwd: "/work" };
    const end = { shell: "bash", output: "\u001b[32mhi\u001b[0m", exitCode: null, truncated: true };
    expect(codeRunResult(run, end)).toEqual({ ...run, ...end, output: "hi" });
  });
  it("names a connected computer's folder the way that computer does", () => {
    const end = { shell: "zsh", output: "", exitCode: 0, truncated: false };
    const folder = (cwd: string) => codeRunResult({ command: "ls", cwd }, end).cwd;
    expect(folder("remote://environment/C:/work/shop")).toBe("C:/work/shop");
    expect(folder("C:/work/shop")).toBe("C:/work/shop");
    expect(folder("")).toBe("");
  });
});

describe("code terminal poll delay", () => {
  it("keeps the base cadence for output and slows quiet reads to a cap", () => {
    expect([0, 1, 2, 3, 9].map((idle) => codeTerminalPollDelay(idle, 0))).toEqual([
      300, 600, 1_200, 1_500, 1_500,
    ]);
  });

  it("doubles per consecutive failure up to the failure cap", () => {
    expect([1, 2, 3, 5, 6, 40].map((failures) => codeTerminalPollDelay(0, failures))).toEqual([
      600, 1_200, 2_400, 9_600, 15_000, 15_000,
    ]);
  });
});

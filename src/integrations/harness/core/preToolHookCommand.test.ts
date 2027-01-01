import { describe, expect, it } from "vitest";
import { formatPreToolHookCommand } from "./preToolHookCommand";

describe("formatPreToolHookCommand", () => {
  it("formats Windows bridge paths safely for Git Bash and cmd.exe", () => {
    expect(
      formatPreToolHookCommand(
        {
          command: "C:\\Program Files\\nodejs\\node.exe",
          args: ["G:\\Projects\\my app\\build\\host\\host.mjs"],
        },
        "claude",
        "win32",
      ),
    ).toBe(
      '"C:/Program Files/nodejs/node.exe" "G:/Projects/my app/build/host/host.mjs" pre-tool-hook claude',
    );
  });

  it("formats POSIX bridge paths with single quotes when needed", () => {
    expect(
      formatPreToolHookCommand(
        {
          command: "/usr/local/bin/node",
          args: ["/Users/o'neil/bycoda host/host.mjs"],
        },
        "codex",
        "darwin",
      ),
    ).toBe("/usr/local/bin/node '/Users/o'\\''neil/bycoda host/host.mjs' pre-tool-hook codex");
  });

  it("starts no Windows command for Codex with a quote, which PowerShell reads as a text", () => {
    const bridge = {
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["G:\\my app\\host.mjs"],
    };
    expect(formatPreToolHookCommand(bridge, "codex", "win32")).toBe(
      'C:/"Program Files"/nodejs/node.exe "G:/my app/host.mjs" pre-tool-hook codex',
    );
  });

  it("tells the hook that bykit is on", () => {
    const bridge = { command: "/usr/bin/node", args: ["/opt/host.mjs"] };
    expect(formatPreToolHookCommand(bridge, "claude", "linux", true)).toBe(
      "/usr/bin/node /opt/host.mjs pre-tool-hook claude --bykit",
    );
  });

  it("returns undefined for absent bridges or unsafe control/shell characters", () => {
    expect(formatPreToolHookCommand(null, "claude")).toBeUndefined();
    expect(formatPreToolHookCommand({ command: "", args: [] }, "claude")).toBeUndefined();
    expect(
      formatPreToolHookCommand(
        { command: "C:\\node.exe", args: ["bad$path\\host.mjs"] },
        "claude",
        "win32",
      ),
    ).toBeUndefined();
    expect(
      formatPreToolHookCommand(
        { command: "/usr/bin/node", args: ["line1\nline2"] },
        "claude",
        "linux",
      ),
    ).toBeUndefined();
  });
});

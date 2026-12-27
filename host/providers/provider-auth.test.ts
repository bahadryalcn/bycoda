import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  exec: vi.fn(),
  launch: vi.fn(),
  codexNative: vi.fn(),
  profile: vi.fn(),
}));
vi.mock("../../src/shared/lib/processExecution.node", () => ({ execFileAsync: mock.exec }));
vi.mock("../process", () => ({
  providerLaunch: mock.launch,
  codexNativeBinary: mock.codexNative,
}));
vi.mock("./provider-accounts", () => ({ providerAccountEnvironment: mock.profile }));
import {
  parseProviderAuthStatus,
  providerAuthStatus,
  reusedProviderAuthStatus,
  SIGNED_IN_REUSE_MS,
} from "./provider-auth";

beforeEach(() => {
  vi.clearAllMocks();
  mock.launch.mockImplementation(async (command, args) => ({ command, args }));
  mock.codexNative.mockResolvedValue(undefined);
  mock.profile.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

describe("provider authentication discovery", () => {
  it("runs the selected account's status without inherited credentials or a login side effect", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
    mock.profile.mockResolvedValue({
      set: { CLAUDE_CONFIG_DIR: "D:/profiles/work" },
      remove: ["ANTHROPIC_API_KEY"],
    });
    mock.exec.mockResolvedValue({ stdout: '{"loggedIn":true}', stderr: "" });
    expect(await providerAuthStatus("claude", "C:/fixture/claude.exe", "terminal-work")).toBe(
      "signedIn",
    );
    expect(mock.profile).toHaveBeenCalledWith({ provider: "claude", id: "terminal-work" });
    expect(mock.launch).toHaveBeenCalledWith("C:/fixture/claude.exe", ["auth", "status", "--json"]);
    const options = mock.exec.mock.calls[0][2];
    expect(options.env.CLAUDE_CONFIG_DIR).toBe("D:/profiles/work");
    expect(options.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(options.windowsHide).toBe(true);
    expect(options.timeout).toBe(10_000);
  });
  it("classifies a nonzero Codex sign-out but keeps a timeout unknown", async () => {
    mock.exec.mockRejectedValueOnce({ code: 1, stderr: "Not logged in" });
    expect(await providerAuthStatus("codex", "C:/fixture/codex.exe")).toBe("signedOut");
    mock.exec.mockRejectedValueOnce({ killed: true, code: "ETIMEDOUT", stderr: "Not logged in" });
    expect(await providerAuthStatus("codex", "C:/fixture/codex.exe")).toBe("unknown");
    expect(await providerAuthStatus("pi", "C:/fixture/pi.exe")).toBe("unknown");
    expect(mock.exec).toHaveBeenCalledTimes(2);
  });
  it("runs the native Windows codex.exe directly for login status when available", async () => {
    const script = "C:/npm/node_modules/@openai/codex/bin/codex.js";
    const nativeExe =
      "C:/npm/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe";
    mock.launch.mockResolvedValueOnce({
      command: process.execPath,
      args: [script, "login", "status"],
    });
    mock.codexNative.mockResolvedValueOnce(nativeExe);
    mock.exec.mockResolvedValueOnce({ stdout: "", stderr: "Logged in using ChatGPT\n" });
    expect(await providerAuthStatus("codex", "C:/npm/codex.cmd")).toBe("signedIn");
    expect(mock.exec).toHaveBeenCalledWith(
      nativeExe,
      ["login", "status"],
      expect.objectContaining({ windowsHide: true, timeout: 10_000 }),
    );
  });
  it("reads explicit Claude login status rather than assuming cached identity is signed in", () => {
    expect(parseProviderAuthStatus("claude", true, '{"loggedIn":true}', "")).toBe("signedIn");
    expect(parseProviderAuthStatus("claude", false, '{"loggedIn":false}', "")).toBe("signedOut");
    expect(parseProviderAuthStatus("claude", true, '{"email":"cached@example.test"}', "")).toBe(
      "unknown",
    );
    expect(parseProviderAuthStatus("claude", false, '{"loggedIn":true}', "")).toBe("unknown");
  });
  it("handles Codex status on stderr and never returns credential details", () => {
    expect(parseProviderAuthStatus("codex", true, "", "Logged in using ChatGPT\n")).toBe(
      "signedIn",
    );
    expect(
      parseProviderAuthStatus("codex", true, "", "Logged in using an API key - synthetic-secret"),
    ).toBe("signedIn");
    expect(parseProviderAuthStatus("codex", false, "", "Not logged in\n")).toBe("signedOut");
  });
  it("does not convert unsupported versions, operational errors or other providers into sign-outs", () => {
    for (const output of [
      "",
      "unknown command",
      "Network unavailable",
      "Authentication required to run status",
    ]) {
      expect(parseProviderAuthStatus("codex", false, output, "")).toBe("unknown");
      expect(parseProviderAuthStatus("claude", false, output, "")).toBe("unknown");
    }
    expect(parseProviderAuthStatus("pi", true, "Logged in using ChatGPT", "")).toBe("unknown");
  });
});

describe("reused sign-in checks", () => {
  afterEach(() => vi.useRealTimers());
  it("shares one CLI process, reuses only a signed-in answer, and expires it", async () => {
    vi.useFakeTimers();
    mock.exec.mockResolvedValue({ stdout: '{"loggedIn":true}', stderr: "" });
    const [a, b] = await Promise.all([
      reusedProviderAuthStatus("claude", "claude-reuse"),
      reusedProviderAuthStatus("claude", "claude-reuse"),
    ]);
    expect([a, b]).toEqual(["signedIn", "signedIn"]);
    expect(await reusedProviderAuthStatus("claude", "claude-reuse")).toBe("signedIn");
    expect(mock.exec).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SIGNED_IN_REUSE_MS);
    mock.exec.mockResolvedValue({ stdout: '{"loggedIn":false}', stderr: "" });
    expect(await reusedProviderAuthStatus("claude", "claude-reuse")).toBe("signedOut");
    expect(await reusedProviderAuthStatus("claude", "claude-reuse")).toBe("signedOut");
    expect(mock.exec).toHaveBeenCalledTimes(3);
  });
  it("shares the running check between model routing and the app, per account", async () => {
    mock.exec.mockResolvedValue({ stdout: '{"loggedIn":false}', stderr: "" });
    await Promise.all([
      providerAuthStatus("claude", "claude-shared", "default"),
      reusedProviderAuthStatus("claude", "claude-shared"),
      reusedProviderAuthStatus("claude", "claude-shared", "default"),
    ]);
    expect(mock.exec).toHaveBeenCalledTimes(1);
    await Promise.all([
      providerAuthStatus("claude", "claude-shared"),
      providerAuthStatus("claude", "claude-shared", "terminal-work"),
    ]);
    expect(mock.exec).toHaveBeenCalledTimes(3);
  });
});

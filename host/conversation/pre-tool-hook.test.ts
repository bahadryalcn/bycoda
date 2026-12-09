import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { evaluatePreToolUse, formatPreToolHookOutput, runPreToolHookCli } from "./pre-tool-hook";

describe("evaluatePreToolUse", () => {
  it.each([
    ["npx expo start", true],
    ["PORT=8081 npx expo start --dev-client", true],
    ["pnpm dev", true],
    ["npm run dev", true],
    ["yarn start", true],
    ["bun run watch", true],
    ["npx vite --port 5173", true],
    ["npx next dev", true],
    ["npx react-native start", true],
    ["npx tsc --watch", true],
    ["npx vitest --watch", true],
    ["npx expo start &", false],
    ["nohup pnpm dev > dev.log 2>&1 &", false],
    ["cd mobile && npx expo start", true],
  ])("denies background dev server / watcher: %s (bg=%s)", (command, runInBackground) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command, runInBackground });
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.rule).toBe("dev-server");
      expect(decision.reason).toContain("conversation:devServers.start");
      expect(decision.reason).toContain(JSON.stringify({ command }));
    }
  });

  it.each(["npx expo start", "pnpm dev", "npx vite", "npx tsc -w"])(
    "warns (non-blocking) for foreground dev server / watcher: %s",
    (command) => {
      const decision = evaluatePreToolUse({ toolName: "Bash", command, runInBackground: false });
      expect(decision.action).toBe("warn");
      if (decision.action === "warn") {
        expect(decision.rule).toBe("dev-server");
        expect(decision.context).toContain("conversation:devServers.start");
      }
    },
  );

  it.each([
    'git commit -m "npx expo start"',
    'rg "next dev" src/',
    'echo "pnpm dev"',
    "pnpm build",
    "pnpm test",
    "npx vite build",
    "npx vitest run",
    "npx vitest --run --watch=false",
    "npx jest --watch=false",
    "npx tsc --noEmit",
    "npx expo start --help",
    "pnpm dev --version",
    "pnpm run build-watch-report",
    "adb reverse tcp:8081 tcp:8081",
    "adb install app.apk",
    "xcrun simctl list devices",
    "xcrun simctl addmedia booted photo.png",
    "npx playwright test tests/browser/",
    "npm run test:e2e 2>&1",
  ])("allows ordinary coding, build, test, and non-UI device commands: %s", (command) => {
    expect(evaluatePreToolUse({ toolName: "Bash", command, runInBackground: true })).toEqual({
      action: "allow",
    });
  });

  it.each([
    "xcrun simctl boot 1234",
    "xcrun simctl launch booted com.example.app",
    "xcrun simctl io booted screenshot /tmp/out.png",
    "adb -s emulator-5554 shell input tap 100 200",
    "adb shell screencap -p /sdcard/screen.png",
    "idb ui tap 50 50",
  ])("warns with Devices guidance on raw simulator/emulator UI command: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command });
    expect(decision.action).toBe("warn");
    if (decision.action === "warn") {
      expect(decision.rule).toBe("device-ui");
      expect(decision.context).toContain("conversation:devices.list");
    }
  });

  it.each([
    "npx playwright open http://localhost:3000",
    "npx playwright screenshot http://localhost:3000 shot.png",
    "node -e \"const { chromium } = require('playwright');\"",
    'python3 -c "from playwright.sync_api import sync_playwright"',
  ])("warns with Browser guidance on ad-hoc Playwright/Puppeteer command: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command });
    expect(decision.action).toBe("warn");
    if (decision.action === "warn") {
      expect(decision.rule).toBe("browser-adhoc");
      expect(decision.context).toContain("conversation:headless.page");
    }
  });

  it("ignores non-shell tools", () => {
    expect(
      evaluatePreToolUse({
        toolName: "Edit",
        command: "npx expo start",
        runInBackground: true,
      }),
    ).toEqual({ action: "allow" });
  });
});

describe("formatPreToolHookOutput & runPreToolHookCli", () => {
  it("formats Claude and Codex PreToolUse deny envelopes", () => {
    const payload = JSON.stringify({
      tool_name: "Bash",
      tool_input: { command: "npx expo start", run_in_background: true },
    });
    for (const provider of ["claude", "codex"] as const) {
      const out = formatPreToolHookOutput(provider, payload);
      expect(out).toBeDefined();
      const parsed = JSON.parse(out!);
      expect(parsed.hookSpecificOutput).toMatchObject({
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
      });
      expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain(
        "conversation:devServers.start",
      );
    }
  });

  it("formats warn envelopes as additionalContext and generic JSON", () => {
    const payload = JSON.stringify({
      tool_name: "shell",
      tool_input: { cmd: "adb shell input tap 10 20" },
    });
    const claudeOut = JSON.parse(formatPreToolHookOutput("claude", payload)!);
    expect(claudeOut.hookSpecificOutput.additionalContext).toContain("conversation:devices.list");
    expect(claudeOut.hookSpecificOutput.permissionDecision).toBeUndefined();

    const genericOut = JSON.parse(formatPreToolHookOutput("generic", payload)!);
    expect(genericOut).toMatchObject({ decision: "warn", rule: "device-ui" });
  });

  it("fails open on malformed or empty stdin in CLI mode", async () => {
    const chunks: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(String(chunk));
        cb();
      },
    });
    await runPreToolHookCli("claude", Readable.from(["not-json"]), sink);
    expect(chunks).toEqual([]);

    await runPreToolHookCli(
      "claude",
      Readable.from([
        JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: "pnpm dev", run_in_background: true },
        }),
      ]),
      sink,
    );
    expect(chunks.join("")).toContain("conversation:devServers.start");
  });
});

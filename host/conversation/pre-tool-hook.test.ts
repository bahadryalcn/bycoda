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
    "adb devices",
    "adb reverse tcp:8081 tcp:8081",
    "adb forward tcp:8081 tcp:8081",
    "adb install app.apk",
    "adb uninstall com.example.app",
    "adb logcat -d",
    "xcrun simctl list devices",
    "xcrun simctl addmedia booted photo.png",
    "xcrun simctl install booted app.app",
    "emulator -list-avds",
    "emulator -version",
    "emulator -help",
    "flutter emulators",
    "google-chrome --version",
    "npx playwright test tests/browser/",
    "npm run test:e2e 2>&1",
  ])("allows ordinary coding, build, test, and non-UI device commands: %s", (command) => {
    expect(evaluatePreToolUse({ toolName: "Bash", command, runInBackground: true })).toEqual({
      action: "allow",
    });
  });

  it.each([
    "emulator -avd Pixel_8",
    "emulator @Pixel_8",
    "C:\\Android\\Sdk\\emulator\\emulator.exe -avd Pixel_8 -no-snapshot-load",
    "open -a Simulator",
    'open -a "Simulator"',
    "open -g -a Simulator.app",
    "flutter emulators --launch apple_ios_simulator",
    "flutter emulators --launch=Pixel_8",
    "adb emu kill",
    "adb -s emulator-5554 emu geo fix -122.084 37.422",
    "xcrun simctl boot 1234",
    "xcrun simctl launch booted com.example.app",
    "xcrun simctl terminate booted com.example.app",
    "xcrun simctl openurl booted https://example.com",
    "xcrun simctl ui booted appearance dark",
    "xcrun simctl io booted screenshot /tmp/out.png",
    "xcrun simctl io booted recordVideo /tmp/out.mov",
    "adb -s emulator-5554 shell input tap 100 200",
    "adb shell screencap -p /sdcard/screen.png",
    "adb shell monkey -p com.example.app 1",
    "idb ui tap 50 50",
  ])("denies raw simulator/emulator launch or UI command with Devices guidance: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command });
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.rule).toBe("device-ui");
      expect(decision.reason).toContain("conversation:devices.open");
      expect(decision.reason).toContain("conversation:devices.capture");
      expect(decision.reason).toContain("devices.inspect");
      expect(decision.reason).toContain("devices.action");
    }
  });

  it.each([
    "npx playwright open http://localhost:3000",
    "npx playwright screenshot http://localhost:3000 shot.png",
    "node -e \"const { chromium } = require('playwright');\"",
    'python3 -c "from playwright.sync_api import sync_playwright"',
    "chrome --headless --screenshot=shot.png http://localhost:3000",
    "google-chrome --headless=new --dump-dom http://localhost:3000",
    "chromium --screenshot http://localhost:3000",
    "msedge --headless --dump-dom http://localhost:3000",
  ])(
    "denies ad-hoc browser / standalone headless browser command with Browser guidance: %s",
    (command) => {
      const decision = evaluatePreToolUse({ toolName: "Bash", command });
      expect(decision.action).toBe("deny");
      if (decision.action === "deny") {
        expect(decision.rule).toBe("browser-adhoc");
        expect(decision.reason).toContain("conversation:browser.preview");
        expect(decision.reason).toContain("conversation:headless.page");
      }
    },
  );

  it("prioritizes deny rules over foreground dev-server warning in chained commands", () => {
    const decision = evaluatePreToolUse({
      toolName: "Bash",
      command: "pnpm dev && emulator -avd Pixel_8",
      runInBackground: false,
    });
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.rule).toBe("device-ui");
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

  it("formats deny envelopes for device-ui and warn envelopes for foreground dev-server", () => {
    const denyPayload = JSON.stringify({
      tool_name: "shell",
      tool_input: { cmd: "adb shell input tap 10 20" },
    });
    const claudeDeny = JSON.parse(formatPreToolHookOutput("claude", denyPayload)!);
    expect(claudeDeny.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(claudeDeny.hookSpecificOutput.permissionDecisionReason).toContain(
      "conversation:devices.open",
    );

    const genericDeny = JSON.parse(formatPreToolHookOutput("generic", denyPayload)!);
    expect(genericDeny).toMatchObject({ decision: "deny", rule: "device-ui" });

    const warnPayload = JSON.stringify({
      tool_name: "shell",
      tool_input: { cmd: "pnpm dev" },
    });
    const claudeWarn = JSON.parse(formatPreToolHookOutput("claude", warnPayload)!);
    expect(claudeWarn.hookSpecificOutput.additionalContext).toContain(
      "conversation:devServers.start",
    );
    expect(claudeWarn.hookSpecificOutput.permissionDecision).toBeUndefined();

    const genericWarn = JSON.parse(formatPreToolHookOutput("generic", warnPayload)!);
    expect(genericWarn).toMatchObject({ decision: "warn", rule: "dev-server" });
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

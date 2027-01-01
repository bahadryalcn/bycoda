import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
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
    ["python -m http.server 8000", true],
    ["python3 -m http.server 8080", true],
    ["uvicorn main:app --reload", true],
    ["flask run --port 5000", true],
    ["flask --app app.py run", true],
    ["rails s", true],
    ["rails server -p 3000", true],
    ["bundle exec rails s", true],
    ["cargo watch -x run", true],
    ["air", true],
    ["dotnet watch run", true],
    ["flutter run -d emulator-5554", true],
    ["Start-Process pnpm -ArgumentList 'dev'", false],
    ['Start-Process -FilePath npx -ArgumentList "expo start" -NoNewWindow', false],
    ['Start-Process -FilePath npm -ArgumentList "run","dev"', false],
    ["cmd /c start /b npx vite", false],
    ['cmd /c start "" npm run dev', false],
    ['cmd /c start "Dev Server" pnpm dev', false],
    ['pwsh -NoProfile -Command "pnpm dev &"', false],
    ["powershell -Command \"Start-Process npx -ArgumentList 'vite'\"", false],
    ['bash -c "pnpm dev &"', false],
    ['sh -c "uvicorn main:app"', true],
  ])("denies background dev server / watcher: %s (bg=%s)", (command, runInBackground) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command, runInBackground });
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.rule).toBe("dev-server");
      expect(decision.reason).toContain("conversation:devServers.start");
      expect(decision.reason).toContain(JSON.stringify({ command }));
    }
  });

  it("applies dev-server routing to Claude PowerShell tool calls on Windows", () => {
    const decision = evaluatePreToolUse({
      toolName: "PowerShell",
      command: "pnpm dev",
      runInBackground: true,
    });
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.rule).toBe("dev-server");
      expect(decision.reason).toContain("conversation:devServers.start");
    }
  });

  it.each([
    "npx expo start",
    "pnpm dev",
    "npx vite",
    "npx tsc -w",
    "python -m http.server 8000",
    "uvicorn main:app --reload",
    "flask run",
    "rails server",
    "cargo watch -x run",
    "air",
    "dotnet watch",
    "flutter run",
    'bash -c "pnpm dev"',
    'pwsh -Command "npx vite"',
    "Start-Process -FilePath pnpm -ArgumentList dev -Wait",
  ])("warns (non-blocking) for foreground dev server / watcher: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command, runInBackground: false });
    expect(decision.action).toBe("warn");
    if (decision.action === "warn") {
      expect(decision.rule).toBe("dev-server");
      expect(decision.context).toContain("conversation:devServers.start");
    }
  });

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
    'bash -c "echo pnpm dev"',
    'sh -c "git status"',
    'pwsh -NoProfile -Command "git status"',
    "Start-Process notepad.exe README.md",
    "cmd /c dir",
    "bykit port 3000",
    "bykit find Stop-Process host/",
    "gh repo view",
    "gh issue list",
    "gh pr --help",
    "flutter test",
    "flutter build apk",
    "cargo test",
    "dotnet build",
    "maestro --version",
    "xcrun simctl shutdown 22784484-A42E-4439-B5F3-5F5205614B22",
    "xcrun simctl shutdown 22784484-A42E-4439-B5F3-5F5205614B22; xcrun simctl list devices booted",
    'xcrun simctl shutdown "iPhone 17 Pro"',
    "adb -s emulator-5554 emu kill",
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
    "adb exec-out screencap -p",
    "adb -s emulator-5554 exec-out screencap -p",
    "adb shell uiautomator dump /sdcard/ui.xml",
    "adb shell screenrecord /sdcard/rec.mp4",
    "adb shell am start -n com.example.app/.MainActivity",
    "adb shell cmd uimode night yes",
    "xcrun simctl appearance booted dark",
    "xcrun simctl privacy booted grant photos com.example.app",
    "xcrun simctl shutdown booted",
    "xcrun simctl shutdown all",
    "xcrun simctl shutdown",
    "adb -s emulator-5554 emu kill; adb emu kill",
    "scrcpy",
    "scrcpy -s emulator-5554",
    "maestro test flow.yaml",
    "adb shell monkey -p com.example.app 1",
    "idb ui tap 50 50",
    'Start-Process -FilePath emulator -ArgumentList "-avd Pixel_8"',
    'pwsh -Command "adb shell screencap -p /sdcard/s.png"',
  ])("denies raw simulator/emulator launch or UI command with Devices guidance: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command });
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.rule).toBe("device-ui");
      expect(decision.reason).toContain("conversation:devices.open");
      expect(decision.reason).toContain("conversation:devices.capture");
      expect(decision.reason).toContain("devices.inspect");
      expect(decision.reason).toContain("devices.action");
      expect(decision.reason).toContain("xcrun simctl shutdown <device id>");
    }
  });

  it.each([
    "npx playwright open http://localhost:3000",
    "npx playwright screenshot http://localhost:3000 shot.png",
    "node -e \"const { chromium } = require('playwright'); chromium.launch().then((b) => b.close())\"",
    "node -e \"require('puppeteer').launch({ headless: true })\"",
    'python3 -c "from playwright.sync_api import sync_playwright as s; p = s().start(); p.chromium.launch()"',
    "node -e \"require('playwright').chromium.launchPersistentContext('profile')\"",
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

  it.each([
    // Seen in a real run: a colour edit and a look for an installed Playwright in one command.
    'sed -i \'s/#2a78d6/#3a6fd8/\' public/styles.css\npython -c "import playwright;print(playwright.__file__)"; ls "$LOCALAPPDATA/ms-playwright"',
    "node -e \"console.log(require.resolve('playwright'))\"",
    "node -p \"require('playwright/package.json').version\"",
    "node -e \"console.log(require('playwright').chromium.executablePath())\"",
    "npx playwright --version",
    "npm ls playwright puppeteer",
  ])("lets a command run that only looks for a browser package: %s", (command) => {
    expect(evaluatePreToolUse({ toolName: "Bash", command })).toEqual({ action: "allow" });
  });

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

  it.each([
    "Stop-Process -Id 1234 -Force",
    "taskkill /PID 1234 /F",
    "Get-NetTCPConnection -LocalPort 3000 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }",
    "fuser -k 3000/tcp",
    "lsof -ti :3000 | xargs kill -9",
    "kill -9 $(lsof -ti :3000)",
    "bykit port 3000 --kill",
  ])("warns (non-blocking) for raw port/process killer: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command });
    expect(decision.action).toBe("warn");
    if (decision.action === "warn") {
      expect(decision.rule).toBe("port-kill");
      expect(decision.context).toContain("conversation:devServers.list");
      expect(decision.context).toContain("conversation:devServers.stop");
      expect(decision.context).toContain("conversation:devServers.kill");
    }
  });

  it.each([
    "gh pr create --title test",
    "gh pr view 42",
    "gh pr list",
    "gh pr review 42 --approve",
    "gh pr merge 42",
    "gh pr checks 42",
    "gh pr comment 42 --body hi",
  ])("warns (non-blocking) for raw GitHub PR CLI: %s", (command) => {
    const decision = evaluatePreToolUse({ toolName: "Bash", command });
    expect(decision.action).toBe("warn");
    if (decision.action === "warn") {
      expect(decision.rule).toBe("github-pr");
      expect(decision.context).toContain("pullRequests.*");
      expect(decision.context).toContain("inbox.*");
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

describe("scripts that start their own browser", () => {
  const PYTHON =
    "from playwright.sync_api import sync_playwright\nwith sync_playwright() as p:\n    b = p.chromium.launch(channel='chrome')\n    b.new_page().goto('http://localhost:4173')";
  const NODE =
    "import { chromium } from 'playwright';\nconst b = await chromium.launch({ headless: true });";
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0))
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const project = () => {
    const cwd = mkdtempSync(join(tmpdir(), "own-browser-"));
    folders.push(cwd);
    execFileSync("git", ["init", "-q"], { cwd, windowsHide: true });
    return cwd;
  };
  const decide = (command: string, cwd?: string) =>
    evaluatePreToolUse({ toolName: "Bash", command, cwd });

  it.each([
    `@'\n${PYTHON}\n'@ | python -u -`,
    `@"\n${NODE}\n"@ | node --input-type=module -`,
    `$code = @'\n${PYTHON}\n'@\n$code | python -`,
    `$code = @'\n${PYTHON}\n'@; python -c $code`,
    `python - <<'EOF'\n${PYTHON}\nEOF`,
    `cd app && python3 <<PY\n${PYTHON}\nPY\necho done`,
    `node --input-type=module <<'JS'\n${NODE}\nJS`,
    `cat > /tmp/check.mjs <<'EOF'\n${NODE}\nEOF\nnode /tmp/check.mjs`,
    `@'\n${NODE}\n'@ | Set-Content -Encoding utf8 check.mjs; node check.mjs`,
    `cat <<'EOF' | python -\n${PYTHON}\nEOF`,
    "py -3 -c \"from playwright.sync_api import sync_playwright as s; s().start().firefox.launch_persistent_context('p')\"",
    "node -p \"require('playwright').chromium.launch()\"",
    'uv run --with playwright python -c "from playwright.sync_api import *; sync_playwright().start().webkit.launch()"',
  ])("are denied wherever the code comes from: %s", (command) => {
    expect(decide(command, tmpdir())).toMatchObject({ action: "deny", rule: "browser-adhoc" });
  });

  it("are denied as a file the agent wrote, and left alone as a file of the project", () => {
    const cwd = project();
    writeFileSync(join(cwd, "verify.py"), PYTHON);
    mkdirSync(join(cwd, "scripts"));
    writeFileSync(join(cwd, "scripts", "shots.mjs"), NODE);
    expect(decide("python verify.py", cwd)).toMatchObject({ rule: "browser-adhoc" });
    expect(decide("cd scripts && node ./shots.mjs --all", cwd)).toMatchObject({
      rule: "browser-adhoc",
    });
    execFileSync("git", ["add", "scripts/shots.mjs"], { cwd, windowsHide: true });
    expect(decide("node scripts/shots.mjs", cwd)).toEqual({ action: "allow" });
    // Nothing runs the script here.
    expect(decide("python -m py_compile verify.py", cwd)).toEqual({ action: "allow" });
    expect(decide("node --test verify.mjs; cat verify.py", cwd)).toEqual({ action: "allow" });
  });

  it.each([
    `cat > tests/home.spec.ts <<'EOF'\n${NODE}\nEOF`,
    `@'\n${PYTHON}\n'@ | Set-Content notes.md; python build.py`,
    `cat > check.mjs <<'EOF'\n${NODE}\nEOF\nnode --check other.mjs`,
    `node -e "require('fs').writeFileSync('a.spec.js', 'playwright: chromium.launch()')"`,
    "python - <<'EOF'\nimport playwright  # p.chromium.launch() needs a browser\nprint('ready')\nEOF",
    "python -c \"from playwright.sync_api import sync_playwright; print('ready')\"",
    "grep -rn 'chromium.launch(' tests | head",
    "npx playwright test --project=chromium",
    "python -m pytest tests/test_playwright.py",
    "node missing.mjs",
  ])("does not stop a command that starts no browser: %s", (command) => {
    expect(decide(command, tmpdir())).toEqual({ action: "allow" });
  });

  it("run when the command says what failed in headless.page, and only then", () => {
    const command = `python - <<'EOF'\n${PYTHON}\nEOF`;
    const refused = decide(command);
    expect(refused.action === "deny" && refused.reason).toContain("# own-browser: <what failed>");
    expect(decide(`# own-browser: headless.page cannot grant camera access\n${command}`)).toEqual({
      action: "allow",
    });
    expect(decide(`# own-browser:\n${command}`)).toMatchObject({ action: "deny" });
  });

  it("reads the folder of the command from each provider's payload", () => {
    const cwd = project();
    writeFileSync(join(cwd, "verify.py"), PYTHON);
    for (const payload of [
      { cwd, tool_name: "Bash", tool_input: { command: "python verify.py" } },
      {
        cwd: tmpdir(),
        toolCall: { name: "run_command", args: { CommandLine: "python verify.py", Cwd: cwd } },
      },
    ])
      expect(formatPreToolHookOutput("generic", JSON.stringify(payload))).toContain(
        "browser-adhoc",
      );
  });
});

describe("shell file commands while bykit is on", () => {
  const decide = (command: string, bykit = true, toolName = "Bash") =>
    evaluatePreToolUse({ toolName, command, bykit });

  it.each([
    "cat src/a.css",
    "cat src/a.css src/b.css | head -200",
    "cd app && cat package.json && ls src",
    "head -c 3000 src/index.html",
    "sed -n '1,80p' src/app.js",
    "grep -rn 'color: #' src",
    "grep -n '=> {' src/app.js 2>/dev/null",
    "rg -n total src | sort | uniq -c",
    "find . -name '*.css' -not -path './node_modules/*' | head -50",
    "for f in src/*.js; do echo $f; cat $f; done",
    'for f in a b; do\n  echo "== $f"\n  sed -n "1,40p" $f\ndone',
    'bash -c "cat src/a.css"',
    "bykit find color src; cat src/a.css",
    "git status --short; sed -n 1,40p src/a.css",
  ])("leaves the reminder about a shell read to bykit's own hook: %s", (command) => {
    expect(decide(command)).toEqual({ action: "allow" });
  });

  it.each([
    "sed -i 's/red/blue/' src/a.css",
    "sed -i.bak -e 's/red/blue/' src/a.css && node --check src/app.js",
    "sed -i 's/red/blue/' src/a.css; grep -c blue src/a.css",
    "perl -pi -e 's/red/blue/' src/a.css",
    'node -e \'const fs=require("fs");fs.writeFileSync("a.js",fs.readFileSync("a.js","utf8").replace("x","y"))\'',
    "python -c \"p='a.js';s=open(p).read();open(p,'w').write(s.replace('x','y'))\"",
    "python - <<'EOF'\ns=open('a.js').read()\nopen('a.js','w').write(s.replace('x','y'))\nEOF",
    "cat > a.js <<'EOF'\nconst a = 1;\nEOF\nsed -i 's/1/2/' a.js\nnode --check a.js",
    "cat > fix.cjs <<'EOF'\nfs.writeFileSync(f, fs.readFileSync(f).replace(a, b));\nEOF\nnode fix.cjs",
  ])("lets a shell edit run and names bykit replace: %s", (command) => {
    const decision = decide(command);
    expect(decision).toMatchObject({ action: "warn", rule: "bykit-edits" });
    if (decision.action === "warn")
      expect(decision.context).toContain("bykit replace OLD NEW PATH --apply");
    expect(decide(command, false)).toEqual({ action: "allow" });
  });

  it("keeps the bykit reminder beside another one", () => {
    const decision = decide("taskkill //PID 4120 //F; sed -i 's/1/2/' a.js");
    expect(decision).toMatchObject({ action: "warn", rule: "port-kill" });
    if (decision.action === "warn") {
      expect(decision.context).toContain("conversation:devServers.stop");
      expect(decision.context).toContain("bykit replace OLD NEW PATH --apply");
    }
  });

  it("reads a here-document as file content unless a shell runs it", () => {
    const doc = (reader: string) => `${reader} <<'EOF'\nnpx playwright open localhost:3000\nEOF`;
    expect(decide(doc("cat > NOTES.md"))).toEqual({ action: "allow" });
    expect(decide(doc("bash"))).toMatchObject({ action: "deny", rule: "browser-adhoc" });
  });

  it.each([
    "bykit read src/a.css src/b.css:10-80",
    "bykit find 'color' src | head -20",
    "cat > src/a.css <<'EOF'\nbody { color: red }\ncat file\nEOF",
    "cat a.css b.css > all.css",
    "cat data.json | node transform.mjs",
    "cat data.json | jq .items",
    'node -e \'const fs=require("fs");fs.writeFileSync("out.json",JSON.stringify({a:1}))\'',
    "cat > edit.mjs <<'EOF'\nfs.writeFileSync(f, fs.readFileSync(f).replace(a, b))\nEOF",
    "sed 's/red/blue/' src/a.css > src/b.css",
    "tail -f server.log",
    "npm test 2>&1 | tail -40",
    "git diff | grep '^+'",
    "git log --oneline | head -5",
    "grep -q ready server.log && echo ok",
    "find . -name '*.tmp' -delete",
    "find . -type f -mtime -1",
    "find . -name '*.ts' -exec wc -l {} +",
    "echo 'cat notes.txt'",
    "ls -la src",
    "node build.mjs && cat --help",
    "cat /proc/cpuinfo",
  ])("leaves work that changes no text in a file alone: %s", (command) => {
    expect(decide(command)).toEqual({ action: "allow" });
  });

  it("applies in the command hook only when the Host passed that bykit is on", async () => {
    const payload = JSON.stringify({
      tool_name: "Bash",
      tool_input: { command: "sed -i s/a/b/ a.css" },
    });
    const run = async (bykit: boolean) => {
      let text = "";
      const sink = new Writable({
        write(chunk, _encoding, done) {
          text += String(chunk);
          done();
        },
      });
      await runPreToolHookCli("claude", Readable.from([payload]), sink, bykit);
      return text;
    };
    const output = JSON.parse(await run(true)).hookSpecificOutput;
    expect(output.additionalContext).toContain("bykit replace");
    expect(output).not.toHaveProperty("permissionDecision");
    expect(await run(false)).toBe("");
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

  it("supports Antigravity protojson PreToolUse stdin/stdout contract", () => {
    const denyPayload = JSON.stringify({
      toolCall: {
        id: "toolu_01",
        name: "run_command",
        args: { CommandLine: "adb exec-out screencap -p" },
      },
      hookEventName: "PreToolUse",
    });
    const out = formatPreToolHookOutput("antigravity", denyPayload);
    expect(out).toBeDefined();
    expect(JSON.parse(out!)).toEqual({
      decision: "deny",
      reason: expect.stringContaining("conversation:devices.open"),
    });

    const warnPayload = JSON.stringify({
      toolCall: {
        id: "toolu_02",
        name: "run_command",
        args: { CommandLine: "gh pr list" },
      },
      hookEventName: "PreToolUse",
    });
    expect(formatPreToolHookOutput("antigravity", warnPayload)).toBeUndefined();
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

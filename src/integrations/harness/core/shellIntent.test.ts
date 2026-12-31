import { describe, expect, it } from "vitest";
import {
  formatShellIntent,
  inferShellIntent,
  shellCommandName,
  shellWrittenFiles,
  unwrapShellCommand,
} from "./shellIntent";

describe("shellCommandName", () => {
  it.each([
    ["cd /g/Projects/app; cat src/a.ts; git status", "cat"],
    ["cd /repo && git status --short", "git status"],
    ["git -C mobile status", "git"],
    ["CI=1 pnpm test | tail -5", "pnpm test"],
    ["npm run dev", "npm run dev"],
    ["pnpm exec vp test run a.test.ts", "vp"],
    ["/bin/zsh -lc 'cargo build --release'", "cargo build"],
    ["'C:\\tools\\Node\\node.exe' build.mjs", "node"],
    ["Get-ChildItem src", "Get-ChildItem"],
    ["sleep 5", "sleep"],
    ["for f in *.ts; do cat $f; done", undefined],
    ["Start the app", undefined],
    ["git commit -m 'unfinished", undefined],
    ["", undefined],
  ])("names %s", (command, name) => {
    expect(shellCommandName(command)).toBe(name);
  });
});

describe("inferShellIntent", () => {
  it.each([
    "Get-Content src/app.ts -TotalCount 30",
    "Get-Content -LiteralPath 'src/app.ts' -TotalCount 30",
    "get-content -Head 30 -Path src/app.ts -Encoding utf8",
    'pwsh.exe -Command "Get-Content -LiteralPath src/app.ts -Raw"',
  ])("recognizes a PowerShell file read: %s", (command) => {
    expect(inferShellIntent(command)).toEqual({ verb: "Read", path: "src/app.ts" });
  });

  it.each([
    "Get-Content src/*.ts",
    "Get-Content src/a.ts src/b.ts",
    "Get-Content -LiteralPath src/app.ts -Unknown 30",
  ])("does not invent a file target for an ambiguous PowerShell read: %s", (command) => {
    expect(inferShellIntent(command)).toBeUndefined();
  });

  it("reads a file from cat / head / sed -n", () => {
    expect(inferShellIntent("cat package.json")).toEqual({
      verb: "Read",
      path: "package.json",
    });
    expect(
      inferShellIntent(
        'cd /Users/nikolaypetkov/code/agent-terminal && ls && echo "---" && cat package.json | head -60',
      ),
    ).toEqual({ verb: "Read", path: "package.json" });
    expect(
      inferShellIntent(
        "ls src/lib/harness/ && echo \"=== preview ===\" && sed -n '1,140p' src/lib/harness/preview.ts",
      ),
    ).toEqual({
      verb: "Read",
      path: "src/lib/harness/preview.ts",
      startLine: 1,
    });
    expect(inferShellIntent("sed -n '713,1200p' src/surfaces/AgentTranscript.tsx")).toEqual({
      verb: "Read",
      path: "src/surfaces/AgentTranscript.tsx",
      startLine: 713,
    });
    expect(
      inferShellIntent(`/bin/zsh -lc "nl -ba src/lib/orchestration.ts | sed -n '1,260p'"`),
    ).toEqual({
      verb: "Read",
      path: "src/lib/orchestration.ts",
    });
    expect(
      inferShellIntent(
        `/bin/zsh -lc "sed -n '1,260p' src/surfaces/transcriptActivity.ts
sed -n '880,980p' src/surfaces/transcriptActivity.test.ts
sed -n '960,1060p' src/index.css"`,
      ),
    ).toEqual({
      verb: "Read",
      path: "src/index.css",
      startLine: 960,
    });
  });

  it("treats grep / rg as Find", () => {
    expect(
      inferShellIntent('grep -n "^function \\|^const .* = memo" src/surfaces/AgentTranscript.tsx'),
    ).toEqual({
      verb: "Find",
      query: "^function |^const .* = memo",
      path: "src/surfaces/AgentTranscript.tsx",
    });
    expect(inferShellIntent("rg -n isReadTool src/lib/harness")).toEqual({
      verb: "Find",
      query: "isReadTool",
      path: "src/lib/harness",
    });
    expect(inferShellIntent(`/bin/bash -lc "rg -n 'submissionError|hydrate' src/lib"`)).toEqual({
      verb: "Find",
      query: "submissionError|hydrate",
      path: "src/lib",
    });
    expect(
      inferShellIntent(
        `/bin/zsh -lc "rg -n \\\"function upsertTool\\\" src/lib/harness/apply.ts && sed -n '520,620p' src/lib/harness/apply.ts
rg -n \\\"mapApprovalRequest\\\" src/lib/harness/codexProtocol.test.ts | head -n 60
sed -n '560,640p' src/lib/harness/codexProtocol.test.ts"`,
      ),
    ).toEqual({
      verb: "Read",
      path: "src/lib/harness/codexProtocol.test.ts",
      startLine: 560,
    });
    expect(inferShellIntent("find src -name '*.ts'")).toEqual({
      verb: "Find",
      query: "*.ts",
      path: "src",
    });
  });

  it("lists a directory when that is all the command does", () => {
    expect(inferShellIntent("ls src/lib/harness/")).toEqual({
      verb: "List",
      path: "src/lib/harness",
    });
    expect(inferShellIntent("ls -la")).toBeUndefined();
    expect(inferShellIntent("rg --files | sed -n '1,240p'")).toEqual({
      verb: "Find",
      query: "files",
    });
  });

  it("leaves real shell as the command", () => {
    expect(inferShellIntent("git status -s")).toBeUndefined();
    expect(inferShellIntent("/bin/zsh -lc 'git status -s'")).toBeUndefined();
    expect(inferShellIntent("git diff src/surfaces/AgentTranscript.tsx")).toBeUndefined();
    expect(inferShellIntent("npm test")).toBeUndefined();
    expect(inferShellIntent("cat file && python script.py")).toBeUndefined();
    expect(inferShellIntent("cat $(echo foo)")).toBeUndefined();
    expect(inferShellIntent("python3 - <<'PY'")).toBeUndefined();
    expect(
      inferShellIntent("rm src/hooks/useActivityTicker.ts && python3 - <<'PY'"),
    ).toBeUndefined();
  });

  it("treats file-mutating bash as Edit / Write", () => {
    expect(inferShellIntent("sed -i 's/a/b/' src/app.ts")).toEqual({
      verb: "Edit",
      path: "src/app.ts",
    });
    expect(
      inferShellIntent(
        "sed -i '' 's/zen-ticker-live/zen-tool-spin/' src/surfaces/AgentTranscript.tsx",
      ),
    ).toEqual({
      verb: "Edit",
      path: "src/surfaces/AgentTranscript.tsx",
    });
    expect(inferShellIntent("cat >> src/surfaces/transcriptActivity.ts <<'TS'")).toEqual({
      verb: "Edit",
      path: "src/surfaces/transcriptActivity.ts",
    });
    expect(inferShellIntent("cat package.json > out.json")).toEqual({
      verb: "Write",
      path: "out.json",
    });
    expect(inferShellIntent("tee src/index.css")).toEqual({
      verb: "Write",
      path: "src/index.css",
    });
  });

  it("does not hang on fd redirects like 2>&1", () => {
    expect(inferShellIntent("grep foo src/app.ts 2>&1")).toEqual({
      verb: "Find",
      query: "foo",
      path: "src/app.ts",
    });
    expect(inferShellIntent("cat package.json 2>&1")).toEqual({
      verb: "Read",
      path: "package.json",
    });
    expect(inferShellIntent("git status 2>&1")).toBeUndefined();
    expect(inferShellIntent("grep foo src/app.ts 2>/dev/null")).toEqual({
      verb: "Find",
      query: "foo",
      path: "src/app.ts",
    });
  });

  it("skips already-labelled rows and huge scripts", () => {
    expect(inferShellIntent("Read src/lib/appearance.ts")).toBeUndefined();
    expect(inferShellIntent(`cat ${"a".repeat(3000)}.ts`)).toBeUndefined();
  });
});

describe("shellWrittenFiles", () => {
  it.each([
    ["cat > a.mjs <<'E'\nx => y\nE\ncd sub; cat >> b.mjs <<E\nz\nE", ["a.mjs", "sub/b.mjs"]],
    ["cd /srv/app && cd .. && echo hi > notes.md", ["/srv/notes.md"]],
    ['cat > "/g/my dir/a.ts" 2> err.log', ["/g/my dir/a.ts"]],
    ["sed -i 's/a/b/' src/app.ts; tee c.txt", ["src/app.ts", "c.txt"]],
    ["bykit replace a b x.ts y.ts src --apply", ["x.ts", "y.ts"]],
    ["bykit replace a b x.ts", []],
    [
      "bykit edit <<'E'\n*** src/a.ts\n-a\n+b\n*** create src/n.ts\nhi\n*** Update File: c.ts\n*** End Patch\nE",
      ["src/a.ts", "src/n.ts", "c.ts"],
    ],
    ["bykit edit --check <<'E'\n*** src/a.ts\n-a\n+b\nE", []],
    ['cd "$DIR"; cat > lost.ts; cat > /abs/kept.ts', ["/abs/kept.ts"]],
    ["cat a > $OUT", []],
    ["node run.mjs > report.txt 2>&1", []],
    ['pwsh -Command "cd C:\\work\\app; echo hi > a.txt"', ["C:/work/app/a.txt"]],
    ["git status", []],
  ])("reads %j", (command, files) => {
    expect(shellWrittenFiles(command)).toEqual(files);
  });
});

describe("formatShellIntent", () => {
  it("prefers a display path passed in from the transcript", () => {
    expect(
      formatShellIntent({ verb: "Read", path: "/Users/me/proj/src/app.ts" }, "src/app.ts"),
    ).toBe("Read src/app.ts");
  });
});

describe("unwrapShellCommand", () => {
  it("unwraps POSIX shells without including trailing shell arguments", () => {
    expect(unwrapShellCommand(`/bin/zsh -lc "npm test -- --run app.test.ts"`)).toBe(
      "npm test -- --run app.test.ts",
    );
    expect(unwrapShellCommand(`/bin/zsh -lc "rg -n \\"foo\\" src" ignored`)).toBe(
      'rg -n "foo" src',
    );
  });

  it("unwraps PowerShell command remainders", () => {
    expect(
      unwrapShellCommand(
        `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -NoProfile -Command 'rg -n foo src'`,
      ),
    ).toBe("rg -n foo src");
    expect(
      unwrapShellCommand(
        "powershell.exe -ExecutionPolicy Bypass -Command Get-Content package.json",
      ),
    ).toBe("Get-Content package.json");
    expect(unwrapShellCommand("pwsh -c Get-Content package.json")).toBe("Get-Content package.json");
    expect(unwrapShellCommand(`pwsh "-Command" "Get-Content package.json"`)).toBe(
      "Get-Content package.json",
    );
    expect(unwrapShellCommand(`pwsh -Command "Get-Content".ps1`)).toBe(`"Get-Content".ps1`);
    expect(unwrapShellCommand(`pwsh -Command 'Get-Date' '-Format' 'yyyy-MM-dd'`)).toBe(
      `'Get-Date' '-Format' 'yyyy-MM-dd'`,
    );
  });

  it("unwraps cmd command remainders", () => {
    expect(unwrapShellCommand(`cmd.exe /d /s /c "npm test"`)).toBe("npm test");
  });

  it("stops scanning PowerShell launcher options at -File", () => {
    expect(unwrapShellCommand(`pwsh -File script.ps1 -Mode -Command build`)).toBe(
      `pwsh -File script.ps1 -Mode -Command build`,
    );
    expect(unwrapShellCommand(`pwsh -f script.ps1 -Mode -c build`)).toBe(
      `pwsh -f script.ps1 -Mode -c build`,
    );
    expect(unwrapShellCommand(`pwsh "-File" script.ps1 "-Command" build`)).toBe(
      `pwsh "-File" script.ps1 "-Command" build`,
    );
  });

  it("leaves ordinary and incomplete commands unchanged", () => {
    expect(unwrapShellCommand("git status --short")).toBe("git status --short");
    expect(unwrapShellCommand(`pwsh -Command 'npm test`)).toBe(`pwsh -Command 'npm test`);
  });

  it("classifies read-only bykit CLI lookups while keeping bykit run/page/shot as commands", () => {
    expect(inferShellIntent("bykit read src/app.ts --lines 1:40")).toEqual({
      verb: "Read",
      path: "src/app.ts",
    });
    expect(inferShellIntent("bykit find foldableWork src/features")).toEqual({
      verb: "Find",
      query: "foldableWork",
    });
    expect(inferShellIntent("bykit symbol ActivityDock src")).toEqual({
      verb: "Find",
      query: "ActivityDock",
    });
    expect(inferShellIntent("bykit run -- pnpm exec vp build")).toBeUndefined();
    expect(inferShellIntent("bykit page http://127.0.0.1:1479/fixture.html")).toBeUndefined();
    expect(
      inferShellIntent("bykit shot http://127.0.0.1:1479/fixture.html --out a.png"),
    ).toBeUndefined();
  });
});

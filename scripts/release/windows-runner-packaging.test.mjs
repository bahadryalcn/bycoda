/** Release integration contracts, evaluated offline: never dispatches or registers a runner. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  selectWindowsRunner,
  windowsHeavyConcurrencyGroup,
  windowsSelfHostedLabels,
} from "../checks/windows-runner-policy.mjs";
import { windowsContext } from "../checks/windows-runner-policy-fixtures.mjs";

const desktop = readFileSync(
  new URL("../../.github/workflows/desktop-package.yml", import.meta.url),
  "utf8",
);
const cache = readFileSync(
  new URL("../../.github/workflows/release-cache.yml", import.meta.url),
  "utf8",
);
function job(source, name) {
  const block = new RegExp(
    `^  ${name}:\\r?\\n([\\s\\S]*?)(?=^  [a-zA-Z][a-zA-Z0-9-]*:|$(?![\\s\\S]))`,
    "m",
  ).exec(source);
  assert(block, `Missing ${name} job`);
  return block[1];
}

test("trusted stable tags, nightly and manual package callers share the guarded Windows queue", () => {
  const contexts = [
    windowsContext({ workflow: "release.yml", job: "package", ref: "refs/tags/v0.6.94" }),
    windowsContext({
      workflow: "release-candidate.yml",
      job: "package",
      eventName: "workflow_dispatch",
    }),
    windowsContext({ workflow: "nightly-candidate.yml", job: "package", eventName: "schedule" }),
    windowsContext({
      workflow: "nightly-candidate.yml",
      job: "package",
      eventName: "workflow_dispatch",
    }),
  ];
  for (const context of contexts) {
    const input = { ...context, scope: "package" };
    assert.equal(selectWindowsRunner(input).runsOn, "windows-latest");
    assert.deepEqual(selectWindowsRunner({ ...input, enabled: "true" }), {
      selfHosted: true,
      runsOn: windowsSelfHostedLabels,
      concurrencyGroup: windowsHeavyConcurrencyGroup,
      reason: "trusted-workflow-source",
    });
    for (const eventName of [
      "pull_request",
      "pull_request_target",
      "workflow_run",
      "workflow_call",
    ])
      assert.equal(selectWindowsRunner({ ...input, enabled: "true", eventName }).selfHosted, false);
    assert.equal(
      selectWindowsRunner({ ...input, enabled: "true", repository: "fork/bycoda" }).selfHosted,
      false,
    );
  }
  for (const context of [
    windowsContext({
      workflow: "desktop-package.yml",
      job: "package",
      eventName: "workflow_dispatch",
    }),
    windowsContext({
      workflow: "release.yml",
      job: "package",
      ref: "refs/tags/v0.6.94",
      eventName: "workflow_dispatch",
    }),
    windowsContext({ workflow: "release-candidate.yml", job: "package" }),
    windowsContext({
      workflow: "release-candidate.yml",
      job: "package",
      ref: "refs/heads/feature",
      eventName: "workflow_dispatch",
    }),
  ])
    assert.equal(
      selectWindowsRunner({ ...context, scope: "package", enabled: "true" }).selfHosted,
      false,
    );
});

test("cache warming only accepts the trusted default branch and shares the package queue", () => {
  for (const eventName of ["push", "workflow_dispatch"]) {
    const context = windowsContext({ workflow: "release-cache.yml", job: "warm", eventName });
    assert.equal(
      selectWindowsRunner({ ...context, scope: "release-cache", enabled: "true" }).concurrencyGroup,
      windowsHeavyConcurrencyGroup,
    );
    for (const mutation of [
      { eventName: "pull_request" },
      { eventName: "schedule" },
      { workflowSha: "b".repeat(40) },
      { repositoryId: "1" },
      { ref: "refs/heads/feature" },
    ])
      assert.equal(
        selectWindowsRunner({ ...context, ...mutation, scope: "release-cache", enabled: "true" })
          .selfHosted,
        false,
      );
  }
});

test("hosted planning cannot execute package source or supply signing secrets", () => {
  for (const [source, scope] of [
    [desktop, "package"],
    [cache, "release-cache"],
  ]) {
    const planning = job(source, "windows-route");
    assert.match(planning, /runs-on: ubuntu-latest/);
    assert.match(planning, /ref: \$\{\{ github\.workflow_sha \}\}/);
    assert.match(planning, /persist-credentials: false/);
    assert.match(planning, /install: "false"/);
    assert.match(
      planning,
      /WINDOWS_SELF_HOSTED_OPT_IN: \$\{\{ vars\.BYCODA_WINDOWS_SELF_HOSTED \}\}/,
    );
    assert(planning.includes(`windows-runner-policy.mjs --scope ${scope} --github-output`));
    assert(!/secrets\.|pnpm (?:exec|install|run)|inputs\.expected-sha|self-hosted/.test(planning));
  }
});

test("Windows package and warm jobs require isolation, clean checkouts and noncancelling bounded queues", () => {
  for (const [source, name, platform] of [
    [desktop, "package", "windows-x64"],
    [cache, "warm", "windows-latest"],
  ]) {
    const heavy = job(source, name);
    assert.match(
      heavy,
      name === "package" ? /needs: \[windows-route, common-build\]/ : /needs: windows-route/,
    );
    assert(
      heavy.includes(
        `matrix.platform == '${platform}' && fromJSON(needs.windows-route.outputs.windows_runs_on)`,
      ),
    );
    assert.match(
      heavy,
      /concurrency:[\s\S]*windows_self_hosted == 'true'[\s\S]*windows_concurrency_group[\s\S]*cancel-in-progress: false/,
    );
    // GitHub refuses a called workflow whose jobs set concurrency.queue, so only the
    // standalone warm job queues; the called package job waits in its group instead.
    if (name === "package") assert(!/^\s+queue:/m.test(heavy));
    else assert.match(heavy, /cancel-in-progress: false\r?\n\s+queue: max/);
    assert.match(heavy, /-Mode Verify -Purpose package -ExportEnvironment/);
    assert(heavy.indexOf("-Purpose package") < heavy.indexOf("uses: dtolnay/rust-toolchain@"));
    assert.match(
      heavy,
      /uses: Swatinem\/rust-cache@[^\r\n]+\r?\n\s+if: matrix\.platform != 'windows[^']*' \|\| needs\.windows-route\.outputs\.windows_self_hosted != 'true'/,
    );
    assert(
      !/clean: false|ACTIONS_RUNNER_HOOK_JOB_STARTED:|windows-runner\.ps1[^\r\n]+-(?:Register|Run)|continue-on-error:/.test(
        heavy,
      ),
    );
  }
  // All non-Windows variants retain the matrix's hosted runner fallback.
  assert.match(
    desktop,
    /fromJSON\(needs\.windows-route\.outputs\.windows_runs_on\) \|\| matrix\.runner/,
  );
  assert.match(
    cache,
    /fromJSON\(needs\.windows-route\.outputs\.windows_runs_on\) \|\| matrix\.platform/,
  );
});

test("routing preserves signed-tag, immutable-source and actual native-smoke publication prerequisites", () => {
  const planningGate = job(desktop, "windows-route").match(
    /    if: >-\r?\n([\s\S]*?)    runs-on:/,
  )?.[1];
  const packageGate = job(desktop, "package").match(/    if: >-\r?\n([\s\S]*?)    strategy:/)?.[1];
  assert.equal(planningGate, packageGate);
  assert.match(
    packageGate,
    /inputs\.channel == 'stable' && github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/,
  );
  assert.match(
    packageGate,
    /inputs\.channel != 'stable' && \(github\.event_name == 'workflow_dispatch' \|\| github\.event_name == 'schedule'\)/,
  );
  assert.match(
    packageGate,
    /inputs\.channel == 'preview' && github\.event_name == 'workflow_run' && github\.ref == 'refs\/heads\/main'/,
  );
  const heavy = job(desktop, "package");
  assert.match(heavy, /ref: \$\{\{ inputs\.expected-sha \}\}/);
  assert.match(heavy, /ref: \$\{\{ inputs\.tooling-sha \|\| github\.workflow_sha \}\}/);
  assert.match(heavy, /assert\.equal\(candidate\.sha,process\.env\.EXPECTED_SHA\)/);
  assert.match(heavy, /prepare-candidate\.mjs --verify/);
  assert.match(heavy, /cargo_target=\(--cargo-target-dir "\$CARGO_TARGET_DIR"\)/);
  assert.match(
    heavy,
    /if: inputs\.channel == 'stable' \|\| inputs\.channel == 'preview'\r?\n[\s\S]*?TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/,
  );
  assert.match(
    heavy,
    /if: inputs\.channel != 'stable' && inputs\.channel != 'preview'\r?\n(?:[ \t]+(?!run:)[^\r\n]*\r?\n)*?[ \t]+run: pnpm exec tauri build/,
  );
  assert(heavy.indexOf("package-smoke.mjs") < heavy.indexOf("package-manifest.mjs attach-smoke"));
  assert(
    heavy.indexOf("package-manifest.mjs attach-smoke") <
      heavy.indexOf("uses: actions/upload-artifact@"),
  );
  assert.match(heavy, /\.json\.evidence\/\*\*/);
});

test("the cached desktop helper is still verified, and only main can store one", () => {
  const heavy = job(desktop, "package");
  const restore = heavy.indexOf("id: helper-cache");
  const prepare = heavy.indexOf("run: node scripts/setup/agent-desktop.mjs --prepare");
  const save = heavy.indexOf("uses: actions/cache/save@");
  assert(restore > 0 && restore < prepare && prepare < save);
  assert(save < heavy.indexOf("node host/package.mjs"), "signing must not reach the cached copy");
  assert.match(
    heavy.slice(save),
    /^[^\n]+\n[^\n]+\n\s+if: [^\n]+github\.ref == 'refs\/heads\/main'/,
  );
  const keys = [...heavy.matchAll(/key: (desktop-helper-[^\r\n]+)/g)].map(([, key]) => key);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert(keys[0].includes("hashFiles('scripts/setup/agent-desktop.mjs')"));
});

test("portable Windows Host archives receive source-bound launchers from an admitted Windows build", () => {
  const launchers = job(desktop, "windows-launchers");
  assert.match(launchers, /if: inputs\.channel == 'stable'/);
  assert.match(launchers, /fromJSON\(needs\.windows-route\.outputs\.windows_runs_on\)/);
  assert.match(launchers, /-Mode Verify -Purpose package -ExportEnvironment/);
  assert(
    launchers.indexOf("-Purpose package") < launchers.indexOf("uses: dtolnay/rust-toolchain@"),
  );
  assert.match(launchers, /targets: x86_64-pc-windows-msvc,aarch64-pc-windows-msvc/);
  assert.match(launchers, /host-service-launcher\.mjs --target \$target --output/);
  assert.match(launchers, /prepare-candidate\.mjs --verify/);
  const portable = job(desktop, "host-packages");
  assert.match(portable, /needs: \[common-build, windows-launchers\]/);
  assert.match(portable, /name: host-service-launchers-\$\{\{ inputs\.expected-sha \}\}/);
  assert.match(
    portable,
    /node host\/package\.mjs --all --host-launcher-dir temp\/build\/host-launcher/,
  );
});

test("a late preview run for an older commit cannot cancel the tip's preview", () => {
  const preview = readFileSync(
    new URL("../../.github/workflows/preview.yml", import.meta.url),
    "utf8",
  );
  const top = /^concurrency:\r?\n((?:^ {2}.*\r?\n)+)/m.exec(preview)?.[1] ?? "";
  assert.match(
    top,
    /group: preview-\$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/,
  );
  assert.match(top, /cancel-in-progress: false/);
  const publish = job(preview, "publish");
  assert.match(
    publish,
    /concurrency:\r?\n\s+group: preview-publish\r?\n\s+cancel-in-progress: false/,
  );
  assert.doesNotMatch(preview, /cancel-in-progress: true/);
});

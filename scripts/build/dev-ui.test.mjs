import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { resolveDebugBinary, resolveVitePort, waitForDevServer } from "./dev-ui.mjs";

test("resolveVitePort defaults to 1420 and validates overrides", () => {
  assert.equal(resolveVitePort({}), 1420);
  assert.equal(resolveVitePort({ BYCODA_VITE_PORT: "1520" }), 1520);
  assert.throws(() => resolveVitePort({ BYCODA_VITE_PORT: "80" }), /Invalid BYCODA_VITE_PORT/);
  assert.throws(() => resolveVitePort({ BYCODA_VITE_PORT: "abc" }), /Invalid BYCODA_VITE_PORT/);
});

test("resolveDebugBinary selects platform binary and honors CARGO_TARGET_DIR", () => {
  const root = resolve("/workspace");
  assert.equal(
    resolveDebugBinary(root, { platform: "win32", env: {} }),
    join(root, "src-tauri", "target", "debug", "bycoda.exe"),
  );
  assert.equal(
    resolveDebugBinary(root, { platform: "darwin", env: {} }),
    join(root, "src-tauri", "target", "debug", "bycoda"),
  );
  assert.equal(
    resolveDebugBinary(root, { platform: "linux", env: { CARGO_TARGET_DIR: "custom-target" } }),
    join(resolve(root, "custom-target"), "debug", "bycoda"),
  );
});

test("waitForDevServer retries until ready and aborts if server exits", async () => {
  let attempts = 0;
  await waitForDevServer("http://localhost:1420", {
    pollMs: 1,
    timeoutMs: 500,
    probe: async () => {
      attempts += 1;
      return attempts >= 2;
    },
  });
  assert.equal(attempts, 2);

  await assert.rejects(
    waitForDevServer("http://127.0.0.1:1420", {
      pollMs: 1,
      timeoutMs: 500,
      isAborted: () => true,
      probe: async () => false,
    }),
    /exited before becoming ready/,
  );
});

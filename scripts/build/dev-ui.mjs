#!/usr/bin/env node
/**
 * pnpm dev:ui [--build]
 * Starts HMR-enabled Vite (`vp dev`) and launches the already-compiled debug
 * desktop binary directly, skipping Cargo and reusing the live local Host.
 * If the debug binary does not exist yet (or `--build` is passed), builds it
 * once with `cargo build --no-default-features`.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_PORT = 1420;
const READY_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 250;

export function resolveVitePort(env = process.env) {
  const raw = env.BYCODA_VITE_PORT;
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid BYCODA_VITE_PORT: ${raw}`);
  }
  return port;
}

export function resolveDebugBinary(root, { platform = process.platform, env = process.env } = {}) {
  const targetDir = env.CARGO_TARGET_DIR
    ? resolve(root, env.CARGO_TARGET_DIR)
    : join(root, "src-tauri", "target");
  const binaryName = platform === "win32" ? "bycoda.exe" : "bycoda";
  return join(targetDir, "debug", binaryName);
}

export async function waitForDevServer(
  url,
  {
    timeoutMs = READY_TIMEOUT_MS,
    pollMs = POLL_INTERVAL_MS,
    probe = async (target) => (await fetch(target, { signal: AbortSignal.timeout(800) })).ok,
    isAborted = () => false,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isAborted()) {
      throw new Error("Vite dev server exited before becoming ready");
    }
    try {
      if (await probe(url)) return;
    } catch {
      // Server still starting up.
    }
    await new Promise((done) => setTimeout(done, pollMs));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

function runCargoBuild(root) {
  return new Promise((resolveBuild, rejectBuild) => {
    const child = spawn(
      "cargo",
      ["build", "--manifest-path", join(root, "src-tauri", "Cargo.toml"), "--no-default-features"],
      { cwd: root, env: process.env, stdio: "inherit" },
    );
    child.on("error", rejectBuild);
    child.on("close", (code) => {
      if (code === 0) resolveBuild();
      else rejectBuild(new Error(`cargo build failed with exit code ${code ?? "unknown"}`));
    });
  });
}

function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // Already exited.
  }
}

async function main(argv = process.argv.slice(2)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const forceBuild = argv.includes("--build");
  const port = resolveVitePort(process.env);
  const devUrl = `http://localhost:${port}`;
  const binary = resolveDebugBinary(root);

  if (forceBuild || !existsSync(binary)) {
    console.log(
      forceBuild
        ? "Building debug desktop binary (--build)..."
        : `Debug desktop binary not found at ${binary}; building once...`,
    );
    await runCargoBuild(root);
  }

  const vpEntry = join(root, "node_modules", "vite-plus", "bin", "vp");
  const vite = spawn(process.execPath, [vpEntry, "dev"], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });

  let app = null;
  let stopping = false;
  const shutdown = (code = 0) => {
    if (stopping) return;
    stopping = true;
    stopChild(app);
    stopChild(vite);
    process.exitCode = code;
  };

  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));

  vite.on("close", (code) => {
    if (!stopping) shutdown(code ?? 0);
  });

  try {
    await waitForDevServer(devUrl, {
      isAborted: () => vite.exitCode !== null || vite.signalCode !== null,
    });
  } catch (error) {
    shutdown(1);
    throw error;
  }

  console.log(`Launching ${binary} against ${devUrl} (HMR enabled, live Host)`);
  app = spawn(binary, [], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });
  app.on("error", (error) => {
    console.error(`Failed to launch desktop binary: ${error.message}`);
    shutdown(1);
  });
  app.on("close", (code) => {
    shutdown(code ?? 0);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

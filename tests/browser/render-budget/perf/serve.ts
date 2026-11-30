import {
  createReadStream,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import os from "node:os";
import path, { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer as createViteServer, type ViteDevServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repository = path.resolve(here, "../../../..");
const configFile = join(here, "vite.perf.config.ts");
export const FIXTURE_PATH = "/tests/browser/render-budget/perf/fixture.html";
export const SCAN_FIXTURE_PATH = "/tests/browser/render-budget/perf/fixture-scan.html";

export type Served = {
  origin: string;
  /** Page that loads the fixture in this mode. */
  path: string;
  mode: "production" | "development+react-scan";
  buildDirectory?: string;
  buildSeconds?: number;
  close: () => Promise<void>;
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".png": "image/png",
};

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // Port 0: the OS hands out a free port; the server only ever binds loopback.
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
  });
}

/** Serves one built folder on 127.0.0.1. No directory listing, no path outside the folder. */
async function serveStatic(
  directory: string,
): Promise<{ origin: string; close: () => Promise<void> }> {
  const root = path.resolve(directory);
  const server = createHttpServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const target = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!target.startsWith(root + sep) || !existsSync(target) || !statSync(target).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(target)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    createReadStream(target).pipe(response);
  });
  const port = await listen(server);
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}

/** A minified production build of the fixture, served from a temp folder this function creates. */
export async function serveProduction(
  /** An owner-supplied folder is kept; without one a temp folder is made and removed on close. */
  directory: string | undefined,
  rebuild: boolean,
  stamp: object,
): Promise<Served> {
  const buildDirectory = directory ?? mkdtempSync(join(tmpdir(), "bycoda-perf-h2-"));
  const created = !directory;
  let buildSeconds: number | undefined;
  if (rebuild) {
    // The build is background work next to whatever else runs on this machine; it must not set the pace.
    try {
      os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* priority is a courtesy */
    }
    const started = performance.now();
    const cacheDir = mkdtempSync(join(tmpdir(), "bycoda-perf-h2-cache-"));
    try {
      await build({
        configFile,
        mode: "production",
        build: { outDir: buildDirectory, emptyOutDir: true },
        cacheDir,
      });
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
    buildSeconds = (performance.now() - started) / 1000;
    writeBuildStamp(buildDirectory, stamp);
    try {
      os.setPriority(process.pid, os.constants.priority.PRIORITY_NORMAL);
    } catch {
      /* see above */
    }
  }
  const served = await serveStatic(buildDirectory);
  return {
    origin: served.origin,
    path: FIXTURE_PATH,
    mode: "production",
    buildDirectory,
    buildSeconds,
    close: async () => {
      await served.close();
      if (created) rmSync(buildDirectory, { recursive: true, force: true });
    },
  };
}

/** The Vite dev server with react-scan, for the separate render-count pass only. */
export async function serveScan(): Promise<Served> {
  const cacheDir = mkdtempSync(join(tmpdir(), "bycoda-perf-h2-scan-"));
  const server: ViteDevServer = await createViteServer({
    configFile,
    mode: "scan",
    cacheDir,
    server: { host: "127.0.0.1", port: 0, strictPort: false, open: false, hmr: false, watch: null },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Dev server has no port");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    path: SCAN_FIXTURE_PATH,
    mode: "development+react-scan",
    close: async () => {
      await server.close();
      rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

/** Stamp that says which source a build was made from, so a reused build is never mistaken for another. */
export function writeBuildStamp(directory: string, stamp: object) {
  writeFileSync(join(directory, "harness-build.json"), JSON.stringify(stamp, null, 2));
}
export function readBuildStamp(directory: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(join(directory, "harness-build.json"), "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return undefined;
  }
}

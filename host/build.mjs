import { build } from "esbuild";
import { copyFile } from "node:fs/promises";
import ts from "@typescript/typescript6";
import { spokenCatalogs } from "./assistant/voice/spoken-catalogs.mjs";
import { planLib } from "./mcp/hub/plan-lib.mjs";

const options = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    // Bundled CommonJS dependencies such as ws still load Node builtins.
    js: "import { createRequire as __bycodaCreateRequire } from 'node:module'; var require = __bycodaCreateRequire(import.meta.url);",
  },
  loader: { ".ps1": "text", ".md": "text" },
  define: {
    "import.meta.hot": "undefined",
    __BYCODA_HOST_BUNDLE__: "true",
    __BYCODA_SPOKEN_CATALOGS__: JSON.stringify(spokenCatalogs()),
  },
  sourcemap: true,
  // Optional in `debug`; without this a node_modules folder above the checkout gets bundled.
  external: ["supports-color"],
};
await build({
  ...options,
  entryPoints: [
    { in: "host/cli.ts", out: "bycoda-host" },
    { in: "host/mcp-entry.ts", out: "host" },
    { in: "host/workspace-cleanup-worker.mjs", out: "workspace-cleanup-worker" },
    { in: "host/store-worker.mjs", out: "store-worker" },
    { in: "host/storage/snapshot-worker.mjs", out: "snapshot-worker" },
    { in: "host/providers/antigravity-usage-worker.mjs", out: "antigravity-usage-worker" },
    { in: "host/social/audience/audience-sheet-worker.mjs", out: "audience-sheet-worker" },
    { in: "host/attachments/image-preview-worker.mjs", out: "image-preview-worker" },
    { in: "host/personal/untrusted/personal-worker.mjs", out: "personal-worker" },
    { in: "host/session-read-helper.mjs", out: "session-read-helper" },
    // Uploaded to SSH device hosts: the same device code, served over one ssh stdio session.
    { in: "host/devices/ssh/device-runner-entry.ts", out: "device-runner" },
  ],
  outdir: "build/host",
  outExtension: { ".js": ".mjs" },
});
// TypeScript's CommonJS compiler expects these paths even with a virtual compiler host.
await build({
  ...options,
  entryPoints: [{ in: "host/mcp/hub/plan-worker.mjs", out: "plan-worker" }],
  outdir: "build/host",
  outExtension: { ".js": ".mjs" },
  banner: {
    js:
      options.banner.js +
      " const __filename = import.meta.filename, __dirname = import.meta.dirname;",
  },
  define: { ...options.define, __BYCODA_PLAN_LIB__: JSON.stringify(planLib(ts)) },
});
await copyFile("host/provider-guard.mjs", "build/host/provider-guard.mjs");

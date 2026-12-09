import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { build } from "esbuild";
import { format } from "oxfmt";
import { fmt } from "./lint-config.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const manifestPath = "src/shared/model/host-contracts/generated/manifest.json";
const target = resolve(root, manifestPath);
const releasedTarget = resolve(
  root,
  "src/shared/model/host-contracts/generated/released-results.json",
);
// Strictly parsed shapes outside method results that installed clients read.
const RELEASED_SCHEMAS = [
  "sessionSummary",
  "sessionView",
  "sessionSyncResponse",
  "subscriptionEvent",
  "response",
  "commandReceipt",
  "bulkDescriptor",
  "bulkResult",
];
const [mode, revision, ...extra] = process.argv.slice(2);
const write = mode === "--write";
const freeze = mode === "--freeze-released";
if (extra.length || (mode && !write && !freeze) || freeze !== Boolean(revision))
  throw new Error(
    "Usage: node scripts/checks/check-host-contracts.mjs [--write | --freeze-released <revision>]",
  );

const { printWidth, tabWidth, endOfLine } = fmt;
async function formatJson(path, value) {
  const formatted = await format(path, JSON.stringify(value), { printWidth, tabWidth, endOfLine });
  if (formatted.errors.length) throw new Error(`${path} could not be formatted.`);
  return formatted.code;
}

const sha256 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Freezes the result shapes of the desktop revision the shipped mobile build is pinned to;
// released-wire.test.ts compares the current contracts against it.
if (freeze) {
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60000,
      windowsHide: true,
    });
  const commit = git(["rev-parse", "--verify", `${revision}^{commit}`]).trim();
  const released = JSON.parse(git(["show", `${commit}:${manifestPath}`]));
  const results = Object.fromEntries(
    Object.entries(released.methods).map(([method, definition]) => [
      method,
      sha256(definition.result),
    ]),
  );
  const schemas = Object.fromEntries(
    RELEASED_SCHEMAS.map((name) => {
      if (!released.schemas[name]) throw new Error(`Released manifest has no schema ${name}.`);
      return [name, sha256(released.schemas[name])];
    }),
  );
  await writeFile(
    releasedTarget,
    await formatJson(releasedTarget, { revision: commit, results, schemas }),
  );
  console.log(`Froze ${Object.keys(results).length} released results at ${commit.slice(0, 12)}.`);
  process.exit(0);
}

// Bundle only the pure schema source in memory: no app/Host outputs are changed.
const built = await build({
  absWorkingDir: root,
  entryPoints: ["src/shared/model/host-contracts/index.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  write: false,
  logLevel: "silent",
});
const source = Buffer.from(built.outputFiles[0].contents).toString("base64");
let manifest;
try {
  const { exportHostContractManifest } = await import(`data:text/javascript;base64,${source}`);
  manifest = exportHostContractManifest();
} catch (error) {
  // An uncaught data-URL stack prints the entire bundled source for each frame.
  console.error(
    `Host contract export failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  process.exit(1);
}
const schemaHash = sha256(manifest);
const expected = await formatJson(target, { ...manifest, schemaHash });

if (write) {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, expected);
  console.log(`Generated Host schema manifest ${schemaHash.slice(0, 12)}.`);
} else {
  let actual;
  try {
    actual = await readFile(target, "utf8");
  } catch {
    throw new Error("Host schema manifest is missing. Run check:host-contracts:write.");
  }
  if (actual !== expected)
    throw new Error("Host schema manifest is stale. Regenerate it and review the contract diff.");
  console.log(`Host schema manifest is current (${schemaHash.slice(0, 12)}).`);
}

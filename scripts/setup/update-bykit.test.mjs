import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BYKIT_PIN } from "./bykit.mjs";
import {
  compareVersions,
  main,
  pinFromChecksums,
  rewritePin,
  updateChangelog,
} from "./update-bykit.mjs";

const sums = (version) =>
  Object.entries(BYKIT_PIN.targets)
    .map(([target, { triple }], index) => {
      const extension = target.startsWith("win32-") ? "zip" : "tar.gz";
      return `${String(index + 1).repeat(64)}  bykit-v${version}-${triple}.${extension}`;
    })
    .join("\n");

test("versions compare by number, not by text", () => {
  assert.ok(compareVersions("0.3.10", "0.3.9") > 0);
  assert.ok(compareVersions("0.3.2", "0.4.0") < 0);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
});

test("SHA256SUMS gives one checksum per pinned target", () => {
  const pin = pinFromChecksums(`${sums("9.9.9")}\n`, "9.9.9");
  assert.equal(pin.version, "9.9.9");
  assert.deepEqual(Object.keys(pin.targets), Object.keys(BYKIT_PIN.targets));
  assert.equal(pin.targets["darwin-arm64"].sha256, "1".repeat(64));
  assert.equal(pin.targets["win32-x64"].sha256, "4".repeat(64));
});

test("a release without every target is refused", () => {
  const partial = sums("9.9.9").split("\n").slice(1).join("\n");
  assert.throws(() => pinFromChecksums(partial, "9.9.9"), /has no bykit-v9\.9\.9-aarch64/);
  assert.throws(() => pinFromChecksums("not a checksum line", "9.9.9"), /Malformed/);
  assert.throws(() => pinFromChecksums(sums("9.9.9"), "latest"), /Not a bykit version/);
});

test("the pin file is rewritten in place and keeps everything else", async () => {
  const source = await readFile(new URL("./bykit.mjs", import.meta.url), "utf8");
  const pin = pinFromChecksums(sums("9.9.9"), "9.9.9");
  const next = rewritePin(source, pin);
  assert.match(next, /version: "9\.9\.9"/);
  for (const { sha256 } of Object.values(pin.targets)) assert.ok(next.includes(sha256));
  assert.equal(next.split("\n").length, source.split("\n").length);
  assert.equal(rewritePin(next, BYKIT_PIN), source);
});

test("--check reports a newer release without touching the pin", async (t) => {
  t.mock.method(console, "log", () => {});
  const fetcher = async () => Response.json({ tag_name: "v99.0.0" });
  const result = await main(["--check"], fetcher);
  assert.deepEqual(result, {
    current: BYKIT_PIN.version,
    version: "99.0.0",
    changed: false,
    newer: true,
  });
});

test("updateChangelog inserts a Changed entry under [Unreleased] cleanly", () => {
  const empty = "# Changelog\n\n## [Unreleased]\n\n## [0.7.49]\n";
  assert.equal(
    updateChangelog(empty, "0.3.6"),
    "# Changelog\n\n## [Unreleased]\n\n### Changed\n\n- The Host bundles Bykit 0.3.6.\n\n## [0.7.49]\n",
  );
  const existing =
    "# Changelog\n\n## [Unreleased]\n\n### Changed\n\n- Existing note.\n\n## [0.7.49]\n";
  assert.equal(
    updateChangelog(existing, "0.3.6"),
    "# Changelog\n\n## [Unreleased]\n\n### Changed\n\n- The Host bundles Bykit 0.3.6.\n- Existing note.\n\n## [0.7.49]\n",
  );
  assert.equal(
    updateChangelog(updateChangelog(empty, "0.3.6"), "0.3.6"),
    updateChangelog(empty, "0.3.6"),
  );
});

#!/usr/bin/env node
/**
 * Moves the bykit pin in scripts/setup/bykit.mjs to a published release.
 *
 *   node scripts/setup/update-bykit.mjs            latest release
 *   node scripts/setup/update-bykit.mjs 0.3.3      that release
 *   node scripts/setup/update-bykit.mjs --check    exit 1 when a newer release exists
 *   node scripts/setup/update-bykit.mjs --changelog  also add an [Unreleased] entry
 *
 * The new checksums come from the release's SHA256SUMS, and every archive is downloaded
 * and verified against them before the pin file changes.
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { BYKIT_PIN, readBykitArchive } from "./bykit.mjs";

const PIN_FILE = fileURLToPath(new URL("./bykit.mjs", import.meta.url));
const CHANGELOG_FILE = fileURLToPath(new URL("../../CHANGELOG.md", import.meta.url));
const VERSION = /^\d+\.\d+\.\d+$/;

/** Splits a version into numbers; a later release compares greater. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The pin for `version`, with one checksum per target read from a SHA256SUMS text. */
export function pinFromChecksums(text, version, base = BYKIT_PIN) {
  if (!VERSION.test(version)) throw new Error(`Not a bykit version: ${version}`);
  const sums = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (!match) throw new Error(`Malformed SHA256SUMS line: ${line}`);
    sums.set(match[2], match[1].toLowerCase());
  }
  const targets = {};
  for (const [target, entry] of Object.entries(base.targets)) {
    const extension = target.startsWith("win32-") ? "zip" : "tar.gz";
    const name = `bykit-v${version}-${entry.triple}.${extension}`;
    const sha256 = sums.get(name);
    if (!sha256) throw new Error(`SHA256SUMS of bykit ${version} has no ${name}`);
    targets[target] = { triple: entry.triple, sha256 };
  }
  return { version, repository: base.repository, targets };
}

/** The pin file's source with its version and checksums replaced; every value must be found once. */
export function rewritePin(source, pin) {
  const replaceOnce = (text, pattern, value, what) => {
    let count = 0;
    const next = text.replace(pattern, (...groups) => {
      count++;
      return `${groups[1]}${value}${groups[3]}`;
    });
    if (count !== 1) throw new Error(`Found ${count} places for ${what} in the pin file`);
    return next;
  };
  let next = replaceOnce(source, /(\bversion: ")([^"]*)(")/g, pin.version, "the version");
  for (const [target, { triple, sha256 }] of Object.entries(pin.targets)) {
    const escaped = triple.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = replaceOnce(
      next,
      new RegExp(`(triple: "${escaped}",\\s*sha256: ")([^"]*)(")`, "g"),
      sha256,
      `the ${target} checksum`,
    );
  }
  return next;
}

/** Inserts a concise Unreleased -> Changed entry for the bundled bykit version, if absent. */
export function updateChangelog(source, version) {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  const unreleasedIndex = lines.findIndex((line) => line.trim() === "## [Unreleased]");
  if (unreleasedIndex === -1) return source;
  let nextReleaseIndex = lines.findIndex(
    (line, index) => index > unreleasedIndex && line.startsWith("## ["),
  );
  if (nextReleaseIndex === -1) nextReleaseIndex = lines.length;
  const entry = `- The Host bundles Bykit ${version}.`;
  const section = lines.slice(unreleasedIndex + 1, nextReleaseIndex);
  if (
    section.some((line) => line.includes(`Bykit ${version}`) || line.includes(`bykit ${version}`))
  )
    return source;
  const changedOffset = section.findIndex((line) => line.trim() === "### Changed");
  if (changedOffset !== -1) {
    let insertAt = unreleasedIndex + 1 + changedOffset + 1;
    while (insertAt < nextReleaseIndex && lines[insertAt].trim() === "") insertAt++;
    lines.splice(insertAt, 0, entry);
  } else {
    let insertAt = nextReleaseIndex;
    while (insertAt > unreleasedIndex + 1 && lines[insertAt - 1].trim() === "") insertAt--;
    lines.splice(insertAt, 0, "", "### Changed", "", entry);
  }
  return lines.join(eol);
}

function headers() {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  return {
    accept: "application/vnd.github+json",
    "user-agent": "bycoda-bykit-update",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

async function latestVersion(fetcher) {
  const repo = new URL(BYKIT_PIN.repository).pathname.replace(/^\/|\/$/g, "");
  const response = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: headers(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(`Could not read the latest bykit release: HTTP ${response.status}`);
  const tag = String((await response.json()).tag_name ?? "");
  const version = tag.replace(/^v/, "");
  if (!VERSION.test(version))
    throw new Error(`The latest bykit release has an unexpected tag: ${tag}`);
  return version;
}

async function checksums(version, fetcher) {
  const url = `${BYKIT_PIN.repository}/releases/download/v${version}/SHA256SUMS`;
  const response = await fetcher(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
  return response.text();
}

export async function main(args = process.argv.slice(2), fetcher = fetch) {
  const check = args.includes("--check");
  const changelog = args.includes("--changelog");
  const requested = args.find((arg) => !arg.startsWith("--"));
  const version = requested?.replace(/^v/, "") ?? (await latestVersion(fetcher));
  if (!VERSION.test(version)) throw new Error(`Not a bykit version: ${requested}`);
  const current = BYKIT_PIN.version;
  if (check) {
    const newer = compareVersions(version, current) > 0;
    console.log(
      newer ? `bykit ${version} is out; the pin is ${current}.` : `bykit ${current} is current.`,
    );
    return { current, version, changed: false, newer };
  }
  if (version === current) {
    console.log(`bykit is already pinned to ${current}.`);
    return { current, version, changed: false };
  }
  const pin = pinFromChecksums(await checksums(version, fetcher), version);
  for (const target of Object.keys(pin.targets)) {
    await readBykitArchive({ target, pin, fetcher });
    console.log(`verified ${target}`);
  }
  const source = await readFile(PIN_FILE, "utf8");
  await writeFile(PIN_FILE, rewritePin(source, pin));
  if (changelog) {
    const log = await readFile(CHANGELOG_FILE, "utf8");
    const updated = updateChangelog(log, version);
    if (updated !== log) await writeFile(CHANGELOG_FILE, updated);
  }
  console.log(
    changelog
      ? `bykit pin: ${current} -> ${version} (CHANGELOG.md updated).`
      : `bykit pin: ${current} -> ${version}. Describe the change under [Unreleased] in CHANGELOG.md.`,
  );
  return { current, version, changed: true };
}

if (import.meta.main) {
  main().then(
    (result) => {
      if (result.newer) process.exitCode = 1;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    },
  );
}

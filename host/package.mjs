import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  // oxlint-disable-next-line no-restricted-imports -- these build outputs are staged and validated before delivery; this script writes no live Host state.
  writeFile,
  chmod,
  copyFile,
  cp,
  readdir,
  rm,
  utimes,
  lstat,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join, dirname } from "node:path";
import { createTarArchive, extractTarMembers } from "./package-archive.mjs";
import { readBuildIdentity } from "../scripts/build/build-info.mjs";
import { readDesktopHelper, copyDesktopHelperBundle } from "../scripts/setup/agent-desktop.mjs";
import { readCuaDriver, copyCuaDriverBundle } from "../scripts/setup/cua-driver.mjs";
import { BYKIT_PIN, copyBykit, hasBykitTarget, readBykitArchive } from "../scripts/setup/bykit.mjs";
import {
  signDesktopHelperBundle,
  signStandaloneExecutable,
} from "../scripts/release/sign-desktop-helper.mjs";
import { copyHostPty } from "../scripts/build/host-pty.mjs";
import {
  buildHostServiceLauncher,
  copyHostServiceLauncher,
  readHostServiceLauncher,
} from "../scripts/build/host-service-launcher.mjs";
import {
  admissionSourceFingerprint,
  assertAdmissionPackagingSeparation,
  copyAdmissionBundle,
  readAdmissionBundle,
  smokeAdmissionBundle,
  validateAdmissionPackageDestination,
} from "../scripts/build/physical-store-admission.mjs";
import {
  assertGuardianPackagingSeparation,
  copyGuardianBundle,
  guardianManifestName,
  guardianSourceFingerprint,
  readGuardianBundle,
} from "../scripts/build/provider-guardian.mjs";

// Official Node release checksums, pinned so release builds are reproducible.
// https://nodejs.org/dist/v26.13.1/SHASUMS256.txt
const nodeVersion = "26.13.1";
const runtimes = {
  "darwin-arm64": "aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735",
  "darwin-x64": "82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f",
  "linux-arm64": "80a330b35415382878df18d41afbd106ea89bfb3be0087d6608e289a14c5cc7d",
  "linux-x64": "518674de2b621728a5e4486f5fb3b7d2900bb3cc4aa97969edaa463db99f9778",
  "win32-x64": "e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7",
  "win32-arm64": "181ebe431b90787113a9e4fc80d38ce86d37888a353a0386de44d2872e48cb97",
};
const psQuote = (value) => `'${value.replaceAll("'", "''")}'`;
const ps = (script) =>
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(
        `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ${script}`,
        "utf16le",
      ).toString("base64"),
    ],
    {
      windowsHide: true,
      // Avoid loading inherited PowerShell 7 modules in Windows PowerShell 5.1.
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH"),
      ),
    },
  );
const args = process.argv.slice(2);
const target = args.includes("--target")
  ? args[args.indexOf("--target") + 1]
  : `${process.platform}-${process.arch}`;
const targets = args.includes("--all") ? Object.keys(runtimes) : [target];
const launcherDirectoryIndex = args.indexOf("--host-launcher-dir");
if (
  launcherDirectoryIndex >= 0 &&
  (!args[launcherDirectoryIndex + 1] || args[launcherDirectoryIndex + 1].startsWith("--"))
)
  throw new Error("--host-launcher-dir requires a directory");
const launcherDirectory = resolve(
  launcherDirectoryIndex >= 0 ? args[launcherDirectoryIndex + 1] : "build/host-launcher",
);
const signDesktopHelper = args.includes("--sign-desktop-helper");
if (
  signDesktopHelper &&
  (process.platform !== "win32" ||
    targets.length !== 1 ||
    target !== `win32-${process.arch}` ||
    !args.includes("--desktop-helper"))
)
  throw new Error("--sign-desktop-helper requires one local Windows target and --desktop-helper.");
// macOS: sign the bundled helper with a stable identity so Accessibility and Screen
// Recording grants survive Host updates. codesign exists only on macOS.
const macosSigningIdentity =
  process.env.BYCODA_MACOS_SIGNING_IDENTITY?.trim() || process.env.APPLE_SIGNING_IDENTITY?.trim();
const desktopHelperCacheIndex = args.indexOf("--desktop-helper-cache");
if (
  desktopHelperCacheIndex >= 0 &&
  (!args[desktopHelperCacheIndex + 1] || args[desktopHelperCacheIndex + 1].startsWith("--"))
)
  throw new Error("--desktop-helper-cache requires a directory");
const desktopHelperCache =
  desktopHelperCacheIndex >= 0 ? resolve(args[desktopHelperCacheIndex + 1]) : undefined;
// Targets without a pinned or aliased bykit release (linux-arm64 until an upstream release exists) ship without it.
const bykitTargets = new Set(targets.filter((value) => hasBykitTarget(value)));
const desktopHelpers = new Map();
const cuaDrivers = new Map();
for (const target of targets) {
  if (!(target in runtimes)) throw new Error(`Unsupported host target: ${target}`);
  const [platform, arch] = target.split("-");
  const helper = await readDesktopHelper({ cacheRoot: desktopHelperCache, platform, arch });
  if (!helper && (args.includes("--desktop-helper") || desktopHelperCacheIndex >= 0))
    throw new Error(`Prepare the pinned desktop helper before packaging ${target}`);
  if (helper) desktopHelpers.set(target, helper);
  // The optional cua-driver backend ships with the Host when its pinned release is prepared.
  const cua =
    platform === "win32"
      ? await readCuaDriver({ cacheRoot: desktopHelperCache, platform, arch })
      : undefined;
  if (cua) cuaDrivers.set(target, cua);
}
// Download and verify every pinned bykit archive before any package is replaced; a
// placeholder or mismatching checksum stops here.
for (const target of bykitTargets)
  await readBykitArchive({ target, cacheRoot: desktopHelperCache });
for (const target of targets.filter((value) => !bykitTargets.has(value)))
  console.log(`No pinned bykit release for ${target}; it ships without bykit.`);
const nativeAdmission = args.includes("--native-admission");
const admissionDirectoryIndex = args.indexOf("--native-admission-dir");
if (
  admissionDirectoryIndex >= 0 &&
  (!nativeAdmission ||
    !args[admissionDirectoryIndex + 1] ||
    args[admissionDirectoryIndex + 1].startsWith("--"))
)
  throw new Error("--native-admission-dir requires --native-admission and a directory");
const admissionDirectory = resolve(
  admissionDirectoryIndex >= 0 ? args[admissionDirectoryIndex + 1] : "build/host-native",
);
const providerGuardian = args.includes("--provider-guardian");
const guardianDirectoryIndex = args.indexOf("--provider-guardian-dir");
if (
  guardianDirectoryIndex >= 0 &&
  (!providerGuardian ||
    !args[guardianDirectoryIndex + 1] ||
    args[guardianDirectoryIndex + 1].startsWith("--"))
)
  throw new Error("--provider-guardian-dir requires --provider-guardian and a directory");
const guardianDirectory = resolve(
  guardianDirectoryIndex >= 0 ? args[guardianDirectoryIndex + 1] : "build/host-guardian",
);
const output = resolve("build/host-packages");
const cache = resolve(process.env.BYCODA_HOST_RUNTIME_CACHE ?? "build/host-runtime-cache");
await mkdir(output, { recursive: true });
await mkdir(cache, { recursive: true });
const { version } = JSON.parse(await readFile("package.json", "utf8"));
const manifestPath = process.env.BYCODA_BUILD_MANIFEST ?? resolve("build/build-info.json");
const buildIdentity = await readBuildIdentity(manifestPath);
if (process.env.BYCODA_BUILD_MANIFEST && !buildIdentity)
  throw new Error("Build identity manifest is missing or invalid");
if (buildIdentity && buildIdentity.version !== version)
  throw new Error("Build identity version does not match the host package");
// A present default bundle is included; an explicitly requested missing one is fatal.
// lstat observes dangling links too, so invalid declared metadata cannot disappear.
const guardianBundles = new Map();
for (const target of targets) {
  const directory = join(guardianDirectory, target);
  let present = false;
  try {
    await lstat(join(directory, guardianManifestName));
    present = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (providerGuardian || present) {
    const bundle = await readGuardianBundle(directory, target);
    guardianBundles.set(target, { directory, manifest: bundle.manifest });
  }
}
const guardianFingerprint = guardianBundles.size
  ? await guardianSourceFingerprint(resolve("."))
  : null;
async function validateGuardianInputs() {
  if (!guardianBundles.size) return;
  await assertGuardianPackagingSeparation(
    [...guardianBundles.values()].map((bundle) => bundle.directory),
    output,
    targets,
  );
  if ((await guardianSourceFingerprint(resolve("."))) !== guardianFingerprint)
    throw new Error("Guardian source inputs changed before packaging");
  for (const [target, expected] of guardianBundles) {
    const actual = await readGuardianBundle(expected.directory, target);
    if (
      actual.manifest.sourceFingerprint !== guardianFingerprint ||
      JSON.stringify(actual.manifest) !== JSON.stringify(expected.manifest)
    )
      throw new Error(`Guardian source/artifact mismatch for ${target}`);
  }
}
await validateGuardianInputs();
// Validate every requested native input before downloading or replacing a package.
const admissionFingerprint = nativeAdmission
  ? await admissionSourceFingerprint(resolve("."))
  : null;
if (nativeAdmission) await assertAdmissionPackagingSeparation(admissionDirectory, output, targets);
if (nativeAdmission)
  for (const target of targets) {
    const bundle = await readAdmissionBundle(join(admissionDirectory, target), target);
    if (bundle.manifest.sourceFingerprint !== admissionFingerprint)
      throw new Error(`Native admission source mismatch for ${target}`);
    if (target === `${process.platform}-${process.arch}`)
      await validateAdmissionPackageDestination(output, target, bundle.manifest.artifact);
  }
// Windows services require a packaged native launcher. Never compile source or
// decode a PowerShell payload on the installed machine. Validate all targets
// before downloading runtimes or replacing a previously usable package.
if (
  launcherDirectoryIndex < 0 &&
  process.platform === "win32" &&
  targets.some((value) => value.startsWith("win32-"))
)
  await mkdir(launcherDirectory, { recursive: true });
if (targets.some((value) => value.startsWith("win32-")))
  await assertGuardianPackagingSeparation([launcherDirectory], output, targets);
for (const target of targets.filter((value) => value.startsWith("win32-"))) {
  const directory = join(launcherDirectory, target);
  if (launcherDirectoryIndex < 0 && process.platform === "win32")
    await buildHostServiceLauncher({ target, outputDirectory: directory });
  await readHostServiceLauncher({ target, directory });
}
for (const target of targets) {
  if (!(target in runtimes)) throw new Error(`Unsupported host target: ${target}`);
  const windows = target.startsWith("win32-");
  const extension = windows ? "zip" : "tar.gz";
  const stem = `node-v${nodeVersion}-${target.replace("win32-", "win-")}`;
  const archive = join(cache, `${stem}.${extension}`);
  let bytes;
  try {
    bytes = await readFile(archive);
  } catch {
    /* first download */
  }
  if (!bytes || createHash("sha256").update(bytes).digest("hex") !== runtimes[target]) {
    // A stalled nodejs.org download once failed a release package; retry before failing.
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(
          `https://nodejs.org/dist/v${nodeVersion}/${stem}.${extension}`,
          { signal: AbortSignal.timeout(120_000) },
        );
        if (!response.ok) throw new Error(`Runtime download failed: HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer());
        break;
      } catch (error) {
        if (attempt === 3) throw error;
        console.warn(`Node runtime download attempt ${attempt} failed: ${error}`);
      }
    }
    if (createHash("sha256").update(bytes).digest("hex") !== runtimes[target])
      throw new Error("Node runtime checksum mismatch");
    await writeFile(archive, bytes);
  }
  const folder = join(output, target);
  await validateGuardianInputs();
  if (nativeAdmission) {
    await assertAdmissionPackagingSeparation(admissionDirectory, output, targets);
    const bundle = await readAdmissionBundle(join(admissionDirectory, target), target);
    if (bundle.manifest.sourceFingerprint !== admissionFingerprint)
      throw new Error(`Native admission source mismatch for ${target}`);
    if (target === `${process.platform}-${process.arch}`)
      await validateAdmissionPackageDestination(output, target, bundle.manifest.artifact);
  }
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  // npm ships with the Node runtime so the Host can install its browser and
  // device tools on first use without anything preinstalled on the machine.
  if (windows) {
    const unpacked = join(folder, "runtime");
    if (process.platform === "win32")
      ps(`Expand-Archive -LiteralPath ${psQuote(archive)} -DestinationPath ${psQuote(unpacked)}`);
    else
      execFileSync("unzip", [
        "-q",
        archive,
        `${stem}/node.exe`,
        `${stem}/LICENSE`,
        `${stem}/node_modules/npm/*`,
        "-d",
        unpacked,
      ]);
    await copyFile(join(unpacked, stem, "node.exe"), join(folder, "node.exe"));
    await copyFile(join(unpacked, stem, "LICENSE"), join(folder, "LICENSE"));
    await cp(join(unpacked, stem, "node_modules", "npm"), join(folder, "node_modules", "npm"), {
      recursive: true,
    });
    await rm(unpacked, { recursive: true, force: true });
  } else
    extractTarMembers(archive, folder, [
      `${stem}/bin/node`,
      `${stem}/LICENSE`,
      `${stem}/lib/node_modules/npm`,
    ]);
  await copyFile("build/host/host.mjs", join(folder, "host.mjs"));
  await copyFile("build/host/bycoda-host.mjs", join(folder, "bycoda-host.mjs"));
  await copyFile("build/host/store-worker.mjs", join(folder, "store-worker.mjs"));
  await copyFile("build/host/session-read-helper.mjs", join(folder, "session-read-helper.mjs"));
  await copyFile("build/host/device-runner.mjs", join(folder, "device-runner.mjs"));
  await copyFile("build/host/snapshot-worker.mjs", join(folder, "snapshot-worker.mjs"));
  await copyFile(
    "build/host/antigravity-usage-worker.mjs",
    join(folder, "antigravity-usage-worker.mjs"),
  );
  await copyFile("build/host/audience-sheet-worker.mjs", join(folder, "audience-sheet-worker.mjs"));
  await copyFile("build/host/image-preview-worker.mjs", join(folder, "image-preview-worker.mjs"));
  await copyFile("build/host/personal-worker.mjs", join(folder, "personal-worker.mjs"));
  await copyFile("build/host/plan-worker.mjs", join(folder, "plan-worker.mjs"));
  await copyFile(
    "build/host/workspace-cleanup-worker.mjs",
    join(folder, "workspace-cleanup-worker.mjs"),
  );
  await copyFile("host/provider-guard.mjs", join(folder, "provider-guard.mjs"));
  if (target.startsWith("darwin-"))
    await copyFile("host/service/macos-launch.sh", join(folder, "macos-launch.sh"));
  // Interactive project terminals need the native PTY binding for this target.
  await copyHostPty({ target, folder, cache });
  if (windows)
    await copyHostServiceLauncher({
      target,
      directory: join(launcherDirectory, target),
      outputDirectory: folder,
    });
  if (desktopHelpers.has(target)) {
    const expected = desktopHelpers.get(target),
      [platform, arch] = target.split("-");
    const copied = await copyDesktopHelperBundle(
      dirname(expected.manifestPath),
      join(folder, "agent-desktop"),
      { platform, arch },
    );
    if (JSON.stringify(copied.manifest) !== JSON.stringify(expected.manifest))
      throw new Error(`Desktop helper changed before packaging ${target}`);
    if (platform === "darwin") {
      if (process.platform === "darwin" && macosSigningIdentity)
        await signDesktopHelperBundle(join(folder, "agent-desktop"), {
          platform,
          arch,
          identity: macosSigningIdentity,
        });
      else
        console.log(
          `Desktop helper for ${target} stays ad-hoc signed (${
            process.platform === "darwin"
              ? "set BYCODA_MACOS_SIGNING_IDENTITY or APPLE_SIGNING_IDENTITY"
              : "codesign requires macOS"
          }); macOS resets its Accessibility and Screen Recording grants on every Host update.`,
        );
    } else if (signDesktopHelper)
      await signDesktopHelperBundle(join(folder, "agent-desktop"), {
        certificateThumbprint: process.env.BYCODA_WINDOWS_SIGNING_CERT_SHA1,
        storeLocation: process.env.BYCODA_WINDOWS_SIGNING_STORE || "CurrentUser",
        arch,
      });
  }
  if (bykitTargets.has(target)) {
    const [platform] = target.split("-");
    const bykit = await copyBykit({ target, folder, cacheRoot: desktopHelperCache });
    if (platform === "darwin" && process.platform === "darwin" && macosSigningIdentity)
      await signStandaloneExecutable(bykit.path, { platform, identity: macosSigningIdentity });
    else if (platform === "win32" && signDesktopHelper)
      await signStandaloneExecutable(bykit.path, {
        platform,
        certificateThumbprint: process.env.BYCODA_WINDOWS_SIGNING_CERT_SHA1,
        storeLocation: process.env.BYCODA_WINDOWS_SIGNING_STORE || "CurrentUser",
      });
  }
  if (cuaDrivers.has(target)) {
    const [platform, arch] = target.split("-");
    const copied = await copyCuaDriverBundle(
      dirname(cuaDrivers.get(target).manifestPath),
      join(folder, "cua-driver"),
      { platform, arch },
    );
    if (JSON.stringify(copied.manifest) !== JSON.stringify(cuaDrivers.get(target).manifest))
      throw new Error(`cua-driver changed before packaging ${target}`);
  }
  if (nativeAdmission)
    await copyAdmissionBundle(
      join(admissionDirectory, target),
      folder,
      target,
      admissionFingerprint,
    );
  if (guardianBundles.has(target)) {
    const expected = guardianBundles.get(target);
    const copied = await copyGuardianBundle(
      expected.directory,
      folder,
      target,
      guardianFingerprint,
    );
    if (JSON.stringify(copied) !== JSON.stringify(expected.manifest))
      throw new Error(`Guardian artifact changed while packaging ${target}`);
  }
  await copyFile("LICENSE", join(folder, "BYCODA-LICENSE"));
  await writeFile(
    join(folder, "version.json"),
    JSON.stringify({
      version,
      nodeVersion,
      target,
      ...(bykitTargets.has(target) ? { bykitVersion: BYKIT_PIN.version } : {}),
      ...(buildIdentity ? { buildIdentity } : {}),
    }),
  );
  if (buildIdentity)
    await writeFile(join(folder, "build-info.json"), JSON.stringify(buildIdentity));
  if (windows) {
    await writeFile(
      join(folder, "bycoda-host.cmd"),
      '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%~dp0node.exe" "%~dp0host.mjs" %*\r\nexit /b %errorlevel%\r\n',
    );
  } else {
    await writeFile(
      join(folder, "bycoda-host"),
      '#!/bin/sh\nset -eu\nDIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$DIR/bin/node" "$DIR/host.mjs" "$@"\n',
    );
    await chmod(join(folder, "bycoda-host"), 0o755);
  }
  if (target === `${process.platform}-${process.arch}`) {
    const executable = windows ? join(folder, "node.exe") : join(folder, "bin/node");
    const actual = execFileSync(executable, [join(folder, "host.mjs"), "--version"], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    if (actual !== version) throw new Error("Packaged host failed its executable smoke test");
    if (nativeAdmission) await smokeAdmissionBundle(executable, folder, target);
  }
  // Local installation consumes this directory directly: no ZIP/tar round trip.
  if (args.includes("--directory-only")) {
    console.log(`${folder} (${version}, Node ${nodeVersion})`);
    continue;
  }
  // ZIP cannot store times before 1980; a frozen checkout may carry epoch times.
  const now = new Date();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }))
    await utimes(join(entry.parentPath, entry.name), now, now);
  await utimes(folder, now, now);
  const filename = `bycoda-host-${target}.${extension}`;
  await rm(join(output, filename), { force: true });
  if (windows) {
    if (process.platform === "win32")
      ps(
        `Compress-Archive -Path ${psQuote(join(folder, "*"))} -DestinationPath ${psQuote(join(output, filename))}`,
      );
    else
      execFileSync("zip", ["-q", "-r", join(output, filename), "."], {
        cwd: folder,
      });
  } else createTarArchive(join(output, filename), folder);
  const hash = createHash("sha256")
    .update(await readFile(join(output, filename)))
    .digest("hex");
  await writeFile(join(output, `${filename}.sha256`), `${hash}  ${filename}\n`);
  console.log(`${filename} (${version}, Node ${nodeVersion})`);
}

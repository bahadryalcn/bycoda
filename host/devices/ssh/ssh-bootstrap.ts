import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { stopDeviceChild } from "../device-process";
import {
  SshDeviceError,
  classifySpawnError,
  classifySshFailure,
  sshChildEnv,
  sshInvocationArgs,
  type SshDeviceEndpoint,
  type SshErrorCode,
} from "./ssh-endpoint";

export type SshSpawn = (
  file: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    windowsHide: true;
    shell: false;
    stdio: ["pipe", "pipe", "pipe"];
  },
) => ChildProcess;
export const defaultSshSpawn: SshSpawn = (file, args, options) => spawn(file, args, options);

/** Everything a run of the ssh client needs; fakes replace the spawner in tests. */
export interface SshRunPorts {
  sshPath: string;
  endpoint: SshDeviceEndpoint;
  spawn?: SshSpawn;
  env?: NodeJS.ProcessEnv;
}

export const BOOTSTRAP_TIMING = { probeMs: 20_000, uploadMs: 60_000, finalizeMs: 20_000 };
const HEX12 = /^[a-f0-9]{12}$/;
const HEX64 = /^[a-f0-9]{64}$/;
/** Remote install location, relative to the login directory. */
export const REMOTE_DIRECTORY = ".bycoda/device-host";
const MAX_OUTPUT_BYTES = 64 * 1024;
const STDERR_TAIL_BYTES = 4096;
const EXIT_DRAIN_MS = 500;

export interface RunnerBundle {
  bytes: Buffer;
  /** Full SHA-256, lowercase hex. */
  sha256: string;
  /** First 12 hex digits; names the remote files. */
  hex: string;
}

export function runnerBundleFromBytes(bytes: Buffer): RunnerBundle {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256, hex: sha256.slice(0, 12) };
}

/**
 * Packaged Hosts keep `device-runner.mjs` beside the Host bundle (like the session read
 * helper); a source checkout finds the build output in `build/host`.
 */
export function runnerBundleLocations(base: string | URL = import.meta.url): URL[] {
  return [
    new URL("./device-runner.mjs", base),
    new URL("../../../build/host/device-runner.mjs", base),
  ];
}

let cachedBundle: Promise<RunnerBundle> | undefined;
export function loadRunnerBundle(
  locations: URL[] = runnerBundleLocations(),
  read: (path: string) => Promise<Buffer> = (path) => readFile(path),
): Promise<RunnerBundle> {
  return (async () => {
    for (const location of locations) {
      try {
        return runnerBundleFromBytes(await read(fileURLToPath(location)));
      } catch {
        // Try the next location.
      }
    }
    throw new SshDeviceError(
      "DEVICE_SSH_BOOTSTRAP",
      "The device runner is not part of this Bycoda build.",
    );
  })();
}
/** Default bundle, read once per Host process. */
export function defaultRunnerBundle(): Promise<RunnerBundle> {
  cachedBundle ??= loadRunnerBundle().catch((cause: unknown) => {
    cachedBundle = undefined;
    throw cause;
  });
  return cachedBundle;
}

/** The node program of the probe. It contains no single quote, so the shell can wrap it. */
const PROBE_NODE_PROGRAM =
  'const fs=require("fs"),path=require("path");const v=process.versions.node.split(".").map(Number);' +
  "const ok=v[0]>22||(v[0]===22&&v[1]>=12);const e=process.execPath;const dirs=[path.dirname(e),path.dirname(path.dirname(e))];" +
  'const npm=dirs.some(d=>fs.existsSync(path.join(d,"node_modules/npm/bin/npm-cli.js"))||fs.existsSync(path.join(d,"../lib/node_modules/npm/bin/npm-cli.js")));' +
  "if(!ok||!npm)process.exit(2);" +
  'console.log(JSON.stringify({node:e,version:process.versions.node,platform:process.platform,arch:process.arch,present:fs.existsSync(path.join(process.env.D,"runner-"+process.env.H+".mjs"))}))';

/** Constant probe script. Only the validated hex digest is prepended on its own line. */
export function probeScript(hex: string): string {
  if (!HEX12.test(hex)) throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return (
    `H=${hex}\n` +
    String.raw`umask 077
D="$HOME/.bycoda/device-host"
mkdir -p "$D" && chmod 700 "$D" || exit 4
export D H
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$PATH"
N=""
for c in "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.local/bin/node" "$HOME/.volta/bin/node" "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node "$HOME"/.local/share/mise/installs/node/*/bin/node "$HOME"/.local/share/mise/shims/node "$HOME"/.asdf/shims/node; do
  [ -n "$c" ] && [ -x "$c" ] || continue
  if R=$("$c" -e '` +
    PROBE_NODE_PROGRAM +
    String.raw`' 2>/dev/null); then N="$c"; break; fi
done
if [ -z "$N" ]; then echo '{"error":"node"}'; exit 0; fi
printf '%s' "$N" > "$D/node-path"
printf '%s\n' "$R"
`
  );
}

/** Constant finalize script: verifies the full digest, writes the start script, then renames. */
export function finalizeScript(hex: string, sha256: string): string {
  if (!HEX12.test(hex) || !HEX64.test(sha256) || !sha256.startsWith(hex))
    throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return (
    `H=${hex}\nS=${sha256}\n` +
    String.raw`umask 077
D="$HOME/.bycoda/device-host"
U="$D/upload-$H"
if command -v sha256sum >/dev/null 2>&1; then A=$(sha256sum "$U" | cut -d' ' -f1)
elif command -v shasum >/dev/null 2>&1; then A=$(shasum -a 256 "$U" | cut -d' ' -f1)
else A=$(openssl dgst -sha256 "$U" | awk '{print $NF}'); fi
if [ "$A" != "$S" ]; then rm -f "$U"; echo '{"error":"digest"}'; exit 0; fi
chmod 600 "$U"
cat > "$D/start-$H" <<EOF
#!/bin/sh
D="\$HOME/.bycoda/device-host"
exec env BYCODA_DEVICE_RUNNER=1 "\$(cat "\$D/node-path")" "\$D/runner-$H.mjs"
EOF
chmod 700 "$D/start-$H"
mv -f "$U" "$D/runner-$H.mjs"
for f in "$D"/runner-*.mjs "$D"/start-* "$D"/upload-*; do case "$f" in *"$H"*) ;; *) rm -f "$f" ;; esac; done 2>/dev/null
echo '{"ok":true}'
`
  );
}

export const uploadCommand = (hex: string) => {
  if (!HEX12.test(hex)) throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return `cat > ${REMOTE_DIRECTORY}/upload-${hex}`;
};
export const sessionCommand = (hex: string) => {
  if (!HEX12.test(hex)) throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return `exec sh ${REMOTE_DIRECTORY}/start-${hex}`;
};

/** One bounded ssh run. Resolves with stdout on exit 0; rejects with a classified failure. */
export function runSsh(
  ports: SshRunPorts,
  remoteCommand: string,
  input: Buffer | string,
  options: { timeoutMs: number; timeoutCode: SshErrorCode },
): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = (ports.spawn ?? defaultSshSpawn)(
        ports.sshPath,
        sshInvocationArgs(ports.endpoint, remoteCommand),
        {
          env: sshChildEnv(ports.env),
          windowsHide: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } catch (cause) {
      reject(classifySpawnError(cause));
      return;
    }
    const output: Buffer[] = [];
    let outputBytes = 0;
    let stderr = "";
    let settled = false;
    const timers = new Set<NodeJS.Timeout>();
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish();
    };
    const fail = (error: SshDeviceError) => {
      settle(() => reject(error));
      void stopDeviceChild(child).catch(() => {});
    };
    timers.add(setTimeout(() => fail(new SshDeviceError(options.timeoutCode)), options.timeoutMs));
    child.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) fail(new SshDeviceError("DEVICE_SSH_BOOTSTRAP"));
      else output.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      // Buffer#toString replaces invalid UTF-8 instead of throwing.
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-STDERR_TAIL_BYTES);
    });
    child.stdin?.on("error", () => {
      // A failed ssh closes its input first; its exit status carries the reason.
    });
    child.once("error", (cause) => fail(classifySpawnError(cause)));
    const finished = (code: number | null) =>
      settle(() =>
        code === 0
          ? resolve(Buffer.concat(output).toString("utf8"))
          : reject(classifySshFailure(stderr, code, "bootstrap")),
      );
    child.once("exit", (code) => {
      const timer = setTimeout(() => finished(code), EXIT_DRAIN_MS);
      timers.add(timer);
    });
    child.once("close", finished);
    child.stdin?.end(input);
  });
}

export interface RunnerProbe {
  node: string;
  version: string;
  platform: string;
  arch: string;
  present: boolean;
}

function lastJsonLine(output: string): Record<string, unknown> {
  const line = output
    .split("\n")
    .map((entry) => entry.trim())
    .reverse()
    .find((entry) => entry.startsWith("{"));
  try {
    const parsed: unknown = line ? JSON.parse(line) : undefined;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    // Falls through to the bootstrap failure.
  }
  throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
}

function readProbe(output: string): RunnerProbe {
  const value = lastJsonLine(output);
  if (value.error === "node") throw new SshDeviceError("DEVICE_SSH_NODE");
  const { node, version, platform, arch, present } = value;
  if (
    typeof node !== "string" ||
    typeof version !== "string" ||
    typeof platform !== "string" ||
    typeof arch !== "string" ||
    typeof present !== "boolean"
  )
    throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return { node, version, platform, arch, present };
}

/**
 * Probe, upload when the marker is missing, finalize. Three bounded runs; the rename in the
 * finalize step is the idempotent marker, so a repeat after any failure is safe.
 */
export async function bootstrapRunner(
  ports: SshRunPorts,
  bundle: RunnerBundle,
  timing = BOOTSTRAP_TIMING,
): Promise<RunnerProbe> {
  const probe = readProbe(
    await runSsh(ports, "sh -s", probeScript(bundle.hex), {
      timeoutMs: timing.probeMs,
      timeoutCode: "DEVICE_SSH_UNREACHABLE",
    }),
  );
  if (probe.present) return probe;
  await runSsh(ports, uploadCommand(bundle.hex), bundle.bytes, {
    timeoutMs: timing.uploadMs,
    timeoutCode: "DEVICE_SSH_BOOTSTRAP",
  });
  const done = lastJsonLine(
    await runSsh(ports, "sh -s", finalizeScript(bundle.hex, bundle.sha256), {
      timeoutMs: timing.finalizeMs,
      timeoutCode: "DEVICE_SSH_BOOTSTRAP",
    }),
  );
  if (done.ok !== true) throw new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return { ...probe, present: true };
}

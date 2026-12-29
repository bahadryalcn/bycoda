import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { redactDiagnosticText } from "@bycoda/account-contracts";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import source from "./voice-gguf-catalog.json";

export const ggufModels = source.models.map((model) => {
  const id = `gguf-${model.id.slice("handy-computer/".length).toLowerCase()}`;
  return { ...model, id, repo: model.id, folder: id, label: model.name, expectedBytes: model.size };
});
export type GgufModel = (typeof ggufModels)[number];

export const ggufSupported = (platform = process.platform, arch = process.arch) =>
  ((platform === "darwin" || platform === "linux") && (arch === "x64" || arch === "arm64")) ||
  (platform === "win32" && arch === "x64");

const nodeEntry = "node_modules/transcribe-cpp/dist/index.js";
const runtimeDirectory = (home: string) =>
  join(home, ".bycoda", "voice", `dictation-gguf-${source.engineVersion}`);

export function ownedGgufModel(home: string, path: string | undefined) {
  if (!path) return undefined;
  const normalized = (value: string) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  const key = normalized(resolve(path));
  const model = ggufModels.find(
    ({ folder }) => key === normalized(join(home, ".bycoda", "voice", "models", folder)),
  );
  return model && { model, path: join(home, ".bycoda", "voice", "models", model.folder) };
}

export async function ggufInstalled(home: string, path: string, model: GgufModel) {
  const [file, directory, runtime] = await Promise.all([
    lstat(join(path, model.filename)).catch(() => undefined),
    lstat(path).catch(() => undefined),
    lstat(runtimeDirectory(home)).catch(() => undefined),
  ]);
  return (
    directory?.isDirectory() === true &&
    runtime?.isDirectory() === true &&
    file?.isFile() === true &&
    file.size === model.size &&
    existsSync(join(runtimeDirectory(home), nodeEntry))
  );
}

// eslint-disable-next-line no-control-regex -- Strip terminal control bytes from subprocess stderr.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g;
const MAX_STDERR_CHARS = 8_192;
const URL_PATTERN = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"')\]}>]+/gi;
const NETWORK_HOST_PATTERN = /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET)\s+[^\s,;'"()]+/g;

class GgufRuntimeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "GgufRuntimeError";
  }
}

function summarizeStderr(stderr: string, homeDirs: readonly string[] = []): string | undefined {
  const last = stderr
    .replace(CONTROL_CHARACTERS, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();
  if (!last) return undefined;
  const redacted = redactDiagnosticText(last.replace(URL_PATTERN, "<url>"), { homeDirs }).replace(
    NETWORK_HOST_PATTERN,
    "$1 <host>",
  );
  return truncateGraphemes(redacted, 160);
}

function runNode(
  args: string[],
  signal: AbortSignal,
  timeout: number,
  phase: string,
  homeDirs: readonly string[],
  cwd?: string,
) {
  return new Promise<void>((resolve, reject) => {
    const stepTimeout = AbortSignal.timeout(timeout);
    const child = spawn(process.execPath, args, {
      cwd,
      signal: AbortSignal.any([signal, stepTimeout]),
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    const decoder = new StringDecoder("utf8");
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
      stderr += text;
      if (stderr.length > MAX_STDERR_CHARS) stderr = stderr.slice(-MAX_STDERR_CHARS);
    });
    let failure: Error | undefined;
    child.once("error", (error) => {
      failure = error;
    });
    child.once("close", (code, termSignal) => {
      stderr += decoder.end();
      if (signal.aborted) {
        reject(failure ?? signal.reason ?? new Error("Cancelled."));
        return;
      }
      if (stepTimeout.aborted) {
        reject(
          new GgufRuntimeError(
            `Could not install the local GGUF dictation runtime (${phase} timed out).`,
            { cause: failure ?? stepTimeout.reason },
          ),
        );
        return;
      }
      if (failure) {
        reject(failure);
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const exit =
        typeof code === "number"
          ? `exit code ${code}`
          : termSignal
            ? `signal ${termSignal}`
            : "unknown exit";
      const summary = summarizeStderr(stderr, homeDirs);
      reject(
        new GgufRuntimeError(
          summary
            ? `Could not install the local GGUF dictation runtime (${phase} failed with ${exit}): ${summary}`
            : `Could not install the local GGUF dictation runtime (${phase} failed with ${exit}).`,
        ),
      );
    });
  });
}

/**
 * Runtimes of other engine versions, and their abandoned stages, are never loaded again once
 * this one is installed. Best effort: a folder still in use stays until a later install.
 */
async function removeSupersededRuntimes(target: string) {
  const parent = dirname(target);
  const current = basename(target);
  const names = await readdir(parent).catch(() => []);
  await Promise.all(
    names
      .filter(
        (name) =>
          name.startsWith("dictation-gguf-") &&
          name !== current &&
          !name.startsWith(`${current}.stage-`),
      )
      .map((name) => rm(join(parent, name), { recursive: true, force: true }).catch(() => {})),
  );
}

/** Finds npm-cli.js beside Node, in a bundled host runtime, or on PATH. */
export function findGgufNpmCli(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return [
    dirname(execPath),
    dirname(dirname(execPath)),
    env.BYCODA_HOST_HOME ? join(env.BYCODA_HOST_HOME, "runtime") : "",
    join(home, ".bycoda-host", "runtime"),
    ...(env.PATH ?? env.Path ?? "").split(delimiter),
    env.ProgramFiles ? join(env.ProgramFiles, "nodejs") : "",
    ...(platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : []),
  ]
    .filter(Boolean)
    .flatMap((directory) => [
      join(directory, "node_modules/npm/bin/npm-cli.js"),
      join(directory, "../lib/node_modules/npm/bin/npm-cli.js"),
    ])
    .find(existsSync);
}

/** Resolves true when this call installed the runtime, false when it was already in place. */
async function installRuntime(home: string, signal: AbortSignal): Promise<boolean> {
  const target = runtimeDirectory(home);
  const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (stat) {
    if (stat.isSymbolicLink()) throw new Error("The local dictation runtime folder is invalid.");
    if (stat.isDirectory() && existsSync(join(target, nodeEntry))) return false;
    // Partial or interrupted install left behind: clean up and reinstall cleanly.
    await rm(target, { recursive: true, force: true });
  }
  const npm = findGgufNpmCli(home);
  if (!npm) throw new Error("Installing GGUF dictation models requires npm on this computer.");
  await mkdir(dirname(target), { recursive: true });
  const stage = await mkdtemp(`${target}.stage-`);
  const homeDirs = home === homedir() ? [home] : [home, homedir()];
  let phase = "npm install";
  try {
    await runNode(
      [
        npm,
        "install",
        "--prefix",
        stage,
        "--registry=https://registry.npmjs.org/",
        "--no-audit",
        "--no-fund",
        "--omit=dev",
        "--ignore-scripts",
        "--no-save",
        `transcribe-cpp@${source.engineVersion}`,
        "koffi@3.0.2",
      ],
      signal,
      180_000,
      phase,
      homeDirs,
      stage,
    );
    phase = "runtime verification";
    await runNode(
      [
        "--input-type=module",
        "-e",
        "await import(process.argv[1])",
        pathToFileURL(join(stage, nodeEntry)).href,
      ],
      signal,
      30_000,
      phase,
      homeDirs,
    );
    signal.throwIfAborted();
    phase = "runtime finalization";
    await rename(stage, target);
    await removeSupersededRuntimes(target);
    return true;
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof GgufRuntimeError) throw error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const detail =
      typeof code === "string" && code ? `${phase} failed: ${code}` : `${phase} failed`;
    throw new GgufRuntimeError(`Could not install the local GGUF dictation runtime (${detail}).`, {
      cause: error,
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export type DownloadGgufOptions = {
  /** Called once the model file transfer itself is about to begin (not during runtime install or repair-only). */
  onTransferStart?: () => void;
};

/** Download the pinned publication and publish only a matching, complete file. */
export async function downloadGguf(
  home: string,
  path: string,
  model: GgufModel,
  signal: AbortSignal,
  options?: DownloadGgufOptions,
) {
  const runtimeWasMissing = await installRuntime(home, signal);
  const target = join(path, model.filename);
  // An engine version bump only replaces the runtime. A file already on disk at the catalog size
  // was verified when it was downloaded, so repairing the runtime must not fetch it again.
  if (runtimeWasMissing) {
    const existing = await lstat(target).catch(() => undefined);
    if (existing?.isFile() && existing.size === model.size) return;
  }
  options?.onTransferStart?.();
  const partial = `${target}.partial`;
  await rm(partial, { force: true });
  const digest = createHash("sha256");
  let bytes = 0;
  try {
    const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${encodeURIComponent(model.filename)}`;
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Could not download the model (HTTP ${response.status}).`);
    }
    const reader = response.body.getReader();
    await pipeline(
      async function* () {
        try {
          for (;;) {
            signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) return;
            bytes += chunk.value.byteLength;
            if (bytes > model.size) throw new Error("Model download exceeded its catalog size.");
            digest.update(chunk.value);
            yield chunk.value;
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      },
      createWriteStream(partial, { flags: "wx" }),
      { signal },
    );
    if (bytes !== model.size || digest.digest("hex") !== model.sha256)
      throw new Error("A downloaded model file failed verification. Try downloading it again.");
    signal.throwIfAborted();
    await rename(partial, target);
  } finally {
    await rm(partial, { force: true });
  }
}

export function ggufWorkerArgs(home: string, path: string, model: GgufModel, test = false) {
  return [
    "--input-type=module",
    "-e",
    ggufWorker,
    pathToFileURL(join(runtimeDirectory(home), nodeEntry)).href,
    join(path, model.filename),
    test ? "test" : "worker",
    model.languages,
  ];
}

const ggufWorker = String.raw`
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
const [, moduleUrl, file, mode, languageCodes] = process.argv;
const reply = (message) => process.stdout.write(JSON.stringify(message) + '\n');
try {
  const { TranscribeModel } = await import(moduleUrl);
  const config = JSON.parse(process.env.BYCODA_VOICE_CONFIG ?? '{}');
  const backend = mode === 'test' || config.device === 'cpu' ? 'cpu' : 'auto';
  const model = await TranscribeModel.load(file, { backend });
  if (mode === 'test') {
    model.dispose();
  } else {
    const languages = languageCodes.split(' ');
    const preferred = config.dictationLanguage;
    if (preferred && preferred !== 'auto' && !languages.includes(preferred))
      throw new Error('unsupported language');
    reply({ ready: true, model: file.split(/[/\\]/).pop(), device: model.device?.kind ?? backend });
    const decode = async (pcm, options) => {
      try {
        const result = await model.transcribe(pcm, options);
        return { text: result.text.trim(), language: result.language || options.language || '' };
      } catch (error) {
        if (!['InputTooLong', 'OutputTruncated'].includes(error?.constructor?.name) || pcm.length < 8000)
          throw error;
        const middle = Math.floor(pcm.length / 2);
        const left = await decode(pcm.subarray(0, middle), options);
        const right = await decode(pcm.subarray(middle), options);
        const language = left.language === right.language ? left.language : '';
        return { text: [left.text, right.text].filter(Boolean).join(' '), language };
      }
    };
    for await (const line of createInterface({ input: process.stdin })) {
      let request;
      try {
        request = JSON.parse(line);
        const raw = Buffer.from(request.audio, 'base64');
        const pcm = new Float32Array(raw.length / 2);
        for (let index = 0; index < pcm.length; index++)
          pcm[index] = raw.readInt16LE(index * 2) / 32768;
        const start = performance.now();
        const language = preferred === 'auto' && languages.length !== 1 ? undefined
          : languages.length === 1 ? languages[0] : preferred || request.language;
        const result = await decode(pcm, { ...(language && { language }), timestamps: 'none' });
        reply({ id: request.id, ...result, inferenceMs: Math.round(performance.now() - start) });
      } catch {
        reply({ id: request?.id, error: 'Local speech recognition failed.' });
      }
    }
    model.dispose();
  }
} catch (error) {
  if (mode !== 'test') reply({
    error: error?.message === 'unsupported language'
      ? 'The selected model does not support your dictation language.'
      : 'The local GGUF model could not be loaded.',
  });
  process.exitCode = 1;
}
`;

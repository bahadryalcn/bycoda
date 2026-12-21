import { AsyncLocalStorage } from "node:async_hooks";
import { constants } from "node:fs";
import { access, mkdtemp, open, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { spawnOffMainThread } from "../../execution/spawn-worker";

export const DEFAULT_PROCESS_TIMEOUT_MS = 15_000;
// One analysis may start several subprocesses, including fallback decoders.
export const analysisSignal = new AsyncLocalStorage<AbortSignal>();
export const TRANSCRIBE_PROCESS_TIMEOUT_MS = 30_000;
export const MAX_STDOUT_BYTES = 512 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;
const MAX_DECODED_PCM_BYTES = 16_000 * 2 * 120; // 120 s of 16 kHz mono 16-bit PCM

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "audio/wav": ".wav",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/flac": ".flac",
  "audio/mp4": ".m4a",
  "audio/webm": ".webm",
  "audio/aac": ".aac",
  "application/pdf": ".pdf",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-matroska": ".mkv",
  "video/x-msvideo": ".avi",
  "video/ogg": ".ogv",
  "video/mpeg": ".mpg",
  "video/3gpp": ".3gp",
};

export type ProcessResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputExceeded: boolean;
  spawnError?: string;
};

export type LocalOcrResult = { text?: string; analysisError?: string };
export type LocalTranscribeResult = { text?: string; analysisError?: string };
export type LocalPdfCliResult = { text?: string; pages?: number; analysisError?: string };
export type LocalVideoProbeResult = {
  width?: number;
  height?: number;
  durationMs?: number;
  analysisError?: string;
};

export function extensionForMime(mimeType: string): string {
  return MIME_EXTENSIONS[mimeType] ?? ".bin";
}

export function cleanAnalysisError(message: string, tempDir?: string): string {
  let cleaned = message.replace(/\r?\n+/g, " ").trim();
  if (tempDir) cleaned = cleaned.split(tempDir).join("<temp>");
  return truncateGraphemes(cleaned || "Local analysis failed.", 240);
}

async function isRunnableFile(filePath: string, platform: NodeJS.Platform): Promise<boolean> {
  const mode = platform === "win32" ? constants.F_OK : constants.X_OK;
  return await stat(filePath)
    .then(
      async (info) =>
        info.isFile() &&
        (await access(filePath, mode).then(
          () => true,
          () => false,
        )),
    )
    .catch(() => false);
}

async function isRegularFile(filePath: string): Promise<boolean> {
  return await stat(filePath)
    .then((info) => info.isFile())
    .catch(() => false);
}

/** Locate an executable on PATH without invoking a command shell. */
export async function findExecutableOnPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  const candidates =
    platform === "win32"
      ? names.flatMap((name) => (/\.(?:exe|cmd|bat)$/i.test(name) ? [name] : [`${name}.exe`, name]))
      : names;
  const directories = (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const directory of directories) {
    for (const name of candidates) {
      const candidate = join(directory, name);
      if (await isRunnableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/** Create an isolated temp directory under os.tmpdir() and always remove it afterwards. */
export async function withScratchDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-mcp-analysis-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}

/** Write a scratch file exclusively inside an isolated temp directory (0600, no symlink follow). */
export async function writeScratchFile(
  dir: string,
  filename: string,
  bytes: Uint8Array,
): Promise<string> {
  if (!/^[a-z0-9_-]{1,32}\.[a-z0-9]{1,8}$/.test(filename))
    throw new Error("Invalid scratch filename.");
  const target = join(dir, filename);
  const handle = await open(target, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  return target;
}

function childEnv(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  extra?: Readonly<Record<string, string>>,
  stripPsModulePath = false,
): NodeJS.ProcessEnv {
  const env = { ...base };
  if (stripPsModulePath) {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === "PSMODULEPATH") delete env[key];
    }
  }
  if (platform !== "win32") env.LC_ALL = "C.UTF-8";
  env.HF_HUB_OFFLINE = "1";
  env.HF_HUB_DISABLE_TELEMETRY = "1";
  env.HF_HUB_DISABLE_IMPLICIT_TOKEN = "1";
  if (extra) Object.assign(env, extra);
  return env;
}

/** Spawn a local executable with shell:false, strict deadline, and bounded output capture. */
export async function runGuardedProcess(
  executable: string,
  args: readonly string[],
  options: {
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    extraEnv?: Readonly<Record<string, string>>;
    stripPsModulePath?: boolean;
  } = {},
): Promise<ProcessResult> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = Math.max(
    250,
    Math.min(
      TRANSCRIBE_PROCESS_TIMEOUT_MS,
      Math.round(options.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS),
    ),
  );
  const maxStdoutBytes = options.maxStdoutBytes ?? MAX_STDOUT_BYTES;
  const signal = analysisSignal.getStore();
  signal?.throwIfAborted();
  const maxStderrBytes = options.maxStderrBytes ?? MAX_STDERR_BYTES;
  return await new Promise<ProcessResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let outputExceeded = false;
    let stdoutLen = 0;
    let stderrLen = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let killEscalation: ReturnType<typeof setTimeout> | undefined;

    const child = spawnOffMainThread(executable, [...args], {
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      killTreeOnKill: true,
      env: childEnv(
        options.env ?? process.env,
        platform,
        options.extraEnv,
        options.stripPsModulePath,
      ),
    });

    const terminate = () => {
      try {
        child.kill();
      } catch {
        // Process already exited.
      }
      if (!killEscalation) {
        killEscalation = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Process already exited.
          }
        }, 500);
        killEscalation.unref();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();
    signal?.addEventListener("abort", terminate, { once: true });

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", terminate);
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        outputExceeded,
        ...(spawnError ? { spawnError } : {}),
      });
    };

    child.stdout!.on("data", (chunk: Buffer) => {
      if (outputExceeded) return;
      if (stdoutLen + chunk.length > maxStdoutBytes) {
        outputExceeded = true;
        const keep = Math.max(0, maxStdoutBytes - stdoutLen);
        if (keep > 0) stdoutChunks.push(chunk.subarray(0, keep));
        terminate();
        return;
      }
      stdoutLen += chunk.length;
      stdoutChunks.push(chunk);
    });

    child.stderr!.on("data", (chunk: Buffer) => {
      if (stderrLen >= maxStderrBytes) return;
      const keep = Math.min(chunk.length, maxStderrBytes - stderrLen);
      if (keep > 0) {
        stderrLen += keep;
        stderrChunks.push(chunk.subarray(0, keep));
      }
    });

    child.on("error", (error) => {
      finish(null, error.message);
    });

    child.on("close", (code) => {
      finish(code);
    });
  });
}

const WINDOWS_OCR_SCRIPT =
  String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$path = $env:BYCODA_ANALYSIS_FILE
if (-not $path -or -not (Test-Path -LiteralPath $path)) {
  [Console]::Error.WriteLine('MISSING_FILE')
  exit 2
}
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` +
  "`1" +
  String.raw`'
})[0]
function Await-WinRt($task, $resultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($resultType)
  $netTask = $asTask.Invoke($null, @($task))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult,Windows.Media.Ocr,ContentType=WindowsRuntime]
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) {
  $lang = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
  if ($lang) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang) }
}
if (-not $engine) {
  [Console]::Error.WriteLine('NO_WIN_OCR_LANGUAGE')
  exit 3
}
$stream = $null
$sbmp = $null
try {
  $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sbmp = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Await-WinRt ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
  [Console]::Out.Write($result.Text)
} finally {
  if ($sbmp) { $sbmp.Dispose() }
  if ($stream) { $stream.Dispose() }
}
`;

const WINDOWS_OCR_ENCODED = Buffer.from(WINDOWS_OCR_SCRIPT, "utf16le").toString("base64");

async function windowsPowerShellPath(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  const candidate = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (await isRunnableFile(candidate, "win32")) return candidate;
  return await findExecutableOnPath(["powershell.exe"], env, "win32");
}

/** Run local-only OCR via tesseract on PATH or Windows WinRT OCR on Windows. */
export async function runLocalOcr(
  bytes: Uint8Array,
  mimeType: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<LocalOcrResult> {
  const tesseract = await findExecutableOnPath(["tesseract"], env, platform);
  if (tesseract) {
    return await withScratchDir(async (dir) => {
      const file = await writeScratchFile(dir, `input${extensionForMime(mimeType)}`, bytes);
      const res = await runGuardedProcess(tesseract, [file, "stdout"], {
        timeoutMs,
        env,
        platform,
      });
      if (res.timedOut) return { analysisError: "Local OCR timed out." };
      if (res.outputExceeded) return { analysisError: "Local OCR output exceeded the limit." };
      if (res.spawnError)
        return { analysisError: cleanAnalysisError(`Local OCR failed: ${res.spawnError}`, dir) };
      if (res.exitCode !== 0)
        return {
          analysisError: cleanAnalysisError(
            `Local OCR failed: ${res.stderr || `exit ${res.exitCode}`}`,
            dir,
          ),
        };
      return { text: res.stdout.trim() };
    });
  }

  if (platform === "win32") {
    const powershell = await windowsPowerShellPath(env);
    if (powershell) {
      return await withScratchDir(async (dir) => {
        const file = await writeScratchFile(dir, `input${extensionForMime(mimeType)}`, bytes);
        const res = await runGuardedProcess(
          powershell,
          ["-NoProfile", "-NonInteractive", "-EncodedCommand", WINDOWS_OCR_ENCODED],
          {
            timeoutMs,
            env,
            platform,
            extraEnv: { BYCODA_ANALYSIS_FILE: file },
            stripPsModulePath: true,
          },
        );
        if (res.timedOut) return { analysisError: "Local OCR timed out." };
        if (res.outputExceeded) return { analysisError: "Local OCR output exceeded the limit." };
        if (res.spawnError)
          return { analysisError: cleanAnalysisError(`Local OCR failed: ${res.spawnError}`, dir) };
        if (res.exitCode !== 0) {
          if (res.stderr.includes("NO_WIN_OCR_LANGUAGE")) {
            return {
              analysisError:
                "Local OCR is unavailable: no Windows OCR language pack is installed and tesseract was not found on PATH.",
            };
          }
          return {
            analysisError: cleanAnalysisError(
              `Local OCR failed: ${res.stderr || `exit ${res.exitCode}`}`,
              dir,
            ),
          };
        }
        return { text: res.stdout.trim() };
      });
    }
  }

  return {
    analysisError:
      "Local OCR is unavailable: install tesseract on PATH (or enable a Windows OCR language pack on Windows).",
  };
}

const OFFLINE_FASTER_WHISPER_SCRIPT = String.raw`
import os, sys, json, wave

os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
os.environ['HF_HUB_DISABLE_IMPLICIT_TOKEN'] = '1'

def emit(payload, code=0):
    print(json.dumps(payload), flush=True)
    sys.exit(code)

try:
    import numpy as np
    from faster_whisper import WhisperModel
except Exception:
    emit({'code': 'NO_RUNTIME', 'error': 'faster-whisper is not installed in this Python runtime.'}, 2)

def has_model(folder):
    if not folder or not os.path.isdir(folder):
        return False
    return all(os.path.isfile(os.path.join(folder, f)) for f in ('model.bin', 'config.json', 'tokenizer.json'))

def find_cached_model():
    owned_root = os.path.join(os.path.expanduser('~'), '.bycoda', 'voice', 'models')
    for name in ('whisper-small', 'whisper-base', 'whisper-tiny'):
        candidate = os.path.join(owned_root, name)
        if has_model(candidate):
            return candidate
    try:
        from huggingface_hub import try_to_load_from_cache
        for name in ('small', 'base', 'tiny'):
            found = try_to_load_from_cache('Systran/faster-whisper-' + name, 'model.bin')
            if isinstance(found, str):
                folder = os.path.dirname(found)
                if has_model(folder):
                    return folder
    except Exception:
        pass
    return None

model_path = find_cached_model()
if not model_path:
    emit({'code': 'NO_MODEL', 'error': 'No cached local Whisper model was found (offline only, no downloads).'}, 3)

pcm_path = os.environ.get('BYCODA_ANALYSIS_PCM')
audio_path = os.environ.get('BYCODA_ANALYSIS_FILE')

def load_audio():
    if pcm_path and os.path.isfile(pcm_path):
        with open(pcm_path, 'rb') as f:
            raw = f.read(16000 * 2 * 120)
        if len(raw) < 2 or len(raw) % 2 != 0:
            return np.zeros(0, dtype=np.float32)
        return np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768.0
    if not audio_path or not os.path.isfile(audio_path):
        raise RuntimeError('Audio input file is missing.')
    if audio_path.lower().endswith('.wav'):
        try:
            with wave.open(audio_path, 'rb') as wf:
                if wf.getsampwidth() == 2 and wf.getcomptype() == 'NONE':
                    rate = wf.getframerate()
                    channels = wf.getnchannels()
                    frames = wf.readframes(min(wf.getnframes(), rate * 120))
                    samples = np.frombuffer(frames, dtype='<i2').astype(np.float32) / 32768.0
                    if channels > 1:
                        samples = samples.reshape(-1, channels).mean(axis=1)
                    if rate != 16000 and samples.size > 1:
                        target_len = max(1, int(round(samples.size * 16000.0 / rate)))
                        xp = np.linspace(0.0, 1.0, samples.size, endpoint=False)
                        x = np.linspace(0.0, 1.0, target_len, endpoint=False)
                        samples = np.interp(x, xp, samples).astype(np.float32)
                    return samples
        except Exception:
            pass
    import av
    resampler = av.audio.resampler.AudioResampler(format='s16', layout='mono', rate=16000)
    chunks = []
    total_samples = 0
    with av.open(audio_path, mode='r') as container:
        for frame in container.decode(audio=0):
            for out in resampler.resample(frame):
                arr = out.to_ndarray().reshape(-1)
                chunks.append(arr)
                total_samples += arr.size
                if total_samples >= 16000 * 120:
                    break
            if total_samples >= 16000 * 120:
                break
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return (np.concatenate(chunks)[:16000 * 120].astype(np.float32)) / 32768.0

try:
    audio = load_audio()
    if audio.size == 0:
        emit({'text': ''}, 0)
    model = WhisperModel(model_path, device='cpu', compute_type='int8', cpu_threads=4, local_files_only=True)
    segments, _info = model.transcribe(audio, beam_size=1, condition_on_previous_text=False, without_timestamps=True)
    text = ' '.join(seg.text.strip() for seg in segments if seg.text and seg.text.strip()).strip()
    emit({'text': text}, 0)
except Exception as err:
    emit({'code': 'FAILED', 'error': str(err)}, 1)
`;

async function localVoicePythonCandidates(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<string[]> {
  const candidates: string[] = [];
  const home = env.USERPROFILE ?? env.HOME ?? homedir();
  if (home) {
    const owned =
      platform === "win32"
        ? join(home, ".bycoda", "voice", "Scripts", "python.exe")
        : join(home, ".bycoda", "voice", "bin", "python");
    if (await isRunnableFile(owned, platform)) candidates.push(owned);
  }
  const onPath = await findExecutableOnPath(
    platform === "win32" ? ["python", "python3"] : ["python3", "python"],
    env,
    platform,
  );
  if (onPath && !candidates.includes(onPath)) candidates.push(onPath);
  return candidates;
}

async function localGgmlModelPath(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const explicit = env.WHISPER_MODEL_PATH?.trim();
  if (explicit && (await isRegularFile(explicit))) return explicit;
  const home = env.USERPROFILE ?? env.HOME ?? homedir();
  if (!home) return undefined;
  const modelsDir = join(home, ".bycoda", "voice", "models");
  const entries = await readdir(modelsDir).catch(() => []);
  for (const entry of entries) {
    if (/^ggml-.*\.bin$/i.test(entry)) {
      const candidate = join(modelsDir, entry);
      if (await isRegularFile(candidate)) return candidate;
    }
  }
  return undefined;
}

async function decodeAudioToPcmFile(
  ffmpeg: string,
  inputFile: string,
  dir: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const pcmFile = join(dir, "audio.pcm");
  const res = await runGuardedProcess(
    ffmpeg,
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-y",
      "-i",
      inputFile,
      "-vn",
      "-sn",
      "-dn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-t",
      "120",
      "-f",
      "s16le",
      pcmFile,
    ],
    { timeoutMs: Math.min(timeoutMs, DEFAULT_PROCESS_TIMEOUT_MS), env, platform },
  );
  if (res.timedOut || res.exitCode !== 0) return undefined;
  const info = await stat(pcmFile).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_DECODED_PCM_BYTES) return undefined;
  return pcmFile;
}

/** Run local-only offline speech-to-text via cached faster-whisper or whisper-cli. */
export async function runLocalTranscribe(
  bytes: Uint8Array,
  mimeType: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<LocalTranscribeResult> {
  const pythons = await localVoicePythonCandidates(env, platform);
  const ffmpeg = await findExecutableOnPath(["ffmpeg"], env, platform);
  let missingModelError: string | undefined;

  if (pythons.length > 0) {
    return await withScratchDir(async (dir) => {
      const inputFile = await writeScratchFile(dir, `input${extensionForMime(mimeType)}`, bytes);
      const pcmFile = ffmpeg
        ? await decodeAudioToPcmFile(ffmpeg, inputFile, dir, timeoutMs, env, platform)
        : undefined;

      for (const python of pythons) {
        const res = await runGuardedProcess(python, ["-c", OFFLINE_FASTER_WHISPER_SCRIPT], {
          timeoutMs,
          env,
          platform,
          extraEnv: {
            BYCODA_ANALYSIS_FILE: inputFile,
            ...(pcmFile ? { BYCODA_ANALYSIS_PCM: pcmFile } : {}),
          },
        });
        if (res.timedOut) return { analysisError: "Local transcription timed out." };
        if (res.outputExceeded)
          return { analysisError: "Local transcription output exceeded the limit." };
        const lastLine = res.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
        let parsed: { text?: string; code?: string; error?: string } | undefined;
        if (lastLine) {
          try {
            parsed = JSON.parse(lastLine) as { text?: string; code?: string; error?: string };
          } catch {
            // Fall through to exit-code handling.
          }
        }
        if (res.exitCode === 0 && typeof parsed?.text === "string") {
          return { text: parsed.text.trim() };
        }
        if (parsed?.code === "NO_RUNTIME") continue;
        if (parsed?.code === "NO_MODEL") {
          missingModelError =
            "Local speech-to-text is unavailable: no cached local Whisper model was found (offline only, no downloads).";
          break;
        }
        if (parsed?.error) {
          return {
            analysisError: cleanAnalysisError(`Local transcription failed: ${parsed.error}`, dir),
          };
        }
        if (res.spawnError) continue;
        if (res.exitCode !== 0 && res.exitCode !== 2) {
          return {
            analysisError: cleanAnalysisError(
              `Local transcription failed: ${res.stderr || `exit ${res.exitCode}`}`,
              dir,
            ),
          };
        }
      }

      const cli = await runWhisperCli(dir, inputFile, mimeType, ffmpeg, timeoutMs, env, platform);
      if (cli) return cli;
      return {
        analysisError:
          missingModelError ??
          "Local speech-to-text is unavailable: no local Whisper runtime (faster-whisper or whisper-cli) was found.",
      };
    });
  }

  const whisperCli = await findExecutableOnPath(["whisper-cli"], env, platform);
  if (whisperCli) {
    return await withScratchDir(async (dir) => {
      const inputFile = await writeScratchFile(dir, `input${extensionForMime(mimeType)}`, bytes);
      return (
        (await runWhisperCli(dir, inputFile, mimeType, ffmpeg, timeoutMs, env, platform)) ?? {
          analysisError:
            "Local speech-to-text is unavailable: no cached local Whisper model was found (offline only, no downloads).",
        }
      );
    });
  }

  return {
    analysisError:
      "Local speech-to-text is unavailable: no local Whisper runtime (faster-whisper or whisper-cli) was found.",
  };
}

async function runWhisperCli(
  dir: string,
  inputFile: string,
  mimeType: string,
  ffmpeg: string | undefined,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<LocalTranscribeResult | undefined> {
  const whisperCli = await findExecutableOnPath(["whisper-cli"], env, platform);
  if (!whisperCli) return undefined;
  const model = await localGgmlModelPath(env);
  if (!model) {
    return {
      analysisError:
        "Local speech-to-text is unavailable: no cached local Whisper model was found (offline only, no downloads).",
    };
  }
  let wavFile = inputFile;
  if (mimeType !== "audio/wav" && ffmpeg) {
    const converted = join(dir, "audio.wav");
    const conv = await runGuardedProcess(
      ffmpeg,
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-y",
        "-i",
        inputFile,
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-t",
        "120",
        converted,
      ],
      { timeoutMs: Math.min(timeoutMs, DEFAULT_PROCESS_TIMEOUT_MS), env, platform },
    );
    if (conv.exitCode === 0) wavFile = converted;
  }
  const res = await runGuardedProcess(
    whisperCli,
    ["-m", model, "-f", wavFile, "-nt", "--no-prints"],
    { timeoutMs, env, platform },
  );
  if (res.timedOut) return { analysisError: "Local transcription timed out." };
  if (res.outputExceeded)
    return { analysisError: "Local transcription output exceeded the limit." };
  if (res.exitCode !== 0) {
    return {
      analysisError: cleanAnalysisError(
        `Local transcription failed: ${res.stderr || `exit ${res.exitCode}`}`,
        dir,
      ),
    };
  }
  return { text: res.stdout.trim() };
}

/** Extract local video container metadata via ffprobe (metadata only, never fetches external refs). */
export async function runLocalVideoProbe(
  bytes: Uint8Array,
  mimeType: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<LocalVideoProbeResult> {
  const ffprobe = await findExecutableOnPath(["ffprobe"], env, platform);
  if (!ffprobe) {
    return {
      analysisError: "Video metadata analysis is unavailable: ffprobe was not found on PATH.",
    };
  }
  return await withScratchDir(async (dir) => {
    const file = await writeScratchFile(dir, `input${extensionForMime(mimeType)}`, bytes);
    const res = await runGuardedProcess(
      ffprobe,
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        file,
      ],
      { timeoutMs, env, platform, maxStdoutBytes: 256 * 1024 },
    );
    if (res.timedOut) return { analysisError: "Video metadata analysis timed out." };
    if (res.outputExceeded)
      return { analysisError: "Video metadata analysis output exceeded the limit." };
    if (res.spawnError)
      return { analysisError: cleanAnalysisError(`Video probe failed: ${res.spawnError}`, dir) };
    if (res.exitCode !== 0)
      return {
        analysisError: cleanAnalysisError(
          `Video probe failed: ${res.stderr || `exit ${res.exitCode}`}`,
          dir,
        ),
      };
    let parsed: {
      streams?: Array<{
        codec_type?: unknown;
        width?: unknown;
        height?: unknown;
        duration?: unknown;
      }>;
      format?: { duration?: unknown };
    };
    try {
      parsed = JSON.parse(res.stdout) as typeof parsed;
    } catch {
      return { analysisError: "Video probe returned invalid metadata." };
    }
    const videoStream = Array.isArray(parsed.streams)
      ? parsed.streams.find((stream) => stream?.codec_type === "video")
      : undefined;
    if (!videoStream) return { analysisError: "Video container has no video stream." };
    const width =
      typeof videoStream.width === "number" &&
      Number.isInteger(videoStream.width) &&
      videoStream.width > 0 &&
      videoStream.width <= 65_536
        ? videoStream.width
        : undefined;
    const height =
      typeof videoStream.height === "number" &&
      Number.isInteger(videoStream.height) &&
      videoStream.height > 0 &&
      videoStream.height <= 65_536
        ? videoStream.height
        : undefined;
    const rawDuration = parsed.format?.duration ?? videoStream.duration;
    const seconds =
      typeof rawDuration === "number"
        ? rawDuration
        : typeof rawDuration === "string"
          ? Number(rawDuration)
          : Number.NaN;
    const durationMs =
      Number.isFinite(seconds) && seconds >= 0 && seconds <= 86_400
        ? Math.round(seconds * 1000)
        : undefined;
    return {
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
  });
}

/** Optional local Poppler fallback when in-process PDF extraction is unavailable. */
export async function runLocalPdfCli(
  bytes: Uint8Array,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<LocalPdfCliResult> {
  const pdftotext = await findExecutableOnPath(["pdftotext"], env, platform);
  const pdfinfo = await findExecutableOnPath(["pdfinfo"], env, platform);
  if (!pdftotext && !pdfinfo) {
    return {
      analysisError: "Local PDF analysis is unavailable: no local PDF parser was available.",
    };
  }
  return await withScratchDir(async (dir) => {
    const file = await writeScratchFile(dir, "input.pdf", bytes);
    let pages: number | undefined;
    if (pdfinfo) {
      const info = await runGuardedProcess(pdfinfo, [file], {
        timeoutMs: Math.min(timeoutMs, 5_000),
        env,
        platform,
        maxStdoutBytes: 64 * 1024,
      });
      if (info.exitCode === 0) {
        const match = info.stdout.match(/^Pages:\s+(\d+)/m);
        if (match) {
          const count = Number(match[1]);
          if (Number.isInteger(count) && count >= 0) pages = count;
        }
      }
    }
    if (!pdftotext) {
      return pages !== undefined
        ? { pages, analysisError: "PDF text extraction is unavailable: pdftotext was not found." }
        : { analysisError: "PDF text extraction is unavailable: pdftotext was not found." };
    }
    const res = await runGuardedProcess(pdftotext, ["-nopgbrk", "-enc", "UTF-8", file, "-"], {
      timeoutMs,
      env,
      platform,
    });
    if (res.timedOut) return { analysisError: "PDF text extraction timed out." };
    if (res.outputExceeded)
      return { analysisError: "PDF text extraction output exceeded the limit." };
    if (res.exitCode !== 0) {
      return {
        analysisError: cleanAnalysisError(
          `PDF text extraction failed: ${res.stderr || `exit ${res.exitCode}`}`,
          dir,
        ),
      };
    }
    return {
      text: res.stdout.trim(),
      ...(pages !== undefined ? { pages } : {}),
    };
  });
}

import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { bundledBykitPath, bundledBykitVersion, withBundledBykit } from "../bykit/bykit-path";
import { spawnOffMainThread } from "../execution/spawn-worker";
import { addLaunchStage, awaitedOperation, operationStage } from "../execution/awaited-operation";
import { resolveOnPath } from "../mcp/hub/launch";
import {
  DEFAULT_LABEL,
  DEFAULT_TIMEOUT_SECONDS,
  headlessCalls,
  headlessCloseArgs,
  headlessCoverScript,
  headlessFirstTarget,
  headlessLooks,
  headlessPageArgs,
  headlessSessionName,
  headlessShotArgs,
  type HeadlessPageInput,
} from "./headless-tools";
import { headlessDocumentScript, HeadlessRequests } from "./headless-network";

/** `page --session` first shipped in bykit 0.2.4. */
export const MIN_BYKIT_VERSION = "0.2.4";
/** Characters of page output returned to the agent. */
export const HEADLESS_TEXT_LIMIT = 40_000;
/** Largest screenshot returned to the agent. */
export const HEADLESS_IMAGE_LIMIT_BYTES = 4 * 1024 * 1024;
/** No further step starts after this, so a call ends inside the 60 s some providers allow. */
const STEPS_BUDGET_MS = 40_000;
/** Dialogs a failed step may have left on top of each other. */
const MAX_LEFT_OPEN = 3;
/** Lets a closing dialog finish its transition. */
const CLOSE_SETTLE_MS = 250;
/** The Host deadline is bykit's own `--timeout` plus this grace. */
const DEADLINE_GRACE_MS = 15_000;
/**
 * `--close` can need 61 s: 30 s for the session lock, 6 s for a clean browser exit, 22 s of
 * process waits when it has to be killed (Windows) and 3 s to remove the profile.
 */
const CLOSE_DEADLINE_MS = 70_000;
/** Host shutdown has 45 s in total (HOST_SHUTDOWN_DEADLINE_MS); its closes run in parallel. */
const SHUTDOWN_CLOSE_DEADLINE_MS = 20_000;
const VERSION_DEADLINE_MS = 5_000;
const LOOKUP_DEADLINE_MS = 1_500;
const VERSION_CACHE_MS = 60_000;
/** Output kept per stream; anything past it is clipped anyway. */
const OUTPUT_LIMIT_BYTES = 1024 * 1024;

/** Extract only watchers launched from this exact bundled executable. */
export function watcherSessions(output: string, binary: string, windows: boolean): string[] {
  const rows: { executable: string; command: string }[] = [];
  if (windows) {
    try {
      const parsed: unknown = JSON.parse(output);
      if (!Array.isArray(parsed)) return [];
      for (const row of parsed) {
        if (typeof row?.ExecutablePath === "string" && typeof row?.CommandLine === "string")
          rows.push({ executable: row.ExecutablePath, command: row.CommandLine });
      }
    } catch {
      return [];
    }
  } else {
    for (const line of output.split("\n")) {
      const command = line.trim().replace(/^\d+\s+/, "");
      if (command.startsWith(`${binary} `)) rows.push({ executable: binary, command });
    }
  }
  const names = new Set<string>();
  for (const row of rows) {
    if (windows ? row.executable.toLowerCase() !== binary.toLowerCase() : row.executable !== binary)
      continue;
    // Watcher is spawned directly with exactly these first two arguments.
    const command = row.command.trim();
    const prefix = command.startsWith('"') ? `"${row.executable}"` : row.executable;
    if (command.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) continue;
    const match = /^\s+__session-watch\s+([A-Za-z0-9_-]{1,32})(?:\s|$)/.exec(
      command.slice(prefix.length),
    );
    if (match) names.add(match[1]);
  }
  return [...names];
}

/** A bykit binary: `file` plus leading `args` (tests run a script through Node). */
export type BykitCommand = { file: string; args?: string[]; version?: string };
export type HeadlessResult = {
  ok: boolean;
  exitCode: number;
  text: string;
  truncated?: true;
  /** Sent to the agent as image content. */
  frame?: HeadlessFrame;
  /** The pictures of a call with steps, in the order its text numbers them. */
  frames?: HeadlessFrame[];
};
type HeadlessFrame = { mimeType: "image/png"; data: string };
export type HeadlessContext = {
  projectId: string;
  sessionId: string;
  /** The conversation's working folder: bykit's cwd and the only place file:// may point. */
  root: string;
  authorized: () => Promise<boolean>;
};
export type HeadlessCloseInput = { label?: string; all?: boolean };
type Run = { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean };

/** Decodes child output lossily per line: one invalid byte never drops the rest. */
function decodeLines(chunks: Buffer[]): string {
  const bytes = Buffer.concat(chunks);
  const lines: string[] = [];
  let start = 0;
  for (let index = bytes.indexOf(10); index >= 0; index = bytes.indexOf(10, start)) {
    lines.push(bytes.subarray(start, index).toString("utf8").replace(/\r$/, ""));
    start = index + 1;
  }
  lines.push(bytes.subarray(start).toString("utf8"));
  return lines.join("\n").trimEnd();
}

function runBykit(
  command: BykitCommand,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; deadlineMs: number; stop?: AbortSignal },
): Promise<Run> {
  return new Promise((resolve, reject) => {
    if (options.stop?.aborted) {
      resolve({ exitCode: null, stdout: "", stderr: "", timedOut: true });
      return;
    }
    const child = spawnOffMainThread(command.file, [...(command.args ?? []), ...args], {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      killTreeOnKill: true,
      // An agent or the owner waits for it; screen refreshes start after it.
      priority: "urgent",
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const collect = (target: Buffer[]) => {
      let size = 0;
      return (chunk: Buffer) => {
        if (size >= OUTPUT_LIMIT_BYTES) return;
        target.push(chunk.subarray(0, OUTPUT_LIMIT_BYTES - size));
        size += chunk.byteLength;
      };
    };
    child.stdout!.on("data", collect(stdout));
    child.stderr!.on("data", collect(stderr));
    let timedOut = false;
    let settled = false;
    const abort = () => {
      if (settled || timedOut) return;
      timedOut = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(abort, options.deadlineMs);
    timer.unref?.();
    options.stop?.addEventListener("abort", abort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      options.stop?.removeEventListener("abort", abort);
    };
    child.once("error", (error: Error) => {
      if (settled) return;
      if (error.name === "AbortError") timedOut = true;
      else {
        settled = true;
        cleanup();
        reject(error);
      }
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      addLaunchStage("bykit", child.launchTiming);
      resolve({
        exitCode: code,
        stdout: decodeLines(stdout),
        stderr: decodeLines(stderr),
        timedOut,
      });
    });
  });
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  return await Promise.race([work.catch(() => undefined), deadline]).finally(() =>
    clearTimeout(timer),
  );
}

/** -1, 0 or 1; parts missing from a version count as 0. */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parse(left), parse(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** The bundled bykit, else bykit on PATH (lookup bounded like the bykit hint's). */
export async function locateBykit(env: NodeJS.ProcessEnv): Promise<BykitCommand | undefined> {
  const bundled = bundledBykitPath();
  if (bundled) return { file: bundled, version: bundledBykitVersion() };
  const found = await withDeadline(resolveOnPath("bykit", env), LOOKUP_DEADLINE_MS);
  return found ? { file: found } : undefined;
}

const unavailable = (found: string) =>
  new Error(`headless.page needs bykit ${MIN_BYKIT_VERSION} or newer; this Host has ${found}.`);

/**
 * Runs `bykit page --session` for conversation tools. Session names are derived from the
 * caller's project and session, and every name this Host used is closed at shutdown.
 */
export class HeadlessPages {
  /** Session names per conversation (`projectId NUL sessionId`), for shutdown cleanup. */
  private readonly sessions = new Map<string, Set<string>>();
  private cached?: { at: number; command: BykitCommand };
  private closed = false;
  /** Stops in-flight calls at Host shutdown, before their sessions are closed. */
  private readonly stopping = new AbortController();

  constructor(
    private readonly options: {
      locate?: (env: NodeJS.ProcessEnv) => Promise<BykitCommand | undefined>;
      env?: () => NodeJS.ProcessEnv;
      now?: () => number;
      /** Overrides the 15 s grace past bykit's own timeout (tests). */
      deadlineGraceMs?: number;
      /** Overrides the time in which steps may start (tests). */
      stepsBudgetMs?: number;
    } = {},
  ) {}

  private env() {
    return this.options.env?.() ?? withBundledBykit({ ...process.env });
  }

  /** The usable bykit, or a clear error naming the version this Host has. */
  async bykit(): Promise<BykitCommand> {
    const now = this.options.now?.() ?? Date.now();
    if (this.cached && now - this.cached.at < VERSION_CACHE_MS) return this.cached.command;
    const env = this.env();
    const command = await (this.options.locate ?? locateBykit)(env);
    if (!command) throw unavailable("none (no bundled bykit and none on PATH)");
    let version = command.version;
    if (!version) {
      const run = await runBykit(command, ["--version"], {
        env,
        deadlineMs: VERSION_DEADLINE_MS,
      }).catch(() => undefined);
      version = run?.exitCode === 0 ? /\d+\.\d+\.\d+/.exec(run.stdout)?.[0] : undefined;
    }
    if (!version) throw unavailable("a bykit whose version could not be read");
    if (compareVersions(version, MIN_BYKIT_VERSION) < 0) throw unavailable(version);
    this.cached = { at: now, command: { ...command, version } };
    return this.cached.command;
  }

  async call(action: string, input: Record<string, unknown>, context: HeadlessContext) {
    return await awaitedOperation(action, async () => {
      if (action === "headless.page") return await this.page(input as HeadlessPageInput, context);
      if (action === "headless.close")
        return await this.close(input as HeadlessCloseInput, context);
      throw new Error("Unknown headless action.");
    });
  }

  async page(input: HeadlessPageInput, context: HeadlessContext): Promise<HeadlessResult> {
    const { steps } = input;
    if (!input.network && !steps?.some((step) => step.network))
      return steps ? await this.pageSteps(input, context) : await this.look(input, context);
    const opened = [input, ...(steps ?? [])].flatMap(({ url }) => (url ? [url] : []));
    const requests = new HeadlessRequests(opened);
    const asked = { ...input, network: true };
    const page = steps
      ? await this.pageSteps(asked, context, requests)
      : await this.look(asked, context, { requests });
    page.text += `\n${requests.report()}`;
    return page;
  }

  /** Runs every look on the same page. A failed one is a part of the answer, like the others. */
  private async pageSteps(
    input: HeadlessPageInput,
    context: HeadlessContext,
    requests?: HeadlessRequests,
  ): Promise<HeadlessResult> {
    const looks = headlessLooks(input);
    const started = monotonicNow();
    const frames: HeadlessFrame[] = [];
    const parts: string[] = [];
    let ok = true;
    let truncated = false;
    let room = HEADLESS_TEXT_LIMIT;
    let imageRoom = HEADLESS_IMAGE_LIMIT_BYTES;
    const opening = looks.length - input.steps!.length;
    for (const [index, look] of looks.entries()) {
      const title = index < opening ? "open" : `step ${index - opening + 1}`;
      if (index && elapsedSince(started) > (this.options.stepsBudgetMs ?? STEPS_BUDGET_MS)) {
        parts.push(`=== ${title} and later: not run, the call took too long ===`);
        ok = false;
        break;
      }
      const opens = index === 0 && look.url !== undefined;
      let page: HeadlessResult;
      let note = "";
      try {
        // `ok` is false once a step failed. What it left open must not fail this one too.
        // If that cannot be found out, the look itself tells what is wrong.
        if (!ok) note = await this.uncover(look, context).catch(() => "");
        page = await this.look(look, context, { imageLimit: imageRoom, requests });
        // Without the page there is nothing to go through.
        if (opens && !page.ok) return page;
      } catch (error) {
        if (this.closed || opens) throw error;
        // A lost authority ends the call here.
        await this.admit(context);
        page = {
          ok: false,
          exitCode: 1,
          text: error instanceof Error ? error.message : String(error),
        };
      }
      if (page.frame) {
        frames.push(page.frame);
        imageRoom -= Buffer.byteLength(page.frame.data, "base64");
      }
      const text = truncateGraphemes(note + page.text, Math.max(room, 200), "\n[clipped]");
      room -= text.length;
      truncated ||= page.truncated === true || text !== note + page.text;
      ok &&= page.ok;
      const marks = `${page.ok ? "" : ", failed"}${page.frame ? `, picture ${frames.length}` : ""}`;
      parts.push(`=== ${title}${marks} ===\n${text}`);
    }
    return {
      ok,
      exitCode: ok ? 0 : 1,
      text: parts.join("\n"),
      ...(truncated ? { truncated } : {}),
      ...(frames.length ? { frames } : {}),
    };
  }

  /**
   * After a failed step, closes with Escape the dialog or menu that covers the element this look
   * starts on. Without an earlier failure it stays: then the cover is a finding about the page.
   */
  private async uncover(input: HeadlessPageInput, context: HeadlessContext): Promise<string> {
    const target = input.url === undefined ? headlessFirstTarget(input) : undefined;
    if (!target) return "";
    const { label, size, theme, timeoutSeconds } = input;
    const probe = { label, size, theme, timeoutSeconds, eval: headlessCoverScript(target) };
    const cover = async (close: boolean) => {
      const page = await this.look(
        close ? { ...probe, press: ["Escape"], waitMs: CLOSE_SETTLE_MS } : probe,
        context,
      );
      const name = page.ok ? page.text.split("--- eval ---\n")[1] : undefined;
      return name ? truncateGraphemes(name.split("\n")[0], 80) : "";
    };
    const closed: string[] = [];
    let name = await cover(false);
    while (name && closed.length < MAX_LEFT_OPEN) {
      closed.push(name);
      name = await cover(true);
    }
    return closed.length
      ? `[pressed Escape first: after the failed step, ${closed.join(", ")} still covered ${target}]\n`
      : "";
  }

  private async look(
    input: HeadlessPageInput,
    context: HeadlessContext,
    {
      imageLimit = HEADLESS_IMAGE_LIMIT_BYTES,
      requests,
    }: { imageLimit?: number; requests?: HeadlessRequests } = {},
  ): Promise<HeadlessResult> {
    await this.admit(context);
    if (input.url !== undefined) await assertPageUrl(input.url, context.root);
    const command = await operationStage("bykitLookup", () => this.bykit());
    const name = this.track(context, input.label);
    const seconds = input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    const started = monotonicNow();
    const call = async (part: HeadlessPageInput) => {
      // All calls of a look share its time.
      const left = Math.max(1, Math.ceil(seconds - elapsedSince(started) / 1000));
      const args = headlessPageArgs(name, { ...part, timeoutSeconds: left });
      const run = await this.run(command, args, context.root, {
        deadlineMs: left * 1000 + (this.options.deadlineGraceMs ?? DEADLINE_GRACE_MS),
        what: "headless.page",
      });
      return result(
        requests ? { ...run, stdout: requests.take(run.stdout) } : run,
        "headless.page",
      );
    };
    const calls = headlessCalls(input);
    const earlier: string[] = [];
    let page: HeadlessResult;
    for (;;) {
      page = await call(calls.shift()!);
      if (!page.ok || !calls.length) break;
      // Only a console message or a dialog of an earlier part is news.
      if (/^--- (?!console: 0 )/m.test(page.text)) earlier.push(page.text);
    }
    if (earlier.length) page.text = [...earlier, page.text].join("\n");
    if (input.screenshot)
      await this.addScreenshot(page, command, name, input, context.root, imageLimit);
    if (requests) {
      const { label, size, theme } = input;
      const record = await call({ label, size, theme, eval: headlessDocumentScript }).catch(
        () => undefined,
      );
      requests.addDocument(record?.ok ? record.text : undefined);
    }
    if (!(await context.authorized())) throw new Error("Session authority revoked.");
    return page;
  }

  /** The page call already ran, so a failed capture is a note in its result, not an error. */
  private async addScreenshot(
    page: HeadlessResult,
    command: BykitCommand,
    session: string,
    input: HeadlessPageInput,
    root: string,
    limit: number,
  ) {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-headless-"));
    try {
      const out = join(folder, "page.png");
      const seconds = input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
      const run = await this.run(command, headlessShotArgs(session, input, out), root, {
        deadlineMs: seconds * 1000 + (this.options.deadlineGraceMs ?? DEADLINE_GRACE_MS),
        what: "headless.page screenshot",
      });
      if (run.exitCode !== 0) throw new Error(run.stderr || run.stdout || "bykit failed");
      if ((await stat(out)).size > limit)
        throw new Error("the pictures of a call are over 4 MB; use a smaller size");
      page.frame = { mimeType: "image/png", data: (await readFile(out)).toString("base64") };
    } catch (error) {
      if (this.closed) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      page.text += `\n[no screenshot: ${truncateGraphemes(reason, 500)}]`;
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async close(input: HeadlessCloseInput, context: HeadlessContext): Promise<HeadlessResult> {
    await this.admit(context);
    if (!input.all)
      return await this.closeOne(
        headlessSessionName(context.projectId, context.sessionId, input.label),
        context,
      );
    const names = this.trackedSessions(context.projectId, context.sessionId);
    const failed = (
      await Promise.all(
        names.map((name) =>
          this.closeOne(name, context).catch((error: unknown) => ({
            ok: false,
            text: error instanceof Error ? error.message : String(error),
          })),
        ),
      )
    ).filter((closed) => !closed.ok);
    return {
      ok: !failed.length,
      exitCode: failed.length ? 1 : 0,
      text: [
        `Closed ${names.length - failed.length} of ${names.length} pages.`,
        ...failed.map((closed) => closed.text),
      ].join("\n"),
    };
  }

  private async closeOne(name: string, context: HeadlessContext): Promise<HeadlessResult> {
    const command = await operationStage("bykitLookup", () => this.bykit());
    const run = await this.run(command, headlessCloseArgs(name), context.root, {
      deadlineMs: CLOSE_DEADLINE_MS,
      what: "headless.close",
    });
    const closed = result(run, "headless.close");
    if (closed.ok) this.untrack(context, name);
    return closed;
  }

  /** Closes every session this Host started; best effort, each with its own deadline. */
  async closeAll(): Promise<void> {
    const end = Date.now() + 38_000;
    this.closed = true;
    this.stopping.abort();
    const names = [...this.sessions.values()].flatMap((set) => [...set]);
    this.sessions.clear();
    const env = this.env();
    if (names.length) {
      const command = await this.bykit().catch(() => undefined);
      if (command)
        await Promise.allSettled(
          names.map((name) =>
            runBykit(command, headlessCloseArgs(name), {
              env,
              deadlineMs: SHUTDOWN_CLOSE_DEADLINE_MS,
            }),
          ),
        );
    }
    const binary = bundledBykitPath();
    if (!binary) return;
    const windows = process.platform === "win32";
    const query = windows
      ? {
          file: "powershell.exe",
          args: [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$rows = @(Get-CimInstance Win32_Process -Filter \"Name = 'bykit.exe'\" | Select-Object ExecutablePath,CommandLine); ConvertTo-Json -InputObject $rows -Compress",
          ],
        }
      : { file: "ps", args: ["-eo", "pid=,args="] };
    const listing = await runBykit(query, [], { env, deadlineMs: 3_000 }).catch(() => undefined);
    if (!listing || listing.exitCode !== 0) return;
    const remaining = Math.min(SHUTDOWN_CLOSE_DEADLINE_MS, end - Date.now());
    if (remaining <= 0) return;
    await Promise.allSettled(
      watcherSessions(listing.stdout, binary, windows).map((name) =>
        runBykit({ file: binary }, headlessCloseArgs(name), { env, deadlineMs: remaining }),
      ),
    );
  }

  private async admit(context: HeadlessContext) {
    if (this.closed) throw new Error("The Host is shutting down; headless sessions are closed.");
    if (!(await context.authorized())) throw new Error("Session authority revoked.");
  }

  private track(context: HeadlessContext, label = DEFAULT_LABEL) {
    const name = headlessSessionName(context.projectId, context.sessionId, label);
    const key = `${context.projectId}\0${context.sessionId}`;
    const names = this.sessions.get(key) ?? new Set<string>();
    names.add(name);
    this.sessions.set(key, names);
    return name;
  }

  private untrack(context: HeadlessContext, name: string) {
    const key = `${context.projectId}\0${context.sessionId}`;
    const names = this.sessions.get(key);
    names?.delete(name);
    if (names && !names.size) this.sessions.delete(key);
  }

  private async run(
    command: BykitCommand,
    args: string[],
    cwd: string,
    options: { deadlineMs: number; what: string },
  ) {
    const run = await operationStage("bykit", () =>
      runBykit(command, args, {
        cwd,
        env: this.env(),
        deadlineMs: options.deadlineMs,
        stop: this.stopping.signal,
      }),
    ).catch((error: NodeJS.ErrnoException) => {
      this.cached = undefined;
      throw error.code === "ENOENT" ? unavailable("none (the bykit binary is missing)") : error;
    });
    if (run.timedOut && this.closed)
      throw new Error("The Host is shutting down; headless sessions are closed.");
    if (run.timedOut)
      throw new Error(
        `${options.what} did not finish within ${Math.round(options.deadlineMs / 1000)} s and was stopped; the session's browser is kept until headless.close or 15 idle minutes.`,
      );
    return run;
  }

  /** Session names tracked for a conversation; for tests and diagnostics. */
  trackedSessions(projectId: string, sessionId: string): string[] {
    return [...(this.sessions.get(`${projectId}\0${sessionId}`) ?? [])];
  }
}

/** http(s) anywhere; file:// only for an existing path inside the conversation's folder. */
async function assertPageUrl(url: string, root: string) {
  const rejected = new Error(
    "url must be an http:// or https:// URL, or a file:// URL inside this conversation's project folder.",
  );
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw rejected;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return;
  if (parsed.protocol !== "file:") throw rejected;
  try {
    const [target, folder] = await Promise.all([realpath(fileURLToPath(parsed)), realpath(root)]);
    const inside = relative(folder, target);
    if (inside.startsWith("..") || isAbsolute(inside)) throw rejected;
  } catch {
    throw rejected;
  }
}

function result(run: Run, what: string): HeadlessResult {
  const text = [run.stdout, run.stderr].filter(Boolean).join("\n");
  if (run.exitCode === 2)
    throw new Error(
      `Invalid ${what} input: ${truncateGraphemes(text || "rejected by bykit", 2000)}`,
    );
  if (run.exitCode !== 0 && run.exitCode !== 1)
    throw new Error(
      `${what} failed: bykit exited with ${run.exitCode ?? "a signal"}. ${text}`.trim(),
    );
  const ok = run.exitCode === 0;
  if (text.length <= HEADLESS_TEXT_LIMIT) return { ok, exitCode: run.exitCode, text };
  return {
    ok,
    exitCode: run.exitCode,
    text: `${truncateGraphemes(text, HEADLESS_TEXT_LIMIT, "")}\n[output clipped at ${HEADLESS_TEXT_LIMIT} characters; narrow it with a text or html selector or eval]`,
    truncated: true,
  };
}

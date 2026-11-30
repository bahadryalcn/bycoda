import { Session } from "node:inspector";
// oxlint-disable-next-line no-restricted-imports -- profile files are scratch output, never read back by the Host
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

type CallFrame = { functionName: string; url: string; lineNumber: number; columnNumber: number };
type ProfileNode = { id: number; callFrame: CallFrame };
type CpuProfile = {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
  startTime: number;
  endTime: number;
};

export type TopFunction = {
  function: string;
  file: string;
  line: number;
  selfMs: number;
  selfPct: number;
};
export type ProfileSummary = { thread: string; file: string; totalMs: number; top: TopFunction[] };

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function toFile(url: string): string {
  if (!url) return "(native)";
  try {
    if (url.startsWith("file:"))
      return relative(repoRoot, fileURLToPath(url)).replaceAll("\\", "/");
  } catch {
    // keep the raw URL
  }
  return url.replace(/^node:/, "node:");
}

/** Top self-time functions of a profile, grouped by function name and source file. */
export function summarizeProfile(
  profile: CpuProfile,
  thread: string,
  file: string,
  limit = 25,
): ProfileSummary {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map<string, TopFunction>();
  let total = 0;
  profile.samples.forEach((id, index) => {
    const delta = (profile.timeDeltas[index] ?? 0) / 1000;
    total += delta;
    const frame = nodes.get(id)?.callFrame;
    if (!frame) return;
    const name = frame.functionName || "(anonymous)";
    const path = toFile(frame.url);
    const key = `${name}@${path}:${frame.lineNumber + 1}`;
    const entry = self.get(key) ?? {
      function: name,
      file: path,
      line: frame.lineNumber + 1,
      selfMs: 0,
      selfPct: 0,
    };
    entry.selfMs += delta;
    self.set(key, entry);
  });
  const top = [...self.values()]
    .sort((a, b) => b.selfMs - a.selfMs)
    .slice(0, limit)
    .map((entry) => ({
      ...entry,
      selfMs: Math.round(entry.selfMs * 10) / 10,
      selfPct: total ? Math.round((entry.selfMs / total) * 1000) / 10 : 0,
    }));
  return { thread, file, totalMs: Math.round(total), top };
}

/**
 * CPU profiles of the Host main thread and, through the inspector's NodeWorker domain, of its
 * database workers. Workers must exist after `attach()` to be reachable. Profiled runs are
 * marked by the caller and never mixed with normal results.
 */
export class H1Profiler {
  private readonly session = new Session();
  private readonly workers = new Map<string, string>();
  private readonly waiting = new Map<
    number,
    (result: { result?: unknown; error?: unknown }) => void
  >();
  private sequence = 0;
  private note: string | null = null;
  private attached = false;
  private active: { label: string; started: Set<string> } | undefined;

  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true });
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.session.connect();
    this.session.on("NodeWorker.attachedToWorker", (message) => {
      const params = (
        message as {
          params: { sessionId: string; workerInfo: { workerId: string; title?: string } };
        }
      ).params;
      this.workers.set(params.sessionId, params.workerInfo.title || params.workerInfo.workerId);
    });
    this.session.on("NodeWorker.detachedFromWorker", (message) => {
      this.workers.delete((message as { params: { sessionId: string } }).params.sessionId);
    });
    this.session.on("NodeWorker.receivedMessageFromWorker", (message) => {
      const params = (message as { params: { sessionId: string; message: string } }).params;
      const reply = JSON.parse(params.message) as {
        id?: number;
        result?: unknown;
        error?: unknown;
      };
      if (reply.id !== undefined) this.waiting.get(reply.id)?.(reply);
    });
    this.session.post("NodeWorker.enable", { waitForDebuggerOnStart: false }, (error) => {
      if (error)
        this.note = `NodeWorker.enable failed: ${error.message}; worker profiles unavailable`;
    });
  }

  private post(method: string, params?: object): Promise<any> {
    return new Promise((resolve, reject) =>
      this.session.post(method, params as never, (error, result) =>
        error ? reject(error) : resolve(result),
      ),
    );
  }

  private toWorker(sessionId: string, method: string, params?: object): Promise<any> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`worker ${method} timed out`));
      }, 15_000);
      this.waiting.set(id, (reply) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        if (reply.error) reject(new Error(JSON.stringify(reply.error)));
        else resolve(reply.result);
      });
      this.post("NodeWorker.sendMessageToWorker", {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      }).catch(reject);
    });
  }

  async begin(label: string): Promise<void> {
    const started = new Set<string>(["main"]);
    await this.post("Profiler.enable");
    await this.post("Profiler.setSamplingInterval", { interval: 1000 });
    await this.post("Profiler.start");
    for (const sessionId of this.workers.keys()) {
      try {
        await this.toWorker(sessionId, "Profiler.enable");
        await this.toWorker(sessionId, "Profiler.setSamplingInterval", { interval: 1000 });
        await this.toWorker(sessionId, "Profiler.start");
        started.add(sessionId);
      } catch (error) {
        this.note = `a worker profile could not start: ${(error as Error).message}`;
      }
    }
    this.active = { label, started };
  }

  async end(): Promise<{ profiles: ProfileSummary[]; note: string | null }> {
    const active = this.active;
    this.active = undefined;
    const summaries: ProfileSummary[] = [];
    if (!active) return { profiles: summaries, note: "no profile was active" };
    const save = (thread: string, profile: CpuProfile) => {
      const file = join(this.directory, `${active.label}.${thread}.cpuprofile`);
      writeFileSync(file, JSON.stringify(profile));
      summaries.push(summarizeProfile(profile, thread, file));
    };
    const main = (await this.post("Profiler.stop")) as { profile: CpuProfile };
    save("main", main.profile);
    let index = 0;
    for (const sessionId of active.started) {
      if (sessionId === "main") continue;
      try {
        const stopped = (await this.toWorker(sessionId, "Profiler.stop")) as {
          profile: CpuProfile;
        };
        save(
          `worker${index++}-${(this.workers.get(sessionId) ?? "worker").replace(/[^A-Za-z0-9_.-]/g, "_")}`,
          stopped.profile,
        );
      } catch (error) {
        this.note = `a worker profile could not be read: ${(error as Error).message}`;
      }
    }
    return {
      profiles: summaries,
      note:
        this.note ??
        (summaries.length === 1
          ? "only the main thread was profiled: no database worker was attached"
          : "main thread and database workers profiled; positions come from vite-transformed code and can differ by a few lines"),
    };
  }

  detach(): void {
    if (this.attached) this.session.disconnect();
    this.attached = false;
  }
}

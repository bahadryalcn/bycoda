// Summary of a traced run: main-thread time split (script / style / layout / paint) from the Chromium
// trace, and the top self-time functions of the CPU profile mapped to source files through the build's
// source maps. Traced runs carry profiler overhead; the runner marks them and never mixes them with
// normal results.

type TraceEvent = {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  cat?: string;
  args?: { name?: string };
};
type CallFrame = { functionName: string; url: string; lineNumber: number; columnNumber: number };
type ProfileNode = { id: number; callFrame: CallFrame };
type CpuProfile = { nodes: ProfileNode[]; samples?: number[]; timeDeltas?: number[] };

const SCRIPT = new Set([
  "FunctionCall",
  "EvaluateScript",
  "v8.compile",
  "v8.run",
  "EventDispatch",
  "TimerFire",
  "FireAnimationFrame",
  "FireIdleCallback",
  "RunMicrotasks",
  "ParseHTML",
  "XHRReadyStateChange",
  "MessageEvent",
]);
const STYLE = new Set(["UpdateLayoutTree", "RecalculateStyles"]);
const LAYOUT = new Set(["Layout"]);
const PAINT = new Set([
  "PrePaint",
  "Paint",
  "Layerize",
  "UpdateLayer",
  "UpdateLayerTree",
  "Commit",
  "CompositeLayers",
  "RasterTask",
  "ImageDecodeTask",
]);

/** Exclusive (self) time per event name on the renderer main thread, nesting subtracted. */
function mainThreadSplit(events: TraceEvent[]) {
  const mains = events.filter(
    (event) =>
      event.ph === "M" && event.name === "thread_name" && event.args?.name === "CrRendererMain",
  );
  // The page's main thread is the busiest one; other renderers (about:blank, workers' hosts) are near empty.
  let best: { pid: number; tid: number; total: number } | undefined;
  for (const main of mains) {
    const total = events
      .filter((event) => event.ph === "X" && event.pid === main.pid && event.tid === main.tid)
      .reduce((sum, event) => sum + (event.dur ?? 0), 0);
    if (!best || total > best.total) best = { pid: main.pid, tid: main.tid, total };
  }
  if (!best) return undefined;
  const own = events
    .filter(
      (event) =>
        event.ph === "X" &&
        event.pid === best!.pid &&
        event.tid === best!.tid &&
        event.dur !== undefined,
    )
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const self = new Map<string, number>();
  const stack: { end: number; name: string; childTime: number; dur: number }[] = [];
  const close = () => {
    const done = stack.pop()!;
    self.set(done.name, (self.get(done.name) ?? 0) + Math.max(0, done.dur - done.childTime));
    const parent = stack[stack.length - 1];
    if (parent) parent.childTime += done.dur;
  };
  for (const event of own) {
    while (stack.length && stack[stack.length - 1]!.end <= event.ts) close();
    stack.push({ end: event.ts + event.dur!, name: event.name, childTime: 0, dur: event.dur! });
  }
  while (stack.length) close();
  const split = { script: 0, style: 0, layout: 0, paint: 0, other: 0 };
  for (const [name, micros] of self) {
    const ms = micros / 1000;
    if (SCRIPT.has(name)) split.script += ms;
    else if (STYLE.has(name)) split.style += ms;
    else if (LAYOUT.has(name)) split.layout += ms;
    else if (PAINT.has(name)) split.paint += ms;
    else split.other += ms;
  }
  const names = [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, micros]) => ({ name, selfMs: micros / 1000 }));
  return { ...split, topEvents: names };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
type SourceMap = { sources: string[]; names: string[]; mappings: string };
type Segment = { column: number; source: number; line: number; originalColumn: number };

function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let source = 0;
  let originalLine = 0;
  let originalColumn = 0;
  for (const part of mappings.split(";")) {
    const segments: Segment[] = [];
    let column = 0;
    if (part) {
      for (const text of part.split(",")) {
        const fields: number[] = [];
        let value = 0;
        let shift = 0;
        for (const char of text) {
          const digit = BASE64.indexOf(char);
          value += (digit & 31) << shift;
          if (digit & 32) shift += 5;
          else {
            fields.push(value & 1 ? -(value >> 1) : value >> 1);
            value = 0;
            shift = 0;
          }
        }
        if (fields.length < 4) continue;
        column += fields[0]!;
        source += fields[1]!;
        originalLine += fields[2]!;
        originalColumn += fields[3]!;
        segments.push({ column, source, line: originalLine, originalColumn });
      }
    }
    lines.push(segments);
  }
  return lines;
}

function lookup(lines: Segment[][], line: number, column: number): Segment | undefined {
  const segments = lines[line];
  if (!segments?.length) return undefined;
  let low = 0;
  let high = segments.length - 1;
  let found: Segment | undefined;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (segments[mid]!.column <= column) {
      found = segments[mid];
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

async function topSelf(profile: CpuProfile, origin: string) {
  const byNode = new Map<number, ProfileNode>(profile.nodes.map((node) => [node.id, node]));
  const selfMicros = new Map<number, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  for (let index = 0; index < samples.length; index++)
    selfMicros.set(
      samples[index]!,
      (selfMicros.get(samples[index]!) ?? 0) + (deltas[index + 1] ?? deltas[index] ?? 0),
    );
  const maps = new Map<string, Segment[][] | null>();
  const sourceNames = new Map<string, string[]>();
  const load = async (url: string) => {
    if (maps.has(url)) return maps.get(url)!;
    maps.set(url, null);
    // Only maps served by the harness's own loopback server are fetched.
    if (!url.startsWith(origin)) return null;
    try {
      const response = await fetch(`${url}.map`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return null;
      const map = (await response.json()) as SourceMap;
      maps.set(url, decodeMappings(map.mappings));
      sourceNames.set(url, map.sources);
    } catch {
      /* no map: the bundle position stays */
    }
    return maps.get(url)!;
  };
  const totals = new Map<string, { selfMs: number; name: string; where: string }>();
  let sampled = 0;
  for (const [id, micros] of selfMicros) {
    const frame = byNode.get(id)?.callFrame;
    if (!frame) continue;
    sampled += micros;
    let where = frame.url
      ? `${frame.url.replace(origin, "")}:${frame.lineNumber + 1}`
      : "(native/idle)";
    const lines = frame.url ? await load(frame.url) : null;
    if (lines) {
      const segment = lookup(lines, frame.lineNumber, frame.columnNumber);
      const source = segment ? sourceNames.get(frame.url)?.[segment.source] : undefined;
      if (segment && source) where = `${source.replace(/^(\.\.\/)+/, "")}:${segment.line + 1}`;
    }
    const name = frame.functionName || "(anonymous)";
    const key = `${name}@${where}`;
    const row = totals.get(key) ?? { selfMs: 0, name, where };
    row.selfMs += micros / 1000;
    totals.set(key, row);
  }
  const rows = [...totals.values()].sort((a, b) => b.selfMs - a.selfMs);
  return {
    sampledMs: sampled / 1000,
    top: rows
      .slice(0, 25)
      .map((row) => ({ ...row, percent: sampled ? (100 * row.selfMs * 1000) / sampled : null })),
  };
}

export async function summarizeTrace(
  buffer: Buffer,
  profile: unknown,
  options: { origin: string },
) {
  let events: TraceEvent[] = [];
  try {
    const parsed = JSON.parse(buffer.toString("utf8")) as
      | { traceEvents?: TraceEvent[] }
      | TraceEvent[];
    events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
  } catch (error) {
    return { traceRun: true, error: `trace not parsed: ${String(error)}` };
  }
  return {
    traceRun: true,
    note: "profiler and tracing add overhead; never compare with normal results",
    mainThreadMs: mainThreadSplit(events),
    cpuProfile: profile ? await topSelf(profile as CpuProfile, options.origin) : null,
  };
}

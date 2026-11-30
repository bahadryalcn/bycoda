import { existsSync } from "node:fs";
import { join } from "node:path";
import { summary } from "../store";
import type { Block } from "../../src/features/sessions/model/session";
import { copyDatabase, openH1Host, type H1Host } from "./h1-host";
import { createRng, tokenText, wordAt } from "./h1-util";

export type Template = {
  name: string;
  dbPath: string;
  projectDir: string;
  /** Sessions created through the engine (with transcripts). */
  sessionIds: string[];
  /** Ids of sessions with the large transcripts, largest first. */
  largeIds: string[];
  /** Sessions added by raw row insert (no transcript), as the existing list test does. */
  rawCount: number;
};

/** Deterministic transcript blocks: user and assistant turns with a tool block now and then. */
export function makeBlocks(count: number, seed: number, prefix = "seed"): Block[] {
  const rng = createRng(seed);
  const blocks: Block[] = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 4;
    if (kind === 0)
      blocks.push({
        id: `${prefix}-${i}`,
        role: "user",
        text: `${wordAt(rng)} ${tokenText(rng, 30, 120)}`,
      });
    else if (kind === 3)
      blocks.push({
        id: `${prefix}-${i}`,
        role: "tool",
        text: "",
        tool: {
          callId: `${prefix}-call-${i}`,
          title: `Run ${wordAt(rng)}`,
          kind: "execute",
          status: "completed",
          detail: tokenText(rng, 80, 240),
        },
      } as Block);
    else
      blocks.push({
        id: `${prefix}-${i}`,
        role: "assistant",
        text: `${tokenText(rng, 200, 700)} ${wordAt(rng)}`,
      });
  }
  return blocks;
}

async function createSession(host: H1Host, n: number): Promise<string> {
  const created = await host.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: `h1-create-${host.label}-${n}`,
    projectId: host.projectId,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  return created.sessionId!;
}

/** Writes a full transcript into an existing session in one save, as the existing perf test does. */
export async function setTranscript(
  host: H1Host,
  sessionId: string,
  blocks: Block[],
  title?: string,
): Promise<void> {
  const current = await host.store.session(sessionId);
  await host.store.transaction(() =>
    host.store.save(
      {
        ...current,
        revision: current.revision + 1,
        session: { ...current.session, ...(title ? { title } : {}), blocks },
      },
      { type: "fixture" },
    ),
  );
}

/**
 * Builds (once per run) a closed database with `sessions` conversations that have transcripts
 * and the named large ones. Later scenarios copy the file, so every repeat starts identical.
 */
export async function buildTemplate(
  root: string,
  name: string,
  options: {
    sessions: number;
    blocksPerSession: number;
    large?: number[];
    seed: number;
    log?: (message: string) => void;
  },
): Promise<Template> {
  const dir = join(root, `template-${name}`);
  const dbPath = join(dir, "host.db");
  const projectDir = join(dir, "project");
  const marker = join(dir, "template.json");
  const cached =
    (globalThis as { __h1Templates?: Map<string, Template> }).__h1Templates ??
    new Map<string, Template>();
  (globalThis as { __h1Templates?: Map<string, Template> }).__h1Templates = cached;
  const hit = cached.get(name);
  if (hit && existsSync(marker.replace("template.json", "host.db"))) return hit;
  const started = performance.now();
  const host = await openH1Host({ root, label: `template-${name}`, projectDir });
  const sessionIds: string[] = [];
  const largeIds: string[] = [];
  try {
    const batch = 8;
    for (let from = 0; from < options.sessions; from += batch) {
      const upto = Math.min(options.sessions, from + batch);
      const ids = await Promise.all(
        Array.from({ length: upto - from }, (_, i) => createSession(host, from + i)),
      );
      await Promise.all(
        ids.map((id, i) =>
          setTranscript(
            host,
            id,
            makeBlocks(options.blocksPerSession, options.seed + from + i, `t${from + i}`),
            `Session ${from + i} ${tokenText(createRng(from + i), 8, 20)}`,
          ),
        ),
      );
      sessionIds.push(...ids);
    }
    for (const [index, blocks] of (options.large ?? []).entries()) {
      const id = await createSession(host, options.sessions + index);
      await setTranscript(
        host,
        id,
        makeBlocks(blocks, options.seed + 9000 + index, `big${index}`),
        `Large ${blocks}`,
      );
      largeIds.push(id);
    }
  } finally {
    await host.close();
  }
  options.log?.(
    `template ${name}: ${sessionIds.length} sessions + ${largeIds.length} large in ${Math.round(performance.now() - started)} ms`,
  );
  const template: Template = { name, dbPath, projectDir, sessionIds, largeIds, rawCount: 0 };
  cached.set(name, template);
  return template;
}

/** Adds `count` session rows with no transcript by direct insert (what the 10,000-session list test does). */
export async function addRawSessions(host: H1Host, count: number, prefix = "raw"): Promise<number> {
  const baseId = (await host.store.summaries(host.projectId))[0]?.id;
  if (!baseId) throw new Error("addRawSessions needs one existing session");
  const base = await host.store.session(baseId);
  const insert = host.store.db.prepare(
    "INSERT INTO sessions (id,project_id,snapshot,summary,revision,updated_at,status) VALUES (?,?,?,?,1,1,'idle')",
  );
  await host.store.transaction(async () => {
    for (let index = 0; index < count; index++) {
      const id = `${prefix}-${index}`;
      const value = {
        ...base,
        status: "idle" as const,
        updatedAt: 1,
        session: { ...base.session, id, title: `Synthetic ${index}`, blocks: [] },
      };
      await insert.run(id, host.projectId, JSON.stringify(value), JSON.stringify(summary(value)));
    }
  });
  return count;
}

export { copyDatabase };

/** Where a merged project's id goes, and the folder spelling that moves with it. */
export type ProjectMove = { to: string; cwd?: { from: string; to: string } };
export type ProjectMoves = ReadonlyMap<string, ProjectMove>;

export type ProjectRewrite = {
  value: unknown;
  /** The merged projects the value named. */
  aliases: ReadonlySet<string>;
};

/** `projectId`, `leadProjectId`, `project_id`, `contextProjectIds`: the one naming rule for a
 * field that refers to a project, in stored JSON and in requests alike. */
const REFERENCE = /^(?:project|\w*Project)Ids?$|^(?:\w+_)?project_ids?$/;
/** Objects keyed by a project id, or by `[environmentId, projectId]` where a sprint spans Hosts. */
const KEYED = new Set([
  "workspaces",
  "targets",
  "verifyCommand",
  "grants",
  "projectCapacities",
  "projects",
]);
/** A folder that proves the project beside it; the two stay in step. */
const FOLDERS = ["cwd", "projectCwd"];
/** Objects whose values are project ids: another Host's project to the one it is here. */
const MAPPING = "mapping";
/** What a caller sends to an external tool belongs to that tool. */
const FOREIGN = "arguments";

export const isProjectField = (name: string): boolean => REFERENCE.test(name) || KEYED.has(name);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

class Rewriter {
  readonly aliases = new Set<string>();
  constructor(private readonly moves: ProjectMoves) {}

  private id(id: string): string {
    const move = this.moves.get(id);
    if (move) this.aliases.add(id);
    return move?.to ?? id;
  }

  private key(key: string): string {
    if (!key.startsWith("[")) return this.id(key);
    let pair: unknown;
    try {
      pair = JSON.parse(key);
    } catch {
      return key;
    }
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[1] !== "string") return key;
    const id = this.id(pair[1]);
    return id === pair[1] ? key : JSON.stringify([pair[0], id]);
  }

  /** One entry per project: where the survivor is listed already, a moved entry is dropped. */
  private once(before: readonly unknown[], after: unknown[], key: (entry: unknown) => unknown) {
    const keys = after.map(key);
    return after.filter(
      (entry, index) =>
        entry === before[index] ||
        keys[index] === undefined ||
        !keys.some(
          (other, at) =>
            other === keys[index] && at !== index && (after[at] === before[at] || at < index),
        ),
    );
  }

  /** `field` is the name the value is stored under; only it makes a string a reference. */
  value(value: unknown, field: string): unknown {
    if (typeof value === "string") return REFERENCE.test(field) ? this.id(value) : value;
    if (Array.isArray(value)) {
      const next = value.map((entry) => this.value(entry, field));
      if (next.every((entry, index) => entry === value[index])) return value;
      if (REFERENCE.test(field)) return this.once(value, next, (entry) => entry);
      if (field !== "projects") return next;
      return this.once(value, next, (entry) =>
        isRecord(entry) && typeof entry.projectId === "string"
          ? JSON.stringify([entry.environmentId ?? null, entry.projectId])
          : undefined,
      );
    }
    if (!isRecord(value) || field === FOREIGN) return value;
    const next: Record<string, unknown> = {};
    let changed = false;
    for (const [key, entry] of Object.entries(value)) {
      const name = KEYED.has(field) ? this.key(key) : key;
      if (name !== key) {
        changed = true;
        // The surviving project's own entry stays in force.
        if (Object.hasOwn(value, name) || Object.hasOwn(next, name)) continue;
      }
      next[name] = this.value(entry, field === MAPPING ? "projectId" : key);
      if (next[name] !== entry) changed = true;
    }
    if (!changed) return value;
    const folder =
      typeof value.projectId === "string" ? this.moves.get(value.projectId)?.cwd : undefined;
    if (folder) for (const name of FOLDERS) if (next[name] === folder.from) next[name] = folder.to;
    return next;
  }
}

/**
 * Points the project fields of a value at the surviving projects. Everything else, such as text,
 * tool arguments and other ids, is left alone, and unchanged input is returned as is.
 */
export function rewriteProjectIds(value: unknown, moves: ProjectMoves, field = ""): ProjectRewrite {
  const rewriter = new Rewriter(moves);
  return { value: moves.size ? rewriter.value(value, field) : value, aliases: rewriter.aliases };
}

/** A stored key that carries a project id: `project:<id>`, `sessionLayout:<id>` and the like. */
const SCOPE =
  /^((?:job-planning:)?project:|sessionLayout:|sessionLayoutReceipt:\[")([\w-]+)(?=$|")/;
export function rewriteProjectScope(text: string, moves: ProjectMoves): ProjectRewrite {
  const [head, prefix, id] = SCOPE.exec(text) ?? [];
  const move = id === undefined ? undefined : moves.get(id);
  return move
    ? { value: prefix! + move.to + text.slice(head!.length), aliases: new Set([id!]) }
    : { value: text, aliases: new Set() };
}

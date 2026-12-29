import { randomUUID } from "node:crypto";
import { OutputBuffer } from "../execution/output-buffer";
import type {
  HostTerminal,
  HostTerminalList,
  HostTerminalRead,
} from "../../src/shared/model/host-contracts/terminals";
import { TerminalsCreateParamsSchema } from "../../src/shared/model/host-contracts/terminals";
import { listShellProfiles, type ShellProfiles } from "../execution/shellProfiles";
import { resolveHostWorktreeAsync } from "../git/git-worktrees";
import {
  isTerminalNotSpawnedError,
  startTerminalProcess,
  terminalCommandArgs,
  type OwnedTerminalProcess,
} from "../terminal-process";
import { RetiredRequestFence } from "../storage/request-fence";
import { TerminalWorkspaceIndex } from "./workspace-index";
import { inside } from "../workspaces/workspace-cleanup-paths";
import { workspacePathKey } from "../workspaces/workspace-paths";
import { PTY_DEFAULT_SIZE, startPtyProcess } from "./terminal-pty";

export const TERMINAL_OUTPUT_LIMIT = 256 * 1024;
const MAX_TERMINALS = 32;
const MAX_CREATIONS = 256;
const SETTLED_TTL = 10 * 60 * 1000;
type TerminalEntry = {
  value: HostTerminal;
  owner: string;
  process?: OwnedTerminalProcess;
  output: OutputBuffer;
  end: number;
  releaseActivity?: () => Promise<void>;
  releasingActivity?: Promise<void>;
  exitedAt?: number;
  settle: () => void;
};
type Project = { id: string; cwd: string };
type Creation = {
  fingerprint: string;
  authorized: () => boolean | Promise<boolean>;
  result: Promise<HostTerminal>;
  settledAt?: number;
  launchAttempted: boolean;
  cleanupUncertain: boolean;
};

/** In-memory ownership only: persisted PIDs never authorize reads or process signals. */
export class HostTerminals {
  private entries = new Map<string, TerminalEntry>();
  private readonly workspaceIndex = new TerminalWorkspaceIndex();
  private readonly removingWorktrees = new Set<string>();
  private creations = new Map<string, Creation>();
  private readonly retired = new RetiredRequestFence();
  private closed = false;
  private activityGate?: (cwd: string, terminalId: string) => Promise<() => Promise<void>>;
  setActivityGate(gate: (cwd: string, terminalId: string) => Promise<() => Promise<void>>) {
    this.activityGate = gate;
  }
  constructor(
    private readonly launch = startTerminalProcess,
    private readonly profiles: () => ShellProfiles = listShellProfiles,
    private readonly locate = resolveHostWorktreeAsync,
    private readonly now: () => number = () => performance.now(),
    private readonly launchPty = startPtyProcess,
  ) {}

  private prune(): void {
    const now = this.now();
    for (const [key, creation] of this.creations) {
      if (creation.settledAt !== undefined && now - creation.settledAt >= SETTLED_TTL) {
        this.retired.add(key);
        this.creations.delete(key);
      }
    }
    const history = [...this.entries.values()]
      .filter(
        (entry) =>
          entry.exitedAt !== undefined && !entry.releaseActivity && !entry.releasingActivity,
      )
      .sort((a, b) => a.exitedAt! - b.exitedAt!);
    while (history.length) {
      const entry = history[0];
      if (history.length <= MAX_TERMINALS && now - entry.exitedAt! < SETTLED_TTL) break;
      this.entries.delete(entry.value.id);
      history.shift();
    }
  }

  list(projectId: string, owner?: string): HostTerminalList {
    this.prune();
    return {
      terminals: [...this.entries.values()]
        .filter(
          (entry) =>
            entry.value.projectId === projectId && (owner === undefined || entry.owner === owner),
        )
        .map((entry) => ({ ...entry.value })),
      writable: true,
      profiles: this.profiles().profiles.map(({ id, name }) => ({ id, name })),
    };
  }

  runningInWorkspace(root: string): HostTerminal[] {
    return this.workspaceIndex.ids(root).flatMap((id) => {
      const entry = this.entries.get(id);
      return entry && entry.value.state !== "exited" ? [{ ...entry.value }] : [];
    });
  }

  async withWorktreeRemoval<T>(root: string, remove: () => Promise<T>): Promise<T> {
    const path = workspacePathKey(root);
    if (this.removingWorktrees.has(path)) throw new Error("Worktree removal is already running.");
    this.removingWorktrees.add(path);
    try {
      return await remove();
    } finally {
      this.removingWorktrees.delete(path);
    }
  }

  create(
    project: Project,
    params: Record<string, unknown>,
    owner: string,
    authorized: () => boolean | Promise<boolean>,
  ): Promise<HostTerminal> {
    const { requestId, name, profileId } = params;
    if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId))
      throw new Error("A unique terminal requestId is required");
    if (
      name !== undefined &&
      (typeof name !== "string" ||
        !name.trim() ||
        name.length > 80 ||
        /[\u0000-\u001f\u007f]/.test(name))
    )
      throw new Error("Invalid terminal name");
    if (profileId !== undefined && typeof profileId !== "string")
      throw new Error("Invalid shell profile");
    const { command, shellKind } = params;
    if (
      command !== undefined &&
      (typeof command !== "string" ||
        !command.trim() ||
        command.length > 10000 ||
        Buffer.byteLength(command, "utf8") > 40000 ||
        // eslint-disable-next-line no-control-regex -- Shell source admits tabs/newlines but rejects terminal control bytes.
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(command))
    )
      throw new Error("Invalid terminal command");
    if (
      shellKind !== undefined &&
      (command === undefined || !["powershell", "posix"].includes(String(shellKind)))
    )
      throw new Error("Invalid terminal command shell kind");
    // Legacy HTTP and direct owners must enforce the same fresh creation shape as RPC.
    params = TerminalsCreateParamsSchema.parse({ ...params, projectId: project.id });
    const key = JSON.stringify([owner, project.id, requestId]);
    const fingerprint = JSON.stringify([
      params.cwd ?? null,
      name ?? null,
      profileId ?? null,
      command ?? null,
      shellKind ?? null,
    ]);
    this.prune();
    const existing = this.creations.get(key);
    if (existing) {
      return (async () => {
        const check = async () => {
          if (!(await authorized()) || !(await existing.authorized()))
            throw new Error("Device credential is invalid or revoked");
        };
        await check();
        if (existing.fingerprint !== fingerprint)
          throw new Error("Terminal requestId was already used for different options");
        try {
          const value = await existing.result;
          await check();
          return { ...value };
        } catch (error) {
          await check();
          throw error;
        }
      })();
    }
    if (this.closed) throw new Error("Host terminals are stopping");
    if (this.retired.has(key))
      throw new Error("Terminal creation receipt expired; use a new requestId");
    if (this.retired.saturated)
      throw new Error("Terminal creation history is full for this host runtime");
    if (this.creations.size >= MAX_CREATIONS)
      throw new Error("Terminal creation limit reached for this host runtime");
    const creation: Creation = {
      fingerprint,
      authorized,
      result: undefined!,
      launchAttempted: false,
      cleanupUncertain: false,
    };
    creation.result = this.open(project, params, authorized, creation, owner).catch((error) => {
      if (!creation.launchAttempted && !creation.cleanupUncertain) creation.settledAt = this.now();
      throw error;
    });
    this.creations.set(key, creation);
    return creation.result.then(async (value) => {
      if (!(await authorized())) throw new Error("Device credential is invalid or revoked");
      return { ...value };
    });
  }

  private async open(
    project: Project,
    params: Record<string, unknown>,
    authorized: () => boolean | Promise<boolean>,
    creation: Creation,
    owner: string,
  ): Promise<HostTerminal> {
    const cwd = await this.locate(project.cwd, params.cwd);
    if (!(await authorized())) throw new Error("Device credential is invalid or revoked");
    if (this.closed) throw new Error("Host terminals are stopping");
    this.prune();
    if (
      [...this.entries.values()].filter(
        (entry) => entry.exitedAt === undefined || entry.releaseActivity || entry.releasingActivity,
      ).length >= MAX_TERMINALS
    )
      throw new Error("Close a terminal before creating another");
    const profiles = this.profiles();
    const supportsKind = (kind: string) =>
      params.shellKind === undefined ||
      (params.shellKind === "powershell" && ["pwsh", "powershell"].includes(kind)) ||
      (params.shellKind === "posix" && ["sh", "bash", "zsh", "git-bash"].includes(kind));
    const matching = profiles.profiles.filter((item) => supportsKind(item.kind));
    const profile =
      params.profileId !== undefined
        ? matching.find((item) => item.id === params.profileId)
        : (matching.find((item) => item.id === profiles.chosenId) ??
          matching.find((item) => item.id === profiles.defaultId) ??
          matching[0]);
    if (!profile) throw new Error("That shell is not installed on this machine");
    const command = typeof params.command === "string" ? params.command : undefined;
    // Validate before retaining activity; unsupported shells never start an uncertain launch.
    if (command !== undefined) terminalCommandArgs(profile.kind, command);
    const path = workspacePathKey(cwd);
    for (const root of this.removingWorktrees) {
      if (path === root || inside(root, path)) throw new Error("Worktree removal is running.");
    }
    const entry: TerminalEntry = {
      owner,
      value: {
        id: randomUUID(),
        projectId: project.id,
        name: typeof params.name === "string" ? params.name.trim() : profile.name,
        cwd,
        shell: profile.name,
        transport: command === undefined ? "pty" : "pipe",
        state: "running",
        createdAt: Date.now(),
        exitCode: null,
      },
      output: new OutputBuffer(TERMINAL_OUTPUT_LIMIT),
      end: 0,
      settle: () => {
        creation.settledAt = this.now();
      },
    };
    this.entries.set(entry.value.id, entry);
    this.workspaceIndex.add(entry.value.id, cwd);
    try {
      entry.releaseActivity = await this.activityGate?.(cwd, entry.value.id);
    } catch (error) {
      this.entries.delete(entry.value.id);
      this.workspaceIndex.delete(entry.value.id, cwd);
      throw error;
    }
    try {
      if (!(await authorized())) throw new Error("Device credential is invalid or revoked");
      if (this.closed) throw new Error("Host terminals are stopping");
    } catch (error) {
      entry.value.state = "exited";
      this.workspaceIndex.delete(entry.value.id, cwd);
      // No launch was attempted, so cleanup can be retried without stop proof.
      entry.exitedAt = this.now();
      try {
        await this.releaseActivity(entry);
      } catch (releaseError) {
        creation.cleanupUncertain = true;
        throw releaseError;
      }
      this.entries.delete(entry.value.id);
      throw error;
    }
    try {
      creation.launchAttempted = true;
      const output = (data: string) => {
        entry.end += data.length;
        entry.output.append(data);
      };
      const exit = (code: number | null) => {
        if (entry.exitedAt !== undefined) return;
        entry.value.state = "exited";
        this.workspaceIndex.delete(entry.value.id, cwd);
        entry.value.exitCode = code;
        entry.exitedAt = this.now();
        void this.releaseActivity(entry)
          .then(() => {
            entry.settle();
            this.prune();
          })
          .catch(() => {});
      };
      // Interactive shells get a real PTY; a one-shot command keeps its exact pipe exit status.
      entry.process =
        command === undefined
          ? this.launchPty(
              profile,
              cwd,
              {
                cols: typeof params.cols === "number" ? params.cols : PTY_DEFAULT_SIZE.cols,
                rows: typeof params.rows === "number" ? params.rows : PTY_DEFAULT_SIZE.rows,
              },
              output,
              exit,
            )
          : this.launch(profile, cwd, output, exit, command);
    } catch (error) {
      if (!isTerminalNotSpawnedError(error)) {
        // Ambiguous launch failure: keep admission and workspace fencing until original exit proof.
        if (entry.exitedAt === undefined) entry.value.state = "unknown";
        throw new Error("Could not start terminal shell; its state is unknown");
      }
      // Proven pre-spawn rejection: nothing was started, so release the row and its admission.
      entry.value.state = "exited";
      this.workspaceIndex.delete(entry.value.id, cwd);
      entry.exitedAt = this.now();
      try {
        await this.releaseActivity(entry);
      } catch (releaseError) {
        creation.cleanupUncertain = true;
        throw releaseError;
      }
      this.entries.delete(entry.value.id);
      creation.launchAttempted = false;
      throw error;
    }
    return entry.value;
  }

  read(projectId: string, params: Record<string, unknown>, owner?: string): HostTerminalRead {
    const entry = this.owned(projectId, params.id, owner);
    const after = params.after ?? 0;
    const limit = params.limit ?? 32768;
    if (
      typeof after !== "number" ||
      !Number.isSafeInteger(after) ||
      after < 0 ||
      after > entry.end ||
      typeof limit !== "number" ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 65536
    )
      throw new Error("Invalid terminal output range");
    const start = entry.end - entry.output.length;
    const offset = Math.max(start, after);
    const output = entry.output.slice(offset - start, offset - start + limit);
    const cursor = offset + output.length;
    return {
      terminal: { ...entry.value },
      output,
      cursor,
      truncated: after < start,
      hasMore: cursor < entry.end,
    };
  }

  async write(projectId: string, params: Record<string, unknown>, owner?: string) {
    const entry = this.owned(projectId, params.id, owner);
    if (
      typeof params.data !== "string" ||
      !params.data.length ||
      Buffer.byteLength(params.data, "utf8") > 16384
    )
      throw new Error("Terminal input must contain 1 to 16384 UTF-8 bytes");
    if (entry.value.state === "unknown" || (entry.value.state === "running" && !entry.process))
      throw new Error("Terminal state is unknown");
    if (entry.value.state !== "running" || !entry.process) throw new Error("Terminal has exited");
    await entry.process.write(params.data);
    return { accepted: true as const };
  }

  async resize(projectId: string, params: Record<string, unknown>, owner?: string) {
    const entry = this.owned(projectId, params.id, owner);
    const { cols, rows } = params;
    if (
      typeof cols !== "number" ||
      !Number.isInteger(cols) ||
      cols < 2 ||
      cols > 400 ||
      typeof rows !== "number" ||
      !Number.isInteger(rows) ||
      rows < 2 ||
      rows > 200
    )
      throw new Error("Invalid terminal size");
    if (entry.value.state === "unknown" || (entry.value.state === "running" && !entry.process))
      throw new Error("Terminal state is unknown");
    if (entry.value.state !== "running" || !entry.process) throw new Error("Terminal has exited");
    if (!entry.process.resize) throw new Error("Only interactive terminals can be resized");
    await entry.process.resize(cols, rows);
    return { accepted: true as const };
  }

  async interrupt(projectId: string, id: unknown, owner?: string) {
    const entry = this.owned(projectId, id, owner);
    if (entry.value.state === "unknown")
      throw new Error("Terminal state is unknown; stop was not confirmed");
    if (entry.process?.interrupt) {
      if (entry.value.state !== "running") throw new Error("Terminal has exited");
      // A PTY delivers Ctrl-C to the foreground program; the shell keeps running.
      await entry.process.interrupt();
      return { accepted: true as const };
    }
    // Anonymous pipes cannot deliver console Ctrl+C reliably on Windows. Stop the owned tree.
    await entry.process?.stop();
    if (entry.exitedAt === undefined) throw new Error("Terminal stop was not confirmed");
    await this.releaseActivity(entry);
    return { accepted: true as const };
  }

  async remove(projectId: string, id: unknown, owner?: string) {
    const entry = this.owned(projectId, id, owner);
    if (entry.value.state === "unknown")
      throw new Error("Terminal state is unknown; stop was not confirmed");
    await entry.process?.stop();
    if (entry.exitedAt === undefined) throw new Error("Terminal stop was not confirmed");
    await this.releaseActivity(entry);
    this.entries.delete(entry.value.id);
    return { closed: true as const };
  }

  private owned(projectId: string, id: unknown, owner?: string): TerminalEntry {
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (
      !entry ||
      entry.value.projectId !== projectId ||
      (owner !== undefined && entry.owner !== owner)
    )
      throw new Error("Terminal is unavailable in this project");
    return entry;
  }

  private async releaseActivity(entry: TerminalEntry) {
    if (entry.releasingActivity) return entry.releasingActivity;
    const release = entry.releaseActivity;
    if (!release) return;
    const pending = release().then(() => {
      if (entry.releaseActivity === release) entry.releaseActivity = undefined;
    });
    entry.releasingActivity = pending;
    try {
      await pending;
      if (entry.exitedAt !== undefined) entry.settle();
    } finally {
      if (entry.releasingActivity === pending) entry.releasingActivity = undefined;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const results = await Promise.allSettled(
      [...this.entries.values()].map(async (entry) => {
        if (entry.value.state === "unknown")
          throw new Error("Terminal state is unknown; stop was not confirmed");
        await entry.process?.stop();
        if (entry.exitedAt === undefined) throw new Error("Terminal stop was not confirmed");
        await this.releaseActivity(entry);
        this.entries.delete(entry.value.id);
      }),
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, "Terminal shutdown was not confirmed");
  }
}

import { featureHost } from "../../connections/public/hostFeatureClient";
import { classifyCommandFailure, remoteRequest } from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { describeRemoteError } from "../../connections/public/remoteFailure";
import {
  classifyFailureLifetime,
  describeActionFailure,
} from "../../connections/public/transientFailure";
import type {
  HostTerminal,
  HostTerminalList,
  HostTerminalRead,
} from "../../../shared/model/host-contracts/terminals";
import { stopPtyCommand } from "../../../platform/tauri/pty";
import { listTerminalProfiles, loadTerminalProfile } from "../model/terminalProfiles";
import { queueTerminalRun, discardTerminalRun } from "../model/terminalLaunchCommand";
import {
  CODE_OUTPUT_LIMIT,
  matchingCodeProfile,
  type CodeRunResult,
  type CodeShellKind,
} from "../model/codeTerminal";
import { graphemes } from "../../../shared/lib/text/truncate";
import { errorText } from "../../../shared/lib/errors";
import { t } from "../../../shared/i18n";

/** How long a confirmed local Stop waits for the last output and the exit event. */
const STOP_SETTLE_MS = 1_000;

export type CodeTerminalState = {
  id: string;
  phase: "starting" | "running" | "exited" | "not-started" | "unknown";
  shell: string;
  profile?: string;
  output: string;
  truncated: boolean;
  exitCode: number | null;
  error?: string;
  readError?: unknown;
  actionError?: unknown;
};
export type CodeTerminalOptions = {
  cwd: string;
  projectCwd: string;
  native: boolean;
  command: string;
  shellKind: CodeShellKind;
  isCurrent(): boolean;
};

export type RemoteCodeRun = {
  controller: CodeTerminalController;
  options: CodeTerminalOptions;
  onReport?: (result: CodeRunResult) => boolean | void;
};

/** `progress` made visible progress (or more is pending), `idle` read nothing new, `failed` could not read. */
export type CodeTerminalReadOutcome = "progress" | "idle" | "failed";

function actionFailurePatch(reason: unknown, dispatched: boolean): Partial<CodeTerminalState> {
  const failure = describeActionFailure(reason);
  const defer = dispatched ? failure.transient : classifyFailureLifetime(reason) === "transient";
  return defer ? { actionError: reason } : { error: failure.message, actionError: undefined };
}

/** Keeps the latest CODE_OUTPUT_LIMIT code units without splitting a grapheme. */
function boundOutput(output: string): string {
  if (output.length <= CODE_OUTPUT_LIMIT) return output;
  const cut = output.length - CODE_OUTPUT_LIMIT;
  // Segment only a window around the cut; a cluster reaching the window end falls back to the full tail.
  const windowStart = Math.max(0, cut - 64);
  const firstBoundary = (end: number) => {
    let start = windowStart;
    for (const part of graphemes(output.slice(windowStart, end))) {
      if (start >= cut) break;
      start += part.length;
    }
    return start;
  };
  const windowEnd = cut + 64;
  let start = firstBoundary(windowEnd);
  if (start >= windowEnd && windowEnd < output.length) start = firstBoundary(output.length);
  return output.slice(start);
}

/** One explicit click owns one process; reads and failures never replay its launch. */
export function createCodeTerminal(options: CodeTerminalOptions) {
  let state: CodeTerminalState = {
    id: crypto.randomUUID(),
    phase: "starting",
    shell: options.shellKind,
    output: "",
    truncated: false,
    exitCode: null,
  };
  const listeners = new Set<() => void>();
  let readHost: (() => Promise<CodeTerminalReadOutcome>) | undefined;
  let stopHost: (() => Promise<void>) | undefined;
  let started = false;
  let dispatched = false;
  let reading: Promise<CodeTerminalReadOutcome> | undefined;
  // Set before any Stop request and never cleared: even a refused or uncertain Stop may have
  // reached the process, so its exit code may not be the command's own.
  let stopRequested = false;
  const update = (patch: Partial<CodeTerminalState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const hasExited = () => state.phase === "exited";
  const finishNative = (exitCode: number | null) => {
    if (hasExited()) return;
    update({
      phase: "exited",
      exitCode: stopRequested ? null : exitCode,
      error: undefined,
      actionError: undefined,
    });
  };
  /** Resolves once the process exited, or after `STOP_SETTLE_MS`. */
  const exitedSoon = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        listeners.delete(check);
        resolve();
      };
      const check = () => {
        if (hasExited()) done();
      };
      const timer = setTimeout(done, STOP_SETTLE_MS);
      listeners.add(check);
      check();
    });
  /** Appends in order; undefined when the read carries nothing new for the visible state. */
  const outputPatch = (
    data: string,
    truncated: boolean,
  ): Partial<CodeTerminalState> | undefined => {
    if (!data && (!truncated || state.truncated)) return undefined;
    const output = state.output + data;
    return {
      output: boundOutput(output),
      truncated: state.truncated || truncated || output.length > CODE_OUTPUT_LIMIT,
    };
  };
  const append = (data: string, truncated = false) => {
    const patch = outputPatch(data, truncated);
    if (!patch) return;
    // xterm already draws native chunks. Only notify its React owner at process settlement.
    if (options.native) state = { ...state, ...patch };
    else update(patch);
  };
  const assertCurrent = () => {
    if (!options.isCurrent())
      throw new Error(t("Conversation or working directory changed before execution."));
  };
  const refresh = async (): Promise<CodeTerminalReadOutcome> => {
    // Before the Host process exists there is nothing to read yet; keep the base cadence.
    if (!readHost) return state.phase === "starting" ? "progress" : "idle";
    if (state.phase === "exited") return "idle";
    if (reading) return reading;
    reading = readHost()
      .catch((reason): CodeTerminalReadOutcome => {
        if (classifyFailureLifetime(reason) === "transient") {
          if (!state.readError) update({ readError: reason });
          return "failed";
        }
        const error = describeRemoteError(reason).message;
        // A repeated identical failure must not re-render the dialog.
        if (state.phase !== "unknown" || state.error !== error || state.readError)
          update({ phase: "unknown", error, readError: undefined });
        return "failed";
      })
      .finally(() => {
        reading = undefined;
      });
    return reading;
  };
  return {
    snapshot: () => state,
    canDismiss: () => state.phase === "exited" || (state.phase !== "starting" && !dispatched),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async start() {
      if (started) return;
      started = true;
      try {
        if (
          !options.command.trim() ||
          options.command.length > 10_000 ||
          options.command.includes("\0")
        )
          throw new Error(t("Command must contain 1 to 10000 characters and no NUL bytes."));
        assertCurrent();
        if (options.native) {
          if (parseRemotePath(options.cwd))
            throw new Error(t("Remote commands cannot run on this computer."));
          const catalog = await listTerminalProfiles();
          const profile = matchingCodeProfile(
            catalog.profiles,
            options.shellKind,
            loadTerminalProfile(),
          );
          assertCurrent();
          queueTerminalRun(state.id, {
            command: options.command,
            shellKind: options.shellKind,
            canStart: options.isCurrent,
            onOutput: append,
            onExit: finishNative,
            onError: (error) => {
              if (state.phase !== "exited") update({ phase: "unknown", error });
            },
          });
          update({ phase: "running", shell: profile.name, profile: profile.id });
          return;
        }
        // A folder without its computer's address would resolve to this computer's Host.
        if (!parseRemotePath(options.projectCwd))
          throw new Error(t("Commands cannot run on this conversation's computer."));
        // Capture the exact machine/project once. Poll/stop never rediscover a replacement Host.
        const { machine, projectId } = await featureHost(
          options.projectCwd,
          "transport.ws.terminals.command.v1",
        );
        const request = <T>(method: string, params: Record<string, unknown>) =>
          remoteRequest<T>(
            machine.id,
            method,
            { ...params, projectId },
            false,
            true,
            machine.environmentId,
          );
        const catalog = await request<HostTerminalList>("terminals.list", {});
        if (!catalog.writable) throw new Error(t("This terminal is read-only."));
        assertCurrent();
        dispatched = true;
        const terminal = await request<HostTerminal>("terminals.create", {
          requestId: state.id,
          cwd: parseRemotePath(options.cwd)?.hostPath ?? options.cwd,
          name: "Code block",
          command: options.command,
          shellKind: options.shellKind,
        });
        let cursor = 0;
        readHost = async () => {
          const result = await request<HostTerminalRead>("terminals.read", {
            id: terminal.id,
            after: cursor,
            limit: 65536,
          });
          cursor = result.cursor;
          const output = outputPatch(result.output, result.truncated);
          // The exit record can arrive before the final output page is drained.
          const next: Partial<CodeTerminalState> =
            result.terminal.state === "exited" && !result.hasMore
              ? {
                  phase: "exited",
                  exitCode: stopRequested ? null : result.terminal.exitCode,
                  error: undefined,
                  actionError: undefined,
                }
              : result.terminal.state === "unknown"
                ? {
                    phase: "unknown",
                    error: t("Terminal state is unknown"),
                  }
                : { phase: "running", error: undefined };
          const patch = { ...output, ...next, readError: undefined };
          // One notification per read, and none when nothing visible changed.
          if (
            (Object.keys(patch) as (keyof CodeTerminalState)[]).some(
              (key) => state[key] !== patch[key],
            )
          )
            update(patch);
          return output || result.hasMore || patch.phase === "exited" ? "progress" : "idle";
        };
        stopHost = async () => {
          // Interrupt retains the terminal record and the unread tail for settlement.
          await request("terminals.interrupt", { id: terminal.id });
        };
        update({ id: terminal.id, phase: "running", shell: terminal.shell });
        await refresh();
      } catch (reason) {
        discardTerminalRun(state.id);
        const failure = actionFailurePatch(reason, dispatched);
        if (dispatched && classifyCommandFailure(reason) !== "uncertain") dispatched = false;
        update({
          phase: failure.actionError ? "not-started" : "unknown",
          ...failure,
        });
      }
    },
    refresh,
    async stop() {
      if (hasExited()) return;
      try {
        if (stopHost) {
          stopRequested = true;
          await stopHost();
          if (state.actionError) update({ actionError: undefined });
          // A poll started before the stop acknowledgement may still report "running".
          await reading;
          do {
            if ((await refresh()) !== "progress") break;
          } while (state.phase !== "exited");
        } else if (options.native && state.profile) {
          stopRequested = true;
          try {
            await stopPtyCommand(state.id);
          } catch (reason) {
            // The command may have ended while Stop was on its way.
            await exitedSoon();
            if (!hasExited()) update({ phase: "unknown", error: errorText(reason) });
            return;
          }
          await exitedSoon();
          finishNative(null);
        } else
          throw new Error(
            t(
              "Terminal identity is unknown. Inspect the original machine before stopping or starting another command.",
            ),
          );
      } catch (reason) {
        update(actionFailurePatch(reason, true));
      }
    },
  };
}
export type CodeTerminalController = ReturnType<typeof createCodeTerminal>;

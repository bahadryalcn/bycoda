import type { DesktopControlResponse } from "../../../shared/model/host-contracts/desktop-control";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { instantApp, type VoiceInstantCommand } from "./voiceInstantCommands";
import { matchesForeground, readVoiceForeground } from "./voiceWindowFocus";

// Matches the Host conversation gate. This prefix can only restrict an operation.
const VOICE_EARLY_REQUEST_PREFIX = "voice-early-";
type Response = DesktopControlResponse & {
  allowEarlyStart?: boolean;
  allowedApps?: string[];
  error?: string;
};
export type InstantCall = {
  family: "conversation";
  action: string;
  requestId: string;
  input: Record<string, unknown>;
};
export type InstantRun = (call: InstantCall) => Promise<unknown>;
export type InstantReceipt = { delivered: boolean; reason: string };

export function instantFailure(error: unknown): InstantReceipt {
  const message = error instanceof Error ? error.message : "Desktop operation was not confirmed.";
  return { delivered: false, reason: truncateGraphemes(message, 240) };
}

/** One mutating call at most. A missing/uncertain receipt must never cause a second input. */
export async function runInstantDesktop(
  command: VoiceInstantCommand,
  run: InstantRun,
  current: () => boolean,
  early: boolean,
  dispatched: (id: string) => void,
): Promise<InstantReceipt | undefined> {
  let sent = false;
  const call = async (action: string, input: Record<string, unknown> = {}, effect = false) => {
    if (!current()) throw new Error("The spoken request is no longer active.");
    const requestId = (early && effect ? VOICE_EARLY_REQUEST_PREFIX : "") + newRequestId();
    if (effect) {
      sent = true;
      dispatched(requestId);
    }
    const result = (await run({
      family: "conversation",
      action,
      requestId,
      input: effect ? { ...input, requestId } : input,
    })) as Response;
    if (effect && result?.operation?.requestId && result.operation.requestId !== requestId)
      throw new Error("Desktop receipt identity did not match. Outcome unknown.");
    if (result?.error) throw new Error(result.error);
    return result;
  };
  const perform = async (tool: string, input: Record<string, unknown>) => {
    const { operation } = await call(tool, input, true);
    if (
      operation?.ok &&
      operation.state !== "unknown" &&
      (operation.delivery === "delivered_verified" || operation.delivery === "delivered_unverified")
    )
      return { delivered: true, reason: operation.delivery };
    return {
      delivered: false,
      reason:
        operation?.errorCode ?? operation?.outcome ?? operation?.delivery ?? "No desktop receipt",
    };
  };
  try {
    if (early && command.kind !== "open" && command.kind !== "focus") return;
    switch (command.kind) {
      case "open":
      case "focus": {
        const { status, allowedApps = [], allowEarlyStart } = await call("desktop.status");
        // The Host also checks this restriction immediately before any approval.
        // Older Hosts cannot promise a silent operation and are final-only.
        if (early && allowEarlyStart !== true) return;
        if (!status?.enabled || status.stopped || !status.capabilities?.ready)
          throw new Error(
            status?.stopped ? "Computer use was stopped." : "Computer use is unavailable.",
          );
        const { windows } = await call("desktop.windows.list");
        if (!windows) throw new Error("Window inventory is unavailable.");
        const matches = windows.filter((window) => instantApp(window.app) === command.app);
        if (matches.length) {
          const front = matches.filter((window) => window.foreground);
          const window =
            matches.length === 1 ? matches[0] : front.length === 1 ? front[0] : undefined;
          if (!window) return;
          if (window.foreground && !window.minimized)
            return { delivered: true, reason: "already in front" };
          return await perform("desktop.window", {
            app: window.app,
            windowId: window.id,
            action: "focus",
          });
        }
        if (command.kind === "focus") return;
        const approved = allowedApps.filter((name) => instantApp(name) === command.app);
        if (approved.length > 1) return;
        let app = approved[0];
        if (!app) {
          const { apps = [] } = await call("desktop.apps.list", { query: command.app, limit: 50 });
          const installed = apps.filter(
            (entry) => instantApp(entry.executable || entry.name) === command.app,
          );
          if (installed.length !== 1) return;
          app = installed[0].executable || installed[0].name;
        }
        return await perform("desktop.launch", { app });
      }
      case "window":
      case "scroll": {
        const front = await readVoiceForeground(call);
        const { windows } = await call("desktop.windows.list", { app: front.app });
        const window = windows?.find((candidate) => matchesForeground(candidate, front));
        if (!window || !matchesForeground(window, await readVoiceForeground(call)))
          throw new Error("The foreground window changed.");
        const target = { app: window.app, windowId: window.id };
        return command.kind === "window"
          ? await perform("desktop.window", { ...target, action: command.action })
          : await perform("desktop.pointer", {
              ...target,
              target: "window",
              action: "scroll",
              direction: command.direction,
            });
      }
      case "key":
        return await perform("desktop.pointer", {
          target: "screen",
          action: "press",
          keys: command.keys,
        });
      case "volume":
        return await perform("desktop.system", { action: "set-volume", level: command.level });
      case "mute":
        return await perform("desktop.system", { action: "set-mute", muted: true });
    }
  } catch (error) {
    if (early && error && typeof error === "object" && "effect" in error && error.effect === "none")
      return;
    // A failed speculative read leaves the final transcript entirely in charge.
    if (sent || !early) return instantFailure(error);
  }
}

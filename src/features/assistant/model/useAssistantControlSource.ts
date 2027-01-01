import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { withTimeout } from "../../../shared/lib/withTimeout";

/** Per-(Room, Host) chains: a slow or unreachable Host never delays another Room's registration. */
const registrationWork = new Map<string, Promise<void>>();
let registrationSequence = 0;
type Registration = {
  threadId: string;
  environmentId: string;
  users: number;
  interactive: number;
  activeVoice: number;
  background: number;
  legacyActive: boolean;
  timer?: ReturnType<typeof setInterval>;
  /** A heartbeat for this source is queued or in flight; further ticks add nothing. */
  heartbeatQueued: boolean;
  onVisible?: () => void;
  status: "pending" | "registered" | "unavailable";
  listeners: Set<(status: "pending" | "registered" | "unavailable") => void>;
};
const registrations = new Map<string, Registration>();
const sourceWaiters = new Map<string, Set<() => void>>();
function notifySource(key: string) {
  sourceWaiters.get(key)?.forEach((notify) => notify());
}

/** Wait for the actual native registration ACK for this exact Room and Host. */
export function waitForAssistantControlSource(
  threadId: string,
  environmentId: string,
  current: () => boolean,
  timeoutMs = 12_000,
): Promise<void> {
  const key = JSON.stringify([threadId, environmentId]);
  return new Promise((resolve, reject) => {
    const listeners = sourceWaiters.get(key) ?? new Set<() => void>();
    sourceWaiters.set(key, listeners);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      listeners.delete(check);
      if (!listeners.size) sourceWaiters.delete(key);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (!current()) return finish(new Error("Assistant Room source changed."));
      const source = registrations.get(key);
      if (source?.users && source.status === "registered") finish();
      else if (source?.status === "unavailable")
        finish(new Error("Assistant Room registration unavailable."));
    };
    const timer = setTimeout(
      () => finish(new Error("Assistant Room registration timed out.")),
      timeoutMs,
    );
    listeners.add(check);
    check();
  });
}

function registrationRole(source: Registration) {
  if (source.activeVoice || (source.interactive && document.visibilityState !== "hidden"))
    return "interactive";
  return source.background ? "background" : undefined;
}

/** Active voice keeps its exact source while a hidden text-only Room yields to background. */
function heartbeat(source: Registration) {
  if (source.heartbeatQueued || source.users === 0) return;
  const role = registrationRole(source);
  if (!role) return;
  source.heartbeatQueued = true;
  void register(source, true, role).finally(() => {
    source.heartbeatQueued = false;
  });
}

function register(
  source: Registration,
  active: boolean,
  role: "interactive" | "background" = "interactive",
): Promise<void> {
  const key = JSON.stringify([source.threadId, source.environmentId]);
  const work = (registrationWork.get(key) ?? Promise.resolve())
    .then(async () => {
      if (active && source.users === 0) return;
      const send = async (command: string, desiredActive: boolean, withRole: boolean) =>
        withTimeout(
          invoke(command, {
            threadId: source.threadId,
            environmentId: source.environmentId,
            active: desiredActive,
            sequence: ++registrationSequence,
            ...(withRole ? { role } : {}),
          }),
          10_000,
          "Assistant Room registration",
        );
      if (source.legacyActive && (!active || role === "background")) {
        await send("control_assistant_source", false, false);
        source.legacyActive = false;
        if (!active) return;
      }
      try {
        await send("control_assistant_source_v2", active, true);
      } catch (error) {
        if (
          !active ||
          role !== "interactive" ||
          !/command.*control_assistant_source_v2.*not found/i.test(String(error))
        )
          throw error;
        await send("control_assistant_source", true, false);
        source.legacyActive = true;
      }
      if (active && source.users > 0) {
        source.status = "registered";
        source.listeners.forEach((listener) => listener(source.status));
        notifySource(key);
      }
    })
    .catch(() => {
      // Failed registration grants no authority; the validated operation relay reports it.
      if (active && source.users > 0) {
        source.status = "unavailable";
        source.listeners.forEach((listener) => listener(source.status));
        notifySource(key);
      }
    });
  registrationWork.set(key, work);
  void work.then(() => {
    // The chain ends here once nothing newer queued behind it.
    if (registrationWork.get(key) === work) registrationWork.delete(key);
  });
  return work;
}

/** Adds one user of a Room source. The returned function takes that user away again. */
function acquire(
  threadId: string,
  environmentId: string,
  role: "interactive" | "background",
  activeVoice: boolean,
  listener?: (status: Registration["status"]) => void,
) {
  const key = JSON.stringify([threadId, environmentId]);
  let source = registrations.get(key);
  if (!source) {
    source = {
      threadId,
      environmentId,
      users: 0,
      interactive: 0,
      activeVoice: 0,
      background: 0,
      legacyActive: false,
      heartbeatQueued: false,
      status: "pending",
      listeners: new Set(),
    };
    const captured = source;
    source.timer = setInterval(() => heartbeat(captured), 15_000);
    // Heartbeats paused while hidden; renew the lease as soon as the window is shown again.
    source.onVisible = () => {
      if (document.visibilityState === "visible" || captured.activeVoice) heartbeat(captured);
    };
    document.addEventListener("visibilitychange", source.onVisible);
    registrations.set(key, source);
  }
  const previousRole = registrationRole(source);
  source.users++;
  source[role]++;
  if (activeVoice) source.activeVoice++;
  if (listener) {
    source.listeners.add(listener);
    listener(source.status);
  }
  const currentRole = registrationRole(source);
  if (currentRole && previousRole !== currentRole) register(source, true, currentRole);
  const captured = source;
  return () => {
    if (listener) captured.listeners.delete(listener);
    const previousRole = registrationRole(captured);
    captured.users--;
    captured[role]--;
    if (activeVoice) captured.activeVoice--;
    if (captured.users > 0) {
      const nextRole = registrationRole(captured);
      if (nextRole !== previousRole) register(captured, !!nextRole, nextRole);
      return;
    }
    clearInterval(captured.timer);
    if (captured.onVisible) document.removeEventListener("visibilitychange", captured.onVisible);
    registrations.delete(key);
    notifySource(key);
    register(captured, false);
  };
}

/**
 * Keeps the Room of a request registered until the request ends. The owner may leave the
 * conversation meanwhile, and the Host still asks this app about it. Only the main window may own a
 * Room in the background.
 */
export function withAssistantControlSource<T>(
  request: { op: string; threadId?: string },
  environmentId: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  let primary = false;
  try {
    primary = getCurrentWindow().label === "main";
  } catch {
    /* Native owner window unavailable. */
  }
  if (!primary || request.op !== "threads.send" || !request.threadId || !environmentId)
    return run();
  const release = acquire(request.threadId, environmentId, "background", false);
  return run().finally(release);
}

/** Registers a real Room source; background ownership yields to interactive windows. */
export function useAssistantControlSource(
  threadId: string | undefined,
  environmentId: string | undefined,
  role: "interactive" | "background" = "interactive",
  activeVoice = false,
) {
  const [state, setState] = useState<{ key: string; status: Registration["status"] }>({
    key: "",
    status: "pending",
  });
  const selectedKey = threadId && environmentId ? JSON.stringify([threadId, environmentId]) : "";
  useEffect(() => {
    if (!threadId || !environmentId) return;
    const key = JSON.stringify([threadId, environmentId]);
    return acquire(threadId, environmentId, role, activeVoice, (status) =>
      setState({ key, status }),
    );
  }, [threadId, environmentId, role, activeVoice]);
  return selectedKey && state.key === selectedKey ? state.status : "pending";
}

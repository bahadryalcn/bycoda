import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { z } from "zod";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { beforeDispatch } from "./desktop-not-delivered";

// This channel belongs to the native voice transport. No action, text, or
// model-supplied principal can be dispatched through a cancellation request.
const id = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value === value.trim());
const identity = z
  .strictObject({
    action: z.string().startsWith("desktop.").max(200),
    projectId: id.optional(),
    sessionId: id.optional(),
    threadId: id.optional(),
    requestId: id,
  })
  .refine((source) =>
    source.projectId
      ? !!(source.sessionId || source.threadId)
      : !!source.threadId && !source.sessionId,
  );
type Identity = z.infer<typeof identity>;
const pending = new Map<string, Set<AbortController>>();
// A fast Stop can reach the Host before the original RPC. Keep a bounded fence
// for that race, not a durable list of the owner's requests.
const interrupted = new Map<string, number>();
const captures = new WeakMap<object, AbortSignal>();
const current = new AsyncLocalStorage<AbortSignal>();

function key(environmentId: string, device: string, source: Identity) {
  return JSON.stringify([
    environmentId,
    device,
    source.projectId,
    source.sessionId,
    source.threadId,
    source.action,
    source.requestId,
  ]);
}

export function interruptVoiceDesktop(environmentId: string, device: string, raw: unknown) {
  const source = identity.parse(raw);
  const target = key(environmentId, device, source);
  interrupted.set(target, monotonicNow());
  if (interrupted.size > 512) interrupted.delete(interrupted.keys().next().value!);
  const commands = pending.get(target);
  for (const command of commands ?? []) command.abort();
  return { matched: !!commands?.size };
}

export function registerVoiceDesktop(
  environmentId: string,
  device: string,
  source: Identity,
  response: Pick<ServerResponse, "once">,
  signal?: AbortSignal,
) {
  // The native connection may have closed while awaiting owner authentication.
  signal?.throwIfAborted();
  const target = key(environmentId, device, source);
  const previous = interrupted.get(target);
  if (previous !== undefined && elapsedSince(previous) < 250_000) {
    throw new Error("This desktop request was interrupted before dispatch.");
  }
  const controller = new AbortController();
  const commands = pending.get(target) ?? new Set<AbortController>();
  commands.add(controller);
  pending.set(target, commands);
  const linked = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  captures.set(response, linked);
  response.once("close", () => {
    commands.delete(controller);
    if (!commands.size) pending.delete(target);
  });
  return linked;
}

// Voice calls may pass through global, project Room, or delegated session
// dispatch. Their concrete HTTP response stays the same across those stages.
export function withVoiceDesktop<T>(response: object, run: () => Promise<T>): Promise<T> {
  const signal = captures.get(response);
  if (!signal) return run();
  signal.throwIfAborted();
  return current.run(signal, run);
}

export function voiceDesktopSignal() {
  return current.getStore();
}

/** A batch deadline or physical takeover must also retire native input permits. */
export function withDesktopSignal<T>(signal: AbortSignal, run: () => Promise<T>) {
  const outer = current.getStore();
  return current.run(outer ? AbortSignal.any([outer, signal]) : signal, run);
}

/** Manual Stop cancels the active helper. A spoken correction only cancels its own call. */
export function desktopCommandController(): AbortController {
  const manual = new AbortController();
  const voice = voiceDesktopSignal();
  return voice
    ? { signal: AbortSignal.any([manual.signal, voice]), abort: () => manual.abort() }
    : manual;
}

// The C# and JXA helpers must release mouse buttons and restore clipboard state
// even when interrupted. Let them observe a per-command, content-free directory
// disappearing at their normal Escape checkpoints, instead of killing the worker.
// The owner's Stop arrives on the command signal, a spoken correction on the voice one.
export async function withInputPermit<T>(
  run: (directory?: string) => Promise<T>,
  command?: AbortSignal,
) {
  const voice = voiceDesktopSignal();
  const signals = [voice, command].filter((signal) => signal !== undefined);
  if (!signals.length) return run();
  const lifetime = AbortSignal.any(signals);
  await beforeDispatch(() => lifetime.throwIfAborted());
  const directory = await mkdtemp(join(tmpdir(), "bycoda-input-"));
  let cleanup: Promise<void> | undefined;
  const retire = () => {
    cleanup ??= rmdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT")
        console.warn("Could not retire the ByPilot input permit.", error.code);
    });
  };
  lifetime.addEventListener("abort", retire, { once: true });
  try {
    await beforeDispatch(() => lifetime.throwIfAborted());
    return await run(directory);
  } finally {
    lifetime.removeEventListener("abort", retire);
    retire();
    await cleanup;
  }
}

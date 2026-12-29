import { redactDiagnosticText } from "@bycoda/account-contracts";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  describeRemoteError,
  sanitizeConnectionError,
} from "../../connections/public/remoteFailure";
import type { Block } from "../model/session";
import {
  TranscriptVirtualizationContext,
  type RemoteBlockLoadEntry,
  type TranscriptVirtualization,
} from "./transcriptVirtualization";

export type RemoteBlockLoader = (blockId: string, revision: number) => Promise<void> | void;

/** Transcript-level full-block loader shared with expanded tool inspectors and subagent rows. */
export const RemoteBlockLoaderContext = createContext<RemoteBlockLoader | undefined>(undefined);

export type RemoteBlockLoadStatus = "idle" | "pending" | "failed";

type LocalLoadState = {
  key: string;
  entry: RemoteBlockLoadEntry;
};

const IDLE_ENTRY: RemoteBlockLoadEntry = { status: "idle" };

/** Formats a rejected block read into safe Details text before caching. */
export function formatRemoteBlockFailure(caught: unknown): string | undefined {
  const { message, details } = describeRemoteError(caught);
  const text = sanitizeConnectionError(redactDiagnosticText(details.trim() || message.trim()));
  return text || undefined;
}

/** Runs the Host read outside React components/hooks so the React Compiler compiles every caller. */
async function runRemoteBlockLoad({
  owner,
  key,
  blockId,
  revision,
  onLoad,
  isCurrent,
  onSettled,
}: {
  owner: TranscriptVirtualization | null | undefined;
  key: string;
  blockId: string;
  revision: number;
  onLoad: RemoteBlockLoader;
  isCurrent: () => boolean;
  onSettled: (entry: RemoteBlockLoadEntry) => void;
}) {
  owner?.remoteLoads.set(key, { status: "pending" });
  const release = owner?.holdBlock(blockId);
  try {
    await onLoad(blockId, revision);
    owner?.remoteLoads.set(key, IDLE_ENTRY);
    if (isCurrent()) onSettled(IDLE_ENTRY);
  } catch (caught: unknown) {
    const failed: RemoteBlockLoadEntry = {
      status: "failed",
      reason: formatRemoteBlockFailure(caught),
    };
    owner?.remoteLoads.set(key, failed);
    if (isCurrent()) onSettled(failed);
  } finally {
    release?.();
  }
}

/**
 * Loads a marked remote block (`block.remoteContent`) once its disclosure or inspector
 * expands (`active`), exposing pending, failure (with safe reason details), and Retry states.
 * Ignores late completions after the block or revision changes, and remembers failures across
 * virtualized culling so a failed load waits for Retry instead of looping.
 */
export function useRemoteBlockLoad(
  block: Block,
  options: {
    active?: boolean;
    onLoadRemoteBlock?: RemoteBlockLoader;
  } = {},
) {
  const active = options.active ?? true;
  const contextLoader = useContext(RemoteBlockLoaderContext);
  const onLoad = options.onLoadRemoteBlock ?? contextLoader;
  const owner = useContext(TranscriptVirtualizationContext);
  const remote = block.remoteContent;
  const revision = remote?.revision;
  const key = revision !== undefined ? JSON.stringify([block.id, revision]) : "";

  const [local, setLocal] = useState<LocalLoadState>({ key: "", entry: IDLE_ENTRY });
  const [retryState, setRetryState] = useState({ key: "", count: 0 });
  const generation = useRef(0);
  const attemptedKey = useRef<string | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- invalidates in-flight remote loads on unmount
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const stored = key && owner ? owner.remoteLoads.get(key) : undefined;
  const entry: RemoteBlockLoadEntry = !key
    ? IDLE_ENTRY
    : local.key === key
      ? local.entry
      : (stored ?? IDLE_ENTRY);
  const requested = active || (Boolean(key) && retryState.key === key);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- fetches the full block from the Host when this disclosure or inspector opens or retries
  useEffect(() => {
    if (!requested || !onLoad || revision === undefined || !key) return;
    if (attemptedKey.current === key) return;
    const current = owner?.remoteLoads.get(key) ?? IDLE_ENTRY;
    if (current.status !== "idle") {
      attemptedKey.current = key;
      setLocal({ key, entry: current });
      return;
    }
    attemptedKey.current = key;
    const token = ++generation.current;
    setLocal({ key, entry: { status: "pending" } });
    void runRemoteBlockLoad({
      owner,
      key,
      blockId: block.id,
      revision,
      onLoad,
      isCurrent: () => generation.current === token,
      onSettled: (nextEntry) => setLocal({ key, entry: nextEntry }),
    });
  }, [requested, retryState.count, onLoad, owner, block.id, revision, key]);

  const retry = () => {
    if (!onLoad || revision === undefined || !key || entry.status === "pending") return;
    owner?.remoteLoads.set(key, IDLE_ENTRY);
    attemptedKey.current = null;
    setLocal({ key, entry: { status: "pending" } });
    setRetryState((current) => ({ key, count: current.count + 1 }));
  };

  return {
    remote,
    status: entry.status,
    error: entry.status === "failed" ? entry.reason : undefined,
    canLoad: !!onLoad && revision !== undefined,
    retry,
  };
}

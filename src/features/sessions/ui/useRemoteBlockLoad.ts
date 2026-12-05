import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { Block } from "../model/session";
import {
  TranscriptVirtualizationContext,
  type TranscriptVirtualization,
} from "./transcriptVirtualization";

export type RemoteBlockLoader = (blockId: string, revision: number) => Promise<void> | void;

/** Transcript-level full-block loader shared with expanded tool inspectors and subagent rows. */
export const RemoteBlockLoaderContext = createContext<RemoteBlockLoader | undefined>(undefined);

export type RemoteBlockLoadStatus = "idle" | "pending" | "failed";

type LocalLoadState = {
  key: string;
  status: RemoteBlockLoadStatus;
};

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
  onSettled: (status: RemoteBlockLoadStatus) => void;
}) {
  owner?.remoteLoads.set(key, "pending");
  const release = owner?.holdBlock(blockId);
  try {
    await onLoad(blockId, revision);
    owner?.remoteLoads.set(key, "idle");
    if (isCurrent()) onSettled("idle");
  } catch {
    owner?.remoteLoads.set(key, "failed");
    if (isCurrent()) onSettled("failed");
  } finally {
    release?.();
  }
}

/**
 * Loads a marked remote block (`block.remoteContent`) once its disclosure or inspector
 * expands (`active`), exposing pending, failure, and Retry states. Ignores late completions
 * after the block or revision changes, and remembers failures across virtualized culling so
 * a failed load waits for Retry instead of looping.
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

  const [local, setLocal] = useState<LocalLoadState>({ key: "", status: "idle" });
  const generation = useRef(0);
  const attemptedKey = useRef<string | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- invalidates in-flight remote loads on unmount
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const storedStatus = key && owner ? owner.remoteLoads.get(key) : undefined;
  const status: RemoteBlockLoadStatus = !key
    ? "idle"
    : local.key === key
      ? local.status
      : (storedStatus ?? "idle");

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- fetches the full block from the Host when this disclosure or inspector opens
  useEffect(() => {
    if (!active || !onLoad || revision === undefined || !key) return;
    if (attemptedKey.current === key) return;
    const current = owner?.remoteLoads.get(key) ?? "idle";
    if (current !== "idle") {
      attemptedKey.current = key;
      setLocal({ key, status: current });
      return;
    }
    attemptedKey.current = key;
    const token = ++generation.current;
    setLocal({ key, status: "pending" });
    void runRemoteBlockLoad({
      owner,
      key,
      blockId: block.id,
      revision,
      onLoad,
      isCurrent: () => generation.current === token,
      onSettled: (nextStatus) => setLocal({ key, status: nextStatus }),
    });
  }, [active, onLoad, owner, block.id, revision, key]);

  const retry = () => {
    if (!onLoad || revision === undefined || !key || status === "pending") return;
    attemptedKey.current = key;
    const token = ++generation.current;
    setLocal({ key, status: "pending" });
    void runRemoteBlockLoad({
      owner,
      key,
      blockId: block.id,
      revision,
      onLoad,
      isCurrent: () => generation.current === token,
      onSettled: (nextStatus) => setLocal({ key, status: nextStatus }),
    });
  };

  return {
    remote,
    status,
    canLoad: !!onLoad && revision !== undefined,
    retry,
  };
}

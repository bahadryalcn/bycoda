import { useInsertionEffect, useMemo } from "react";
import { useStableValue } from "../../../shared/hooks/useStableValue";
import type { Session } from "../../sessions";
import type { RemoteSessionOverrides } from "./RemoteSession";

function shallowEqual<T extends object>(a: T | undefined, b: T | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

function samePaneSession(a: Session | undefined, b: Session | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  const { blocks: aBlocks, queuedMessages: aQueue, queuedSteerIds: aSteers, ...aFields } = a;
  const { blocks: bBlocks, queuedMessages: bQueue, queuedSteerIds: bSteers, ...bFields } = b;
  return (
    aBlocks.length === bBlocks.length &&
    aBlocks.every((block, index) => block === bBlocks[index]) &&
    shallowEqual(aQueue, bQueue) &&
    shallowEqual(aSteers, bSteers) &&
    shallowEqual(aFields, bFields)
  );
}

export function useRemotePaneOverrides(next: RemoteSessionOverrides, ownerKey: string) {
  const handlers = useMemo(
    () => ({
      ownerKey,
      committed: undefined as RemoteSessionOverrides | undefined,
      byName: new Map<string, (...args: unknown[]) => unknown>(),
    }),
    [ownerKey],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the callbacks held by the pane's event handlers in step with the committed owner before child layout effects run.
  useInsertionEffect(() => {
    // oxlint-disable-next-line react-hooks-js/immutability -- This owner-local slot is written after commit and read only by event handlers.
    handlers.committed = next;
  }, [handlers, next]);

  const stable: RemoteSessionOverrides = {
    ...next,
    session: useStableValue(next.session, samePaneSession),
    remoteFeatures: useStableValue(next.remoteFeatures, shallowEqual),
    inlineVisualHost: useStableValue(next.inlineVisualHost, shallowEqual),
    allowedModelHarnesses: useStableValue(next.allowedModelHarnesses, shallowEqual),
    remoteLifecycleTarget: useStableValue(next.remoteLifecycleTarget, shallowEqual),
  };
  for (const name of Object.keys(next) as (keyof RemoteSessionOverrides)[]) {
    if (typeof next[name] !== "function") continue;
    let handler = handlers.byName.get(name);
    if (!handler) {
      handler = (...args) => {
        const callback = handlers.committed?.[name];
        return typeof callback === "function"
          ? Reflect.apply(callback, undefined, args)
          : undefined;
      };
      handlers.byName.set(name, handler);
    }
    // Each wrapper forwards to the same named property with its original arguments.
    Object.assign(stable, { [name]: handler });
  }
  return stable;
}

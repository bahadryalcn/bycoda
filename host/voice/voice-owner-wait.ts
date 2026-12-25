import { AsyncLocalStorage } from "node:async_hooks";

/** Lets a voice call hear that a tool deep inside it now waits for the owner at the computer. */
const listener = new AsyncLocalStorage<() => void>();

export const withOwnerWait = <T>(onWait: () => void, run: () => Promise<T>): Promise<T> =>
  listener.run(onWait, run);

export const announceOwnerWait = () => listener.getStore()?.();

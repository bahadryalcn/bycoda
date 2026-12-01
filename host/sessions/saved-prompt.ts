import { AsyncLocalStorage } from "node:async_hooks";

const sends = new AsyncLocalStorage<string>();

/**
 * Sends the saved prompt of a task, an epic or an automation, which may start skills. A run and
 * its later sends inherit this context, so it counts only for the command with this id. It is
 * never read from a command, an author or a queued row.
 */
export function sendSavedPrompt<T>(commandId: string, send: () => Promise<T>): Promise<T> {
  return sends.run(commandId, send);
}

export const isSavedPrompt = (commandId: string): boolean => sends.getStore() === commandId;

import { AsyncLocalStorage } from "node:async_hooks";

const sends = new AsyncLocalStorage<{ commandId: string; words: string }>();

/**
 * Sends a prompt of a task, an epic or an automation with the `words` in it that the owner saved.
 * Only those may start skills, commands and files. A run and its later sends inherit this context,
 * so it counts only for the command with this id. It is never read from a command, an author or a
 * queued row.
 */
export function sendSavedPrompt<T>(
  commandId: string,
  words: string,
  send: () => Promise<T>,
): Promise<T> {
  return sends.run({ commandId, words }, send);
}

export function savedPromptWords(commandId: string): string | undefined {
  const sent = sends.getStore();
  return sent?.commandId === commandId ? sent.words : undefined;
}

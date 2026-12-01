/**
 * Messages that panes are working on, from the moment a pane takes one until that attempt ends.
 * This covers the waits for an account, a budget or a connection, when no Host has the message
 * yet. A conversation with one must not move.
 */
const attempts = new Map<string, Set<symbol>>();
const listeners = new Set<() => void>();

export function sendInProgress(chatId: string): boolean {
  return attempts.has(chatId);
}

export function subscribeSendInProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Starts one attempt. The returned function ends only that attempt. */
export function beginSend(chatId: string): () => void {
  const attempt = Symbol(chatId);
  const current = attempts.get(chatId) ?? new Set<symbol>();
  attempts.set(chatId, current.add(attempt));
  for (const listener of listeners) listener();
  return () => {
    if (!current.delete(attempt)) return;
    if (!current.size && attempts.get(chatId) === current) attempts.delete(chatId);
    for (const listener of listeners) listener();
  };
}

/** A pane's "preparing" flag, shaped like a ref. Setting it shares the state before any render. */
export function preparingSend(chatId: string): { current: boolean } {
  let end: (() => void) | undefined;
  return {
    get current() {
      return !!end;
    },
    set current(preparing: boolean) {
      if (preparing) end ??= beginSend(chatId);
      else {
        const finish = end;
        end = undefined;
        finish?.();
      }
    },
  };
}

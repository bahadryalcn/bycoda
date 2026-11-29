type HostCommand = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

let forwarder: HostCommand | undefined;

/** The renderer runs no provider: the app shell points this at this computer's Host once. */
export function configureHostCommand(next: HostCommand): void {
  forwarder = next;
}

export function hasHostCommand(): boolean {
  return forwarder !== undefined;
}

/** Runs one provider-side command (history import, turn probes, CLI probes) on the Host. */
export function hostCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!forwarder) return Promise.reject(new Error("The Host is not connected."));
  return forwarder<T>(command, args);
}

type HostCommand = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

let forwarder: HostCommand | undefined;

/** The renderer runs no provider: the app shell points this at this computer's Host once. */
export function configureHostCommand(next: HostCommand): void {
  forwarder = next;
}

export function hasHostCommand(): boolean {
  return forwarder !== undefined;
}

type HostRequest = <T>(method: string, params?: Record<string, unknown>) => Promise<T>;

let requester: HostRequest | undefined;

/** Points `hostRequest` at this computer's Host once, next to `configureHostCommand`. */
export function configureHostRequest(next: HostRequest): void {
  requester = next;
}

/** One owner RPC the Host already serves (for example `generic_acp_list`), outside `harness.command`. */
export function hostRequest<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  if (!requester) return Promise.reject(new Error("The Host is not connected."));
  return requester<T>(method, params);
}

/** Runs one provider-side command (history import, turn probes, CLI probes) on the Host. */
export function hostCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!forwarder) return Promise.reject(new Error("The Host is not connected."));
  return forwarder<T>(command, args);
}

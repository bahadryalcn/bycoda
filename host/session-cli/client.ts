import { join } from "node:path";
import { HOST_PROTOCOL_VERSION } from "../../src/features/connections/model/protocol";
import { readRunningHost } from "../lifecycle-state";

const REQUEST_TIMEOUT_MS = 30_000;
const NOT_RUNNING = 'The bycoda Host is not running. Start it with "start" and try again.';
const NAME_PREFIX = "bycoda terminal session command";
const NAME_PID = /^bycoda terminal session command \(pid (\d+)\)$/;

export class SessionRpcError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export type SessionClient = {
  call<T>(method: string, params?: object, timeoutMs?: number): Promise<T>;
};

function processExited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Runs `work` with a credential that lives only for this command. It is revoked on every exit
 * that runs JavaScript. A killed process leaves its row behind; the row names the process, so
 * the next command revokes it once that process is gone.
 */
export async function withSessionClient<T>(
  directory: string,
  signal: AbortSignal,
  warn: (line: string) => void,
  work: (client: SessionClient) => Promise<T>,
): Promise<T> {
  const running = readRunningHost(directory);
  if (!running) throw new Error(NOT_RUNNING);
  const { HostStore } = await import("../store");
  const withStore = async <R>(run: (store: InstanceType<typeof HostStore>) => Promise<R>) => {
    const store = new HostStore(join(directory, "host.db"));
    try {
      await store.ready;
      return await run(store);
    } finally {
      await store.close();
    }
  };
  const credential = await withStore(async (store) => {
    const rows = await store.db
      .prepare("SELECT id, name FROM devices WHERE name LIKE ?")
      .all(`${NAME_PREFIX} (pid %`);
    for (const row of rows) {
      const pid = Number(NAME_PID.exec(String(row.name))?.[1]);
      if (pid && processExited(pid)) await store.revokeDevice(String(row.id));
    }
    const device = await store.issueDevice(`${NAME_PREFIX} (pid ${process.pid})`);
    return { ...device, environmentId: store.environmentId };
  });

  const client: SessionClient = {
    async call<R>(method: string, params: object = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
      const deadline = AbortSignal.timeout(timeoutMs);
      let response: Response;
      let body: { result?: unknown; error?: string; code?: string };
      try {
        response = await fetch(`http://127.0.0.1:${running.port}/rpc`, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: `Bearer ${credential.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            version: HOST_PROTOCOL_VERSION,
            environmentId: credential.environmentId,
            method,
            params,
          }),
          signal: AbortSignal.any([signal, deadline]),
        });
        body = (await response.json()) as typeof body;
      } catch {
        if (signal.aborted) throw new Error("Interrupted.");
        if (deadline.aborted) throw new Error("The Host did not answer in time.");
        throw new Error(NOT_RUNNING);
      }
      if (!response.ok)
        throw new SessionRpcError(body.error ?? "The Host refused the request.", body.code);
      return body.result as R;
    },
  };

  try {
    signal.throwIfAborted();
    return await work(client);
  } finally {
    try {
      await withStore((store) => store.revokeDevice(credential.id));
    } catch {
      warn(`Could not revoke the temporary credential. Run "revoke ${credential.id}".`);
    }
  }
}

const MAX_SSE_FRAME_BYTES = 4 * 1024 * 1024;

type JsonRecord = Record<string, any>;

const isRecord = (value: unknown): value is JsonRecord =>
  !!value && typeof value === "object" && !Array.isArray(value);

export type LegacySseTransportHooks = {
  sseUrl: string;
  openStream: (signal: AbortSignal) => Promise<Response>;
  postMessage: (
    endpointUrl: string,
    body: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<Response>;
  onEndpointParams?: (values: string[]) => void;
  onNotification?: (message: Record<string, unknown>) => void;
};

export type LegacySseSession = {
  send: (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    onSend?: () => void,
  ) => Promise<JsonRecord>;
  notify: (method: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<void>;
  close: () => Promise<void>;
};

function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("MCP request aborted."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function parseSseEvent(frame: string): { event: string; data: string } | undefined {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of frame.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("event:")) {
      event = rawLine.slice(6).trim() || "message";
    } else if (rawLine.startsWith("data:")) {
      const slice = rawLine.slice(5);
      dataLines.push(slice.startsWith(" ") ? slice.slice(1) : slice);
    }
  }
  if (dataLines.length === 0 && event === "message") return undefined;
  return { event, data: dataLines.join("\n") };
}

/**
 * Legacy MCP 2024-11-05 HTTP+SSE client transport (`GET` SSE stream -> `event: endpoint` -> `POST`
 * JSON-RPC messages). Enforces strict same-origin and credential-free endpoint resolution so an
 * untrusted SSE server cannot redirect bearer headers to another origin.
 */
export async function openLegacySseSession(
  hooks: LegacySseTransportHooks,
  connectSignal: AbortSignal,
  nextId: () => number,
): Promise<LegacySseSession> {
  connectSignal.throwIfAborted();
  const baseUrl = URL.parse(hooks.sseUrl);
  if (!baseUrl) throw new Error("Invalid MCP SSE URL.");

  const streamAbort = new AbortController();
  const onConnectAbort = () => streamAbort.abort(connectSignal.reason);
  connectSignal.addEventListener("abort", onConnectAbort, { once: true });

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let closed = false;
  let streamError: Error | undefined;
  const waiters = new Map<
    number,
    { resolve: (msg: JsonRecord) => void; reject: (err: Error) => void }
  >();

  let resolveEndpoint!: (url: string) => void;
  let rejectEndpoint!: (err: Error) => void;
  let endpointSettled = false;
  const endpointReady = new Promise<string>((resolve, reject) => {
    resolveEndpoint = (url) => {
      if (endpointSettled) return;
      endpointSettled = true;
      resolve(url);
    };
    rejectEndpoint = (err) => {
      if (endpointSettled) return;
      endpointSettled = true;
      reject(err);
    };
  });

  const failAll = (err: Error) => {
    streamError ??= err;
    rejectEndpoint(err);
    for (const waiter of waiters.values()) waiter.reject(err);
    waiters.clear();
  };

  let response: Response;
  try {
    response = await hooks.openStream(streamAbort.signal);
  } catch (error) {
    connectSignal.removeEventListener("abort", onConnectAbort);
    throw error;
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("text/event-stream")) {
    connectSignal.removeEventListener("abort", onConnectAbort);
    await response.body?.cancel().catch(() => undefined);
    throw new Error("MCP endpoint did not open an SSE stream.");
  }

  reader = response.body?.getReader();
  if (!reader) {
    connectSignal.removeEventListener("abort", onConnectAbort);
    throw new Error("MCP SSE stream had no body.");
  }

  const activeReader = reader;
  const pump = (async () => {
    const decoder = new TextDecoder();
    let pending = "";
    try {
      for (;;) {
        const { done, value } = await activeReader.read();
        if (value && pending.length + value.byteLength > MAX_SSE_FRAME_BYTES) {
          throw new Error("MCP SSE frame exceeds size limit.");
        }
        pending += decoder.decode(value, { stream: !done });
        let separator = /\r?\n\r?\n/.exec(pending);
        while (separator) {
          const rawFrame = pending.slice(0, separator.index);
          pending = pending.slice(separator.index + separator[0].length);
          const parsed = parseSseEvent(rawFrame);
          if (parsed) {
            if (parsed.event === "endpoint") {
              const target = URL.parse(parsed.data.trim(), hooks.sseUrl);
              if (
                !target ||
                target.origin !== baseUrl.origin ||
                target.username ||
                target.password
              ) {
                throw new Error("MCP SSE endpoint must remain on the same origin.");
              }
              const querySecrets = [...target.searchParams.values()].filter(Boolean);
              if (querySecrets.length) hooks.onEndpointParams?.(querySecrets);
              resolveEndpoint(target.href);
            } else if (parsed.event === "message" && parsed.data) {
              let msg: unknown;
              try {
                msg = JSON.parse(parsed.data);
              } catch {
                msg = undefined;
              }
              if (isRecord(msg) && typeof msg.id === "number") {
                const waiter = waiters.get(msg.id);
                if (waiter) {
                  waiters.delete(msg.id);
                  waiter.resolve(msg);
                }
              } else if (isRecord(msg)) hooks.onNotification?.(msg);
            }
          }
          separator = /\r?\n\r?\n/.exec(pending);
        }
        if (done) break;
      }
      if (!closed) failAll(new Error("MCP SSE stream closed."));
    } catch (error) {
      if (!closed) {
        failAll(error instanceof Error ? error : new Error("MCP SSE stream failed."));
      }
    } finally {
      await activeReader.cancel().catch(() => undefined);
      activeReader.releaseLock();
    }
  })();

  let postEndpoint: string;
  try {
    postEndpoint = await raceSignal(endpointReady, connectSignal);
  } catch (error) {
    closed = true;
    streamAbort.abort();
    await pump.catch(() => undefined);
    throw error;
  } finally {
    connectSignal.removeEventListener("abort", onConnectAbort);
  }

  const send = async (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    onSend?: () => void,
  ): Promise<JsonRecord> => {
    signal.throwIfAborted();
    if (streamError) throw streamError;
    const requestId = nextId();
    let resolveReply!: (msg: JsonRecord) => void;
    let rejectReply!: (err: Error) => void;
    const replyPromise = new Promise<JsonRecord>((resolve, reject) => {
      resolveReply = resolve;
      rejectReply = reject;
    });
    waiters.set(requestId, { resolve: resolveReply, reject: rejectReply });

    try {
      onSend?.();
      const postRes = await hooks.postMessage(
        postEndpoint,
        { jsonrpc: "2.0", id: requestId, method, params },
        signal,
      );
      const postType = (postRes.headers.get("content-type") ?? "").toLowerCase();
      if (postType.includes("application/json")) {
        const text = await postRes.text();
        if (text.trim()) {
          let inline: unknown;
          try {
            inline = JSON.parse(text);
          } catch {
            inline = undefined;
          }
          if (isRecord(inline) && inline.id === requestId) {
            waiters.delete(requestId);
            return inline;
          }
        }
      } else {
        await postRes.body?.cancel().catch(() => undefined);
      }
      return await raceSignal(replyPromise, signal);
    } catch (error) {
      waiters.delete(requestId);
      throw error;
    }
  };

  const notify = async (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<void> => {
    signal.throwIfAborted();
    if (streamError) throw streamError;
    const res = await hooks.postMessage(postEndpoint, { jsonrpc: "2.0", method, params }, signal);
    await res.body?.cancel().catch(() => undefined);
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    failAll(new Error("MCP SSE connection closed."));
    streamAbort.abort();
    await pump.catch(() => undefined);
  };

  return { send, notify, close };
}

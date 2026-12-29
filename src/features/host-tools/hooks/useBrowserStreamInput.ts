import { useRef } from "react";

type Stream = {
  close(): Promise<void>;
  /** Present when the Host takes input on the frames socket. */
  send?: (message: string) => Promise<void>;
};

/**
 * Sends page input over the open frames socket: no reply to wait for and no React update per
 * input. `send` answers false while no such socket is open, and the caller then uses
 * `browser.input`. Nothing is sent twice.
 */
export function useBrowserStreamInput(handlers: {
  cursor: (cursor: string) => void;
  /** The Host refused an input; the text is the one `browser.input` would have thrown. */
  failed: (message: string) => void;
  /** The socket ended before an input reached it. */
  lost: () => void;
}) {
  const latest = useRef(handlers);
  latest.current = handlers;
  const channel = useRef<(message: string) => Promise<void>>(undefined);
  const sequence = useRef(0);
  const receive = (text: string) => {
    let message: { type?: string; cursor?: unknown; message?: unknown };
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.type === "cursor" && typeof message.cursor === "string") {
      if (/^[a-z-]+$/.test(message.cursor)) latest.current.cursor(message.cursor);
    } else if (message.type === "inputFailed" && typeof message.message === "string") {
      latest.current.failed(message.message);
    }
  };
  return {
    /** Opens a frames socket and keeps its input side until that socket closes. */
    async connect<T extends Stream>(
      open: (onEvent: (text: string) => void) => Promise<T>,
    ): Promise<T> {
      const stream = await open(receive);
      const { send } = stream;
      if (!send) return stream;
      channel.current = send;
      return {
        ...stream,
        close: () => {
          if (channel.current === send) channel.current = undefined;
          return stream.close();
        },
      };
    },
    send(leaseId: string, documentId: string | undefined, input: Record<string, unknown>) {
      const send = channel.current;
      if (!send) return false;
      const message = { type: "input", seq: ++sequence.current, leaseId, documentId, input };
      void send(JSON.stringify(message)).catch(() => {
        if (channel.current === send) channel.current = undefined;
        latest.current.lost();
      });
      return true;
    },
  };
}

import * as nodemailer from "nodemailer";
import { connect } from "node:net";
import { once } from "node:events";
import { publicAddress } from "../../security/public-https";
import type { Account } from "../accounts";
import { Refused } from "../errors";

export type Letter = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: { filename: string; content: Buffer }[];
};
export type Network = {
  resolve?: typeof publicAddress;
  ca?: string;
  calendarPort?: number;
  srv?: typeof import("node:dns/promises").resolveSrv;
  txt?: typeof import("node:dns/promises").resolveTxt;
};

export async function smtp(
  a: Account,
  signal: AbortSignal,
  letter?: Letter,
  network: Network = {},
  guard?: () => Promise<void>,
  /** Runs when the message itself starts to go out. Before that, nothing can be delivered. */
  dispatched?: () => void,
) {
  const m = a.mail!;
  const ip = await (network.resolve ?? publicAddress)(
    m.smtpHost,
    signal,
    "SMTP address unavailable.",
  );
  signal.throwIfAborted();
  let sending = false;
  const quiet = () => undefined;
  // Only the DATA command is observed. Nothing of the conversation is kept or written.
  const debug = (_entry: unknown, line?: unknown) => {
    if (line !== "DATA") return;
    sending = true;
    dispatched?.();
  };
  const socket = connect({ host: ip.address, port: m.smtpPort, signal });
  const transport = nodemailer.createTransport({
    host: m.smtpHost,
    port: m.smtpPort,
    secure: m.smtpSecurity === "tls",
    requireTLS: true,
    tls: { servername: m.smtpHost, rejectUnauthorized: true, ca: network.ca },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    transactionLog: true,
    logger: {
      level: quiet,
      trace: quiet,
      debug,
      info: quiet,
      warn: quiet,
      error: quiet,
      fatal: quiet,
    },
    disableFileAccess: true,
    disableUrlAccess: true,
    auth: a.accessToken
      ? { type: "OAuth2", user: a.address, accessToken: a.accessToken }
      : { user: a.address, pass: a.appPassword },
    getSocket: (_options, callback) => callback(null, { connection: socket }),
  });
  const close = () => {
    transport.close();
    socket.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await once(socket, "connect", { signal });
    await guard?.();
    signal.throwIfAborted();
    if (!letter) await transport.verify();
    else {
      const result = await transport.sendMail({
        ...letter,
        text: { content: Buffer.from(letter.text), contentTransferEncoding: "base64" },
      });
      if (result.rejected?.length) throw new Error("Partial delivery.");
    }
  } catch (error) {
    const code = (error as { responseCode?: number } | null)?.responseCode ?? 0;
    // A 4xx or 5xx answer to the message means the server did not take it.
    if (sending && code >= 400) throw new Refused("Message refused.");
    throw error;
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

import { beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createServer, type TLSSocket } from "node:tls";
import type { Server, AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MobileTlsAuthority } from "../security/mobile-tls";
import type { PersonalAccountInput } from "../../src/shared/model/host-contracts/personal-accounts";
import type { Network } from "./mail/smtp";
import type { OAuthPorts } from "./oauth/provider";
import { PersonalTools, type PersonalContext } from "./tools";
import { untrusted } from "./untrusted/run";

export let directory: string;
export const day = { start: "2027-01-01T00:00:00Z", end: "2027-01-02T00:00:00Z" };
export const body = (source: Buffer, partial = false) =>
  untrusted("body", { source: new Uint8Array(source), partial }, context().signal);
export let tls: { cert: string; key: string };
export const network = { ca: "", resolve: async () => ({ address: "127.0.0.1", family: 4 }) };
const servers: Server[] = [];
const databases: DatabaseSync[] = [];
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "personal-"));
  const material = await new MobileTlsAuthority(join(directory, "test-ca"), "test").issue([
    "mail.test",
    "www.googleapis.com",
    "apidata.googleusercontent.com",
    "graph.microsoft.com",
  ]);
  tls = { cert: material.certificatePem, key: material.privateKeyPem };
  network.ca = material.caCertificatePem;
});
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
export async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}
export function context(): PersonalContext {
  return {
    signal: AbortSignal.timeout(8000),
    authorized: () => true,
    approve: vi.fn(async () => true),
  };
}
export function account(port: number): PersonalAccountInput {
  return {
    address: "owner@example.com",
    provider: "custom",
    appPassword: "vault-only",
    timeZone: "America/New_York",
    mail: {
      imapHost: "mail.test",
      imapPort: port,
      smtpHost: "mail.test",
      smtpPort: port,
      smtpSecurity: "tls",
    },
  };
}
export async function fixture(
  input: PersonalAccountInput,
  file = ":memory:",
  extra: { saved?: unknown; network?: Network; oauth?: OAuthPorts } = {},
) {
  const secrets = new Map<string, string>();
  const open = () => {
    const db = new DatabaseSync(file);
    databases.push(db);
    return new PersonalTools(
      db,
      {
        get: async (id) => secrets.get(id),
        set: async (id, value) => {
          secrets.set(id, value);
        },
        delete: async (id) => {
          secrets.delete(id);
        },
      },
      {
        ...network,
        srv: async () => [
          { name: "mail.test", port: input.mail!.imapPort, priority: 0, weight: 1 },
        ],
        txt: async () => [],
        ...extra.network,
      },
      extra.oauth,
    );
  };
  const tools = open();
  const ctx = context();
  const id = randomUUID();
  secrets.set("personal." + id, JSON.stringify(extra.saved ?? input));
  tools.accounts.db.prepare("INSERT INTO personal_accounts VALUES (?)").run(id);
  const saved = await tools.accounts.request({ op: "list" }, ctx);
  return { tools, ctx, saved, secrets, id, open };
}
export const send = {
  requestId: "send-1",
  to: ["friend@example.com"],
  subject: "Meeting",
  text: "Today\nat noon",
};
export async function fakeSmtp(
  mode: "ok" | "drop" | "wrong",
  hooks: {
    /** Runs before the AUTH answer. False refuses the credentials. */
    auth?(token: string | undefined): boolean | Promise<boolean>;
    /** Runs when the message has arrived, before its answer. */
    message?(): void;
  } = {},
) {
  const messages: string[] = [];
  const recipients: string[] = [];
  let xoauth = false;
  const port = await listen(
    createServer(tls, (socket: TLSSocket) => {
      socket.on("error", () => socket.destroy());
      socket.write("220 mail.test SMTP\r\n");
      let lines: string[] | undefined;
      createInterface({ input: socket, crlfDelay: Infinity })
        .on("error", () => socket.destroy())
        .on("line", (line) => {
          if (lines) {
            if (line !== ".") {
              lines.push(line);
              return;
            }
            messages.push(lines.join("\r\n"));
            lines = undefined;
            hooks.message?.();
            if (mode === "drop") {
              socket.destroy();
              return;
            }
          } else if (line.startsWith("EHLO")) {
            socket.write("250-mail.test\r\n250 AUTH PLAIN XOAUTH2\r\n");
            return;
          } else if (line.startsWith("AUTH")) {
            xoauth =
              line.startsWith("AUTH XOAUTH2 ") &&
              Buffer.from(line.split(" ")[2], "base64").toString().includes("auth=Bearer fake");
            const plain = Buffer.from(line.split(" ")[2] ?? "", "base64").toString();
            const token = plain.match(/Bearer ([\w-]+)/)?.[1];
            void Promise.resolve(hooks.auth?.(token) ?? mode !== "wrong").then(
              (ok) => socket.write(ok ? "235 OK\r\n" : "535 wrong vault-only\r\n"),
              () => socket.destroy(),
            );
            return;
          } else if (line.startsWith("RCPT TO:")) {
            recipients.push(line);
          } else if (line === "DATA") {
            lines = [];
            socket.write("354 send\r\n");
            return;
          } else if (line === "QUIT") {
            socket.end("221 bye\r\n");
            return;
          }
          socket.write("250 OK\r\n");
        });
    }),
  );
  return { port, messages, recipients, xoauth: () => xoauth };
}
export function discovery(req: IncomingMessage, res: ServerResponse, multiple = false) {
  if (req.method !== "PROPFIND") return false;
  req.resume();
  const prop = (href: string, content: string) =>
    "<d:response><d:href>" +
    href +
    "</d:href><d:propstat><d:prop>" +
    content +
    "</d:prop></d:propstat></d:response>";
  const folder = (href: string, name: string) =>
    prop(
      href,
      "<d:displayname>" + name + "</d:displayname><d:resourcetype><c:calendar/></d:resourcetype>",
    );
  const content =
    req.url === "/.well-known/caldav"
      ? prop("/", "<d:current-user-principal><d:href>/owner/</d:href></d:current-user-principal>")
      : req.url === "/owner/"
        ? prop("/owner/", "<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>")
        : req.url === "/home/"
          ? folder("/cal/", "Main") + (multiple ? folder("/work/", "Work") : "")
          : "";
  res.writeHead(207);
  res.end(
    '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
      content +
      "</d:multistatus>",
  );
  return true;
}
export async function fakeImap(
  options: { capabilities?: string; raw?: string; subject?: string; replyTo?: string } = {},
) {
  const capabilities =
    "IMAP4rev1 " +
    (options.capabilities ?? "UIDPLUS MOVE") +
    " SPECIAL-USE NAMESPACE AUTH=XOAUTH2 SASL-IR";
  const commands: string[] = [];
  let draft = "";
  let validity = 42;
  const port = await listen(
    createServer(tls, (socket) => {
      socket.on("error", () => socket.destroy());
      socket.write("* OK [CAPABILITY " + capabilities + "] ready\r\n");
      let pending = "",
        size = 0,
        tag = "",
        selected = "INBOX";
      const sendLine = (line: string) => socket.write(line + "\r\n");
      socket.on("data", (chunk) => {
        pending += chunk.toString("utf8");
        while (pending.includes("\r\n")) {
          if (size) {
            if (pending.length < size + 2) return;
            draft = pending.slice(0, size);
            pending = pending.slice(size + 2);
            size = 0;
            sendLine(tag + " OK [APPENDUID 42 7] saved");
            continue;
          }
          const idx = pending.indexOf("\r\n");
          const line = pending.slice(0, idx);
          pending = pending.slice(idx + 2);
          tag = line.split(" ")[0];
          const command = line.slice(tag.length + 1);
          commands.push(command.split(" ")[0]);
          if (command.startsWith("UID MOVE")) commands.push("MOVE");
          if (command.startsWith("UID STORE")) commands.push("STORE");
          if (
            command.startsWith("AUTHENTICATE XOAUTH2 ") &&
            Buffer.from(command.split(" ")[2], "base64").toString().includes("auth=Bearer fake")
          )
            commands.push("XOAUTH2");
          if (command.startsWith("CAPABILITY")) sendLine("* CAPABILITY " + capabilities);
          if (command === "NAMESPACE") sendLine('* NAMESPACE (("" "/")) NIL NIL');
          if (command.startsWith("LIST") || command.startsWith("LSUB")) {
            const type = command.split(" ")[0];
            for (const [name, flag] of [
              ["INBOX", ""],
              ["All Mail", "\\All"],
              ["Drafts", "\\Drafts"],
            ])
              sendLine("* " + type + " (" + flag + ') "/" "' + name + '"');
          }
          if (/^(EXAMINE|SELECT)/.test(command)) {
            selected = command.includes("Drafts")
              ? "Drafts"
              : command.includes("All Mail")
                ? "All Mail"
                : "INBOX";
            sendLine("* FLAGS (\\Seen \\Draft)");
            sendLine("* 2 EXISTS");
            sendLine("* OK [UIDVALIDITY " + validity + "] valid");
            sendLine("* OK [UIDNEXT 8] next");
          }
          if (command.startsWith("UID SEARCH")) sendLine("* SEARCH 7");
          if (command.startsWith("APPEND")) {
            size = Number(command.match(/\{(\d+)\+?\}$/)?.[1]);
            sendLine("+ ready");
            continue;
          }
          if (/^(UID )?FETCH/.test(command)) {
            const raw =
              selected === "Drafts" ? draft : (options.raw ?? "From: user@example.com\r\n\r\nHi");
            const limit = Number(command.match(/BODY\.PEEK\[\]<0\.(\d+)>/)?.[1] ?? raw.length);
            const sent = raw.slice(0, limit);
            const headers = "References: <first@example.com>\r\n\r\n";
            const env =
              '("Sat, 07 Mar 2026 13:00:00 +0000" "' +
              (options.subject ?? "Topic") +
              '" (("Alice" NIL "user" "example.com")) NIL ' +
              (options.replyTo ? '((NIL NIL "' + options.replyTo + '" "example.com"))' : "NIL") +
              ' NIL NIL NIL NIL "<id@example.com>")';
            const content = command.includes("HEADER")
              ? " BODY[HEADER.FIELDS (References)] {" + headers.length + "}\r\n" + headers
              : command.includes("BODY.PEEK[]")
                ? " BODY[]<0> {" + sent.length + "}\r\n" + sent
                : "";
            sendLine(
              "* 1 FETCH (UID 7 FLAGS () ENVELOPE " +
                env +
                " RFC822.SIZE " +
                raw.length +
                content +
                ")",
            );
            if (command.startsWith("FETCH"))
              sendLine("* 2 FETCH (UID 8 FLAGS (\\Seen) ENVELOPE " + env + " RFC822.SIZE 1)");
          }
          sendLine(tag + " OK done");
        }
      });
    }),
  );
  return {
    port,
    commands,
    invalidate: () => {
      validity++;
    },
  };
}

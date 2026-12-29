import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import type { PlaywrightDownload } from "../browser-downloads";

/** Where the desktop keeps the page's cookies and storage. */
export type EmbeddedProfile = { kind: "private" } | { kind: "persistent"; id: string };
export type EmbeddedPageInfo = {
  url: string;
  title: string;
  targetId: string;
  browserContextId: string;
  product: string;
  userAgent: string;
  /** CSS pixels of the native view. */
  viewport: { width: number; height: number };
  shown: boolean;
};
export type EmbeddedHello = {
  id: string;
  address: string;
  /** Profile selector the panel asked for; absent means the owner's default. */
  profile?: string;
  /** A page that outlived an earlier connection, with the profile id the Host gave it. */
  page?: EmbeddedPageInfo & { profileId?: string };
};
export type EmbeddedCloseReason = "agent" | "idle" | "replaced" | "refused";
export type EmbeddedEvent = { method: string; params: unknown; sessionId?: string };
type Listeners = {
  /** The main document or its address changed. */
  location?(): void;
  viewport?(): void;
  shown?(): void;
  crashed?(): void;
  download?(download: PlaywrightDownload): void;
  event?(event: EmbeddedEvent): void;
  ended?(): void;
};
type Waiter = { resolve(value: any): void; reject(error: Error): void };
type Download = { ended: Promise<boolean>; finish(completed: boolean): void };

const CALL_TIMEOUT_MS = 10_000;
const OPEN_TIMEOUT_MS = 15_000;
const UNOPENED = {
  title: "",
  targetId: "",
  browserContextId: "",
  product: "",
  userAgent: "",
  viewport: { width: 1280, height: 720 },
  shown: false,
};

const text = (value: unknown, max = 8192) =>
  typeof value === "string" ? value.slice(0, max) : undefined;
const size = (value: unknown) => {
  const { width, height } = (value ?? {}) as { width?: unknown; height?: unknown };
  return Number.isInteger(width) && Number.isInteger(height)
    ? { width: Math.max(1, Number(width)), height: Math.max(1, Number(height)) }
    : undefined;
};

function pageInfo(value: unknown): EmbeddedPageInfo | undefined {
  const raw = (value ?? {}) as Record<string, unknown>;
  const [targetId, url, userAgent] = [text(raw.targetId, 128), text(raw.url), text(raw.userAgent)];
  const viewport = size(raw.viewport);
  if (!targetId || url === undefined || !userAgent || !viewport) return undefined;
  return {
    targetId,
    url,
    userAgent,
    viewport,
    title: text(raw.title) ?? "",
    browserContextId: text(raw.browserContextId, 128) || "embedded",
    product: text(raw.product, 128) ?? "Edg/0",
    shown: raw.shown === true,
  };
}

/** Reads the first message of a desktop connection; undefined when it is not a valid hello. */
export function embeddedHello(raw: string): EmbeddedHello | undefined {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (value?.type !== "hello") return undefined;
  const [id, address, profile] = [text(value.id, 64), text(value.address), text(value.profile, 60)];
  const page = pageInfo(value.page);
  if (!id || !address || (value.page != null && !page)) return undefined;
  const profileId = text((value.page as { profileId?: unknown } | undefined)?.profileId, 64);
  return {
    id,
    address,
    ...(profile ? { profile } : {}),
    ...(page ? { page: { ...page, ...(profileId ? { profileId } : {}) } } : {}),
  };
}

/**
 * One desktop connection that carries one visible page of one scope: raw DevTools calls and events,
 * the page's location and size, downloads, and the input lock. It knows nothing about leases.
 */
export class EmbeddedLink {
  listeners: Listeners = {};
  /** The renderer process ended; the next navigation starts a new one. */
  crashed = false;
  /** What the desktop last reported; before the page is open, only its requested address. */
  readonly page: EmbeddedPageInfo;
  private ended = false;
  private locked = false;
  private nextId = 0;
  private readonly calls = new Map<number, Waiter>();
  private opening?: Waiter;
  private readonly downloads = new Map<string, Download>();

  readonly id: string;

  constructor(
    hello: EmbeddedHello,
    private readonly port: { send(message: string): void; close(): void },
    /** The desktop writes downloads here; both processes run on this computer. */
    private readonly downloadsDirectory: string,
  ) {
    this.id = hello.id;
    this.page = hello.page ?? { ...UNOPENED, url: hello.address };
    // A page that outlived its last connection still has that one's directory.
    if (hello.page) this.send({ type: "downloads", downloads: downloadsDirectory });
  }

  get closed() {
    return this.ended;
  }

  private send(message: Record<string, unknown>) {
    if (!this.ended) this.port.send(JSON.stringify(message));
  }

  /** Creates the native page, or replaces it with an empty one that uses another profile. */
  async open(options: {
    profile: EmbeddedProfile;
    profileId?: string;
    /** Loaded at once; without it the page stays blank for the caller to prepare. */
    url?: string;
    /** Where the page is about to go, for a panel that opens it before that happens. */
    address?: string;
    /** Every persistent profile the owner still has; the desktop deletes the data of others. */
    persistentIds: string[];
  }) {
    if (this.ended) throw new Error("The embedded page closed.");
    this.opening?.reject(new Error("The embedded page was opened again."));
    this.crashed = false;
    const opened = new Promise<void>((resolve, reject) => {
      this.opening = { resolve, reject };
    });
    this.send({ type: "open", ...options, downloads: this.downloadsDirectory });
    try {
      await withTimeout(opened, OPEN_TIMEOUT_MS, "Open embedded page");
    } finally {
      this.opening = undefined;
    }
  }

  /** Native navigation. It also restarts a crashed page, which DevTools cannot. */
  navigate(url: string) {
    this.crashed = false;
    this.send({ type: "navigate", url });
  }

  /** While locked the native page takes no mouse or keyboard input from the person. */
  lock(locked: boolean) {
    if (this.locked === locked) return;
    this.locked = locked;
    this.send({ type: "lock", locked });
  }

  /** A DevTools command without waiting for its answer; the reply reaches `reply`. */
  forward(
    command: { method: string; params?: unknown; sessionId?: string },
    reply: (outcome: { result?: unknown; error?: { code: number; message: string } }) => void,
  ) {
    if (this.ended) return reply({ error: { code: -32000, message: "The page closed." } });
    const id = ++this.nextId;
    this.calls.set(id, {
      resolve: (result) => reply({ result }),
      reject: (error) => reply({ error: { code: -32000, message: error.message } }),
    });
    this.send({
      type: "cdp",
      id,
      method: command.method,
      params: command.params ?? {},
      ...(command.sessionId ? { sessionId: command.sessionId } : {}),
    });
  }

  call<T = Record<string, unknown>>(method: string, params: unknown = {}, sessionId?: string) {
    return withTimeout(
      new Promise<T>((resolve, reject) =>
        this.forward({ method, params, sessionId }, ({ result, error }) =>
          error ? reject(new Error(error.message)) : resolve(result as T),
        ),
      ),
      CALL_TIMEOUT_MS,
      method,
    );
  }

  /** Handles one message of the desktop. Unknown or malformed messages are ignored. */
  receive(raw: string) {
    if (this.ended) return;
    let message: Record<string, any>;
    try {
      message = JSON.parse(raw) as Record<string, any>;
    } catch {
      return;
    }
    switch (message?.type) {
      case "event":
        if (typeof message.method === "string")
          this.listeners.event?.({
            method: message.method,
            params: message.params,
            ...(typeof message.sessionId === "string" && message.sessionId
              ? { sessionId: message.sessionId }
              : {}),
          });
        return;
      case "result": {
        const call = this.calls.get(message.id);
        this.calls.delete(message.id);
        if (message.error)
          call?.reject(new Error(text(message.error.message) ?? "DevTools command failed"));
        else call?.resolve(message.result ?? {});
        return;
      }
      case "opened": {
        const info = pageInfo(message);
        if (!info) return this.opening?.reject(new Error("The embedded page did not start."));
        Object.assign(this.page, info);
        this.opening?.resolve(undefined);
        return;
      }
      case "openFailed":
        this.opening?.reject(new Error("The embedded page did not start."));
        return;
      case "location": {
        const url = text(message.url);
        // A blank page is only the start of a load; the address the page is for stays.
        if (url === undefined || url === "about:blank") return;
        this.page.url = url;
        this.crashed = false;
        this.listeners.location?.();
        return;
      }
      case "title":
        this.page.title = text(message.title) ?? "";
        return;
      case "viewport": {
        const viewport = size(message);
        if (!viewport) return;
        const { width, height } = this.page.viewport;
        if (width === viewport.width && height === viewport.height) return;
        this.page.viewport = viewport;
        this.listeners.viewport?.();
        return;
      }
      case "shown":
        if (this.page.shown === (message.shown === true)) return;
        this.page.shown = message.shown === true;
        this.listeners.shown?.();
        return;
      case "crashed":
        this.crashed = true;
        this.listeners.crashed?.();
        return;
      case "download":
        this.startDownload(message);
        return;
      case "downloadEnded":
        this.downloads.get(message.guid)?.finish(message.completed === true);
        return;
      default:
    }
  }

  private startDownload(message: Record<string, any>) {
    const { guid } = message;
    // The guid becomes a file name on this side; the desktop always sends a plain UUID.
    if (typeof guid !== "string" || !/^[0-9a-f-]{36}$/.test(guid) || this.downloads.has(guid))
      return;
    let finish!: (completed: boolean) => void;
    const ended = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    this.downloads.set(guid, { ended, finish });
    const path = join(this.downloadsDirectory, guid);
    const discard = () => {
      rm(path, { force: true }).catch(() => undefined);
    };
    this.listeners.download?.({
      suggestedFilename: () => text(message.filename, 512) ?? "",
      url: () => text(message.url) ?? "",
      saveAs: async () => {
        throw new Error("An embedded page's download is read as a stream.");
      },
      createReadStream: async () => {
        if (!(await ended)) throw new Error("The download did not finish.");
        const stream = createReadStream(path);
        stream.once("close", discard);
        return stream;
      },
      cancel: async () => {
        this.send({ type: "cancelDownload", guid });
        finish(false);
        discard();
      },
    });
  }

  /** The page is over for everyone: the desktop closes it and drops the connection. */
  close(reason: EmbeddedCloseReason) {
    if (this.ended) return;
    this.send({ type: "close", reason });
    this.end();
    this.port.close();
  }

  /** The desktop connection is gone. Pending work fails instead of waiting. */
  end() {
    if (this.ended) return;
    this.ended = true;
    const gone = new Error("The embedded page closed.");
    this.opening?.reject(gone);
    for (const call of this.calls.values()) call.reject(gone);
    this.calls.clear();
    for (const download of this.downloads.values()) download.finish(false);
    this.listeners.ended?.();
  }
}

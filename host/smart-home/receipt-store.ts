import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { SmartHomeToolError } from "./tool-error";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import {
  SmartHomeControlReceiptSchema,
  type SmartHomeControlReceipt,
} from "../../src/shared/model/host-contracts/smart-home";

export type PersistedSmartHomeReceipt = {
  key: string;
  signature: string;
  receipt: SmartHomeControlReceipt;
  updatedAt: number;
};

export interface SmartHomeReceiptStore {
  get(key: string): Promise<PersistedSmartHomeReceipt | undefined>;
  put(entry: PersistedSmartHomeReceipt): Promise<void>;
  /** For a request whose full receipt was dropped: its short code, see `retiredCode`. */
  getRetired?(key: string): Promise<string | undefined>;
}

type StoredReceiptsState = {
  version: 1;
  entries: PersistedSmartHomeReceipt[];
  /** `<key code>.<signature code>` of dropped receipts, oldest first. */
  retired: string[];
};

const DEFAULT_MAX_ENTRIES = 512;
/**
 * About 45 bytes each. shortcut: a request ID older than this many later ones is forgotten,
 * upgrade to a database table if IDs are ever reused after that long.
 */
const MAX_RETIRED = 10_000;

const shortCode = (text: string) =>
  createHash("sha256").update(text).digest("base64url").slice(0, 22);

export function retiredCode(key: string, signature: string): string {
  return `${shortCode(key)}.${shortCode(signature)}`;
}

/** Keeps the newest full receipts; older ones stay as short codes so they still never repeat. */
function retire(
  entries: PersistedSmartHomeReceipt[],
  retired: readonly string[],
  maxEntries: number,
) {
  const dropped = entries.slice(0, Math.max(0, entries.length - maxEntries));
  return {
    entries: entries.slice(dropped.length),
    retired: [...retired, ...dropped.map((entry) => retiredCode(entry.key, entry.signature))].slice(
      -MAX_RETIRED,
    ),
  };
}

const findRetired = (retired: readonly string[], key: string) => {
  const prefix = `${shortCode(key)}.`;
  return retired.find((code) => code.startsWith(prefix));
};

/** An unreadable receipt must never reach the file: it would block every later command. */
const validEntry = (entry: PersistedSmartHomeReceipt): PersistedSmartHomeReceipt => ({
  ...entry,
  receipt: SmartHomeControlReceiptSchema.parse(entry.receipt),
});

function parseReceiptsState(text: string): StoredReceiptsState {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid smart home receipts file.");
  }
  const obj = parsed as Partial<StoredReceiptsState>;
  if (obj.version !== 1 || !Array.isArray(obj.entries)) {
    throw new Error("Invalid smart home receipts format.");
  }
  const retired = obj.retired;
  if (!Array.isArray(retired) || retired.some((code) => typeof code !== "string")) {
    throw new Error("Invalid smart home retired receipts.");
  }
  const entries: PersistedSmartHomeReceipt[] = [];
  for (const item of obj.entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Invalid smart home receipt record.");
    }
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.key !== "string" ||
      !rec.key ||
      typeof rec.signature !== "string" ||
      !rec.signature ||
      typeof rec.updatedAt !== "number" ||
      !Number.isSafeInteger(rec.updatedAt)
    ) {
      throw new Error("Invalid smart home receipt metadata.");
    }
    const receipt = SmartHomeControlReceiptSchema.parse(rec.receipt);
    entries.push({
      key: rec.key,
      signature: rec.signature,
      receipt,
      updatedAt: rec.updatedAt,
    });
  }
  return { version: 1, entries, retired };
}

/**
 * The owner's way out of a damaged receipt file, run when the connection is removed. Readable
 * receipts stay, so a removed and re-added connection still never repeats a command. The damaged
 * file is copied aside first.
 */
export async function resetDamagedReceipts(filePath: string): Promise<void> {
  const result = await readStateFile(filePath, parseReceiptsState);
  if (result.status === "corrupt") await rm(filePath, { force: true });
}

/**
 * Crash-safe atomic state file for smart home effect receipts.
 * Write-ahead records are persisted before dispatch so a Host restart cannot repeat an uncertain
 * effect. Fails closed (`quarantine: false`) if the file is corrupt.
 */
export class FileSmartHomeReceiptStore implements SmartHomeReceiptStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly maxEntries: number;

  constructor(
    private readonly filePath: string,
    options?: { maxEntries?: number },
  ) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(fn);
    this.queue = next;
    return next;
  }

  private async readAll(): Promise<StoredReceiptsState> {
    const result = await readStateFile(this.filePath, parseReceiptsState, { quarantine: false });
    if (result.status === "missing") return { version: 1, entries: [], retired: [] };
    if (result.status === "corrupt") {
      throw new SmartHomeToolError(
        "receipts_damaged",
        "The smart home receipt file is damaged, so nothing was sent: an earlier command could repeat. To reset the file, the owner must remove the Home Assistant connection in Settings and add it again.",
      );
    }
    return result.value;
  }

  async get(key: string): Promise<PersistedSmartHomeReceipt | undefined> {
    await this.queue.catch(() => undefined);
    const state = await this.readAll();
    const found = state.entries.find((entry) => entry.key === key);
    return found ? structuredClone(found) : undefined;
  }

  async getRetired(key: string): Promise<string | undefined> {
    await this.queue.catch(() => undefined);
    return findRetired((await this.readAll()).retired, key);
  }

  put(entry: PersistedSmartHomeReceipt): Promise<void> {
    return this.enqueue(async () => {
      const valid = validEntry(entry);
      const state = await this.readAll();
      const filtered = state.entries.filter((item) => item.key !== entry.key);
      filtered.push(valid);
      const kept = retire(filtered, state.retired, this.maxEntries);
      await writeFileAtomic(
        this.filePath,
        `${JSON.stringify({ version: 1, ...kept } satisfies StoredReceiptsState)}\n`,
        { mode: 0o600 },
      );
    });
  }
}

/** Volatile in-memory fallback when no file path is configured. */
export class MemorySmartHomeReceiptStore implements SmartHomeReceiptStore {
  private entries: PersistedSmartHomeReceipt[] = [];
  private retired: string[] = [];
  private readonly maxEntries: number;

  constructor(options?: { maxEntries?: number }) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  async get(key: string): Promise<PersistedSmartHomeReceipt | undefined> {
    const found = this.entries.find((entry) => entry.key === key);
    return found ? structuredClone(found) : undefined;
  }

  async getRetired(key: string): Promise<string | undefined> {
    return findRetired(this.retired, key);
  }

  async put(entry: PersistedSmartHomeReceipt): Promise<void> {
    const others = this.entries.filter((item) => item.key !== entry.key);
    ({ entries: this.entries, retired: this.retired } = retire(
      [...others, structuredClone(validEntry(entry))],
      this.retired,
      this.maxEntries,
    ));
  }
}

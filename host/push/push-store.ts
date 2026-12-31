import type { StoreDatabase } from "../store-db";
import type { PushChannel } from "./expo-push";
import { PUSH_EVENT_KINDS, type PushEventKind } from "./push-events";
import { parsePushQuietHours, type PushQuietHours } from "./push-quiet-hours";

export type PushPlatform = "ios" | "android";

/**
 * What a phone registered. Text is localized and chosen by the phone, so the
 * Host never needs a language and never puts project or session names into a
 * message that passes through Expo, Apple or Google.
 */
export type PushRegistration = {
  pushToken: string;
  /** New phones opt into data-only widget updates; legacy registrations stay unchanged. */
  widgetUpdates?: boolean;
  platform: PushPlatform;
  /** `false`: no project, session or Assistant text in a notification, only the phone's own wording. */
  showDetails?: false;
  /** The Android phone created a channel per urgency; without them a push there would not show. */
  channels?: true;
  title: string;
  texts: Record<PushEventKind, string> & {
    assistant: string;
    approvals: string;
    question?: string;
    sessionApproval?: string;
    reminder?: string;
  };
  /** `assistant` covers Host-queued Assistant notifications, `approvals` owner approvals a phone may answer; phones that predate either get it on. */
  events: Record<PushEventKind, boolean> & { assistant: boolean; approvals: boolean };
  /** Questions, approvals and urgent Assistant notifications may ring during quiet hours; phones that predate it get true. */
  assistantUrgentDuringQuiet: boolean;
  /** `null`: none. Absent: the phone could not read its setting; the store keeps what it last said. */
  quietHours?: PushQuietHours | null;
};

export type PushRecipient = PushRegistration & { deviceHash: string };

const TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,256}\]$/;
const TEXT_MAX = 120;
export const ASSISTANT_PUSH_TEXT = "Your assistant has an update";
export const APPROVAL_PUSH_TEXT = "Your assistant needs your approval";
export const REMINDER_PUSH_TEXT = "A reminder is due";

export function pushText(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`Invalid push ${field}`);
  // Control characters would render as boxes in a notification banner.
  // eslint-disable-next-line no-control-regex -- strips control characters from phone-supplied text
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!clean || [...clean].length > TEXT_MAX) throw new Error(`Invalid push ${field}`);
  return clean;
}

/** The channel a push uses on this phone. */
export const pushChannel = (
  recipient: Pick<PushRegistration, "channels">,
  channel: Exclude<PushChannel, "bycoda">,
): PushChannel => (recipient.channels ? channel : "bycoda");

/** Validates a phone's registration at the RPC boundary. */
export function parsePushRegistration(input: unknown): PushRegistration {
  const value =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  if (typeof value.pushToken !== "string" || !TOKEN.test(value.pushToken))
    throw new Error("Invalid push token");
  if (value.platform !== "ios" && value.platform !== "android")
    throw new Error("Invalid push platform");
  const texts = (value.texts ?? {}) as Record<string, unknown>;
  const events = (value.events ?? {}) as Record<string, unknown>;
  return {
    pushToken: value.pushToken,
    ...(value.widgetUpdates === true ? { widgetUpdates: true } : {}),
    platform: value.platform,
    ...(value.showDetails === false ? { showDetails: false as const } : {}),
    ...(value.channels === true && value.platform === "android" ? { channels: true as const } : {}),
    title: pushText(value.title, "title"),
    texts: {
      ...(Object.fromEntries(
        PUSH_EVENT_KINDS.map((kind) => [kind, pushText(texts[kind], "text")]),
      ) as Record<PushEventKind, string>),
      assistant:
        texts.assistant === undefined ? ASSISTANT_PUSH_TEXT : pushText(texts.assistant, "text"),
      approvals:
        texts.approvals === undefined ? APPROVAL_PUSH_TEXT : pushText(texts.approvals, "text"),
      ...(texts.question === undefined ? {} : { question: pushText(texts.question, "text") }),
      ...(texts.sessionApproval === undefined
        ? {}
        : { sessionApproval: pushText(texts.sessionApproval, "text") }),
      ...(texts.reminder === undefined ? {} : { reminder: pushText(texts.reminder, "text") }),
    },
    events: {
      ...(Object.fromEntries(
        PUSH_EVENT_KINDS.map((kind) => [kind, events[kind] === true]),
      ) as Record<PushEventKind, boolean>),
      assistant: events.assistant !== false,
      approvals: events.approvals !== false,
    },
    assistantUrgentDuringQuiet: value.assistantUrgentDuringQuiet !== false,
    ...(value.quietHours === undefined
      ? {}
      : { quietHours: parsePushQuietHours(value.quietHours) }),
  };
}

/**
 * One row per paired phone credential. Recipients are joined with `devices`,
 * so revoking a phone's pairing stops its notifications without a second step.
 */
export class PushDeviceStore {
  private ready: Promise<void> | undefined;
  /** Bumped after each registration write in this process; see `recipientsFingerprint`. */
  private revision = 0;
  /** True once `push_devices` is observed empty; only `register()` can make it non-empty again. */
  private empty = false;
  private writeGeneration = 0;

  constructor(private readonly db: StoreDatabase) {}

  /** Creates the table; the server runs it at startup so a later read never writes. */
  prepare(): Promise<void> {
    this.ready ??= this.db.exec(
      `CREATE TABLE IF NOT EXISTS push_devices (
        device_hash TEXT PRIMARY KEY,
        push_token TEXT NOT NULL,
        settings TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    );
    return this.ready;
  }

  async register(deviceHash: string, registration: PushRegistration): Promise<void> {
    await this.prepare();
    this.writeGeneration += 1;
    this.empty = false;
    const { pushToken, ...settings } = registration;
    if (settings.quietHours === undefined) {
      const quietHours = await this.savedQuietHours(deviceHash, pushToken);
      if (quietHours !== undefined) settings.quietHours = quietHours;
    }
    // A phone paired again keeps its push token; the old credential's row would double-send.
    await this.db
      .prepare("DELETE FROM push_devices WHERE push_token=? AND device_hash<>?")
      .run(pushToken, deviceHash);
    await this.db
      .prepare(
        `INSERT INTO push_devices (device_hash, push_token, settings, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(device_hash) DO UPDATE SET push_token=excluded.push_token,
           settings=excluded.settings, updated_at=excluded.updated_at`,
      )
      .run(deviceHash, pushToken, JSON.stringify(settings), Date.now());
    this.writeGeneration += 1;
    this.empty = false;
    this.revision += 1;
  }

  /** The quiet hours this phone last registered, also under an earlier pairing of the same phone. */
  private async savedQuietHours(
    deviceHash: string,
    pushToken: string,
  ): Promise<PushQuietHours | null | undefined> {
    const row = await this.db
      .prepare(
        `SELECT settings FROM push_devices WHERE device_hash=? OR push_token=?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(deviceHash, pushToken);
    if (!row) return undefined;
    try {
      const saved = JSON.parse(String(row.settings)) as { quietHours?: unknown };
      return saved.quietHours === undefined ? undefined : parsePushQuietHours(saved.quietHours);
    } catch {
      return undefined; // Unreadable: nothing to keep.
    }
  }

  async unregister(deviceHash: string): Promise<boolean> {
    await this.prepare();
    this.writeGeneration += 1;
    this.empty = false;
    const result = await this.db
      .prepare("DELETE FROM push_devices WHERE device_hash=?")
      .run(deviceHash);
    this.writeGeneration += 1;
    this.revision += 1;
    return Number(result.changes) > 0;
  }

  /** Expo reported the app uninstalled or the token rotated. */
  async forgetToken(pushToken: string): Promise<void> {
    await this.prepare();
    this.writeGeneration += 1;
    this.empty = false;
    await this.db.prepare("DELETE FROM push_devices WHERE push_token=?").run(pushToken);
    this.writeGeneration += 1;
    this.revision += 1;
  }

  /**
   * A cheap stand-in for the recipient set: it changes on every registration write in this process,
   * and on any revoked pairing that still has a push row (the live join drops it). Reading it costs one
   * count, not a row parse, so callers can reuse a derived result while it is unchanged.
   */
  async recipientsFingerprint(): Promise<string> {
    await this.prepare();
    if (this.empty) return `${this.revision}:0`;
    const generation = this.writeGeneration;
    return this.db.readScope(async () => {
      const row = await this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM push_devices p JOIN devices d ON d.hash = p.device_hash",
        )
        .get();
      const count = Number(row?.n ?? 0);
      if (count === 0 && generation === this.writeGeneration) {
        const anyDevice = await this.db.prepare("SELECT 1 FROM push_devices LIMIT 1").get();
        if (!anyDevice && generation === this.writeGeneration) this.empty = true;
      }
      return `${this.revision}:${count}`;
    });
  }

  async recipients(deviceHash?: string): Promise<PushRecipient[]> {
    await this.prepare();
    if (this.empty) return [];
    const generation = this.writeGeneration;
    const rows = await this.db.readScope(async () => {
      const found = await this.db
        .prepare(
          `SELECT p.device_hash, p.push_token, p.settings FROM push_devices p
           JOIN devices d ON d.hash = p.device_hash
           WHERE ? IS NULL OR p.device_hash = ?`,
        )
        .all(deviceHash ?? null, deviceHash ?? null);
      if (deviceHash === undefined && found.length === 0 && generation === this.writeGeneration) {
        const anyDevice = await this.db.prepare("SELECT 1 FROM push_devices LIMIT 1").get();
        if (!anyDevice && generation === this.writeGeneration) this.empty = true;
      }
      return found;
    });
    const recipients: PushRecipient[] = [];
    for (const row of rows) {
      try {
        const settings = JSON.parse(String(row.settings)) as Omit<PushRegistration, "pushToken">;
        recipients.push(
          Object.assign(parsePushRegistration({ ...settings, pushToken: String(row.push_token) }), {
            deviceHash: String(row.device_hash),
          }),
        );
      } catch {
        // A row this version cannot read is skipped; the phone rewrites it on its next registration.
      }
    }
    return recipients;
  }
}

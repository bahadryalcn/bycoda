import { dirname, join } from "node:path";
import type { SocialCredentialStore } from "../social/social-credentials";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import { hasControlCharacters } from "../../src/shared/lib/controlCharacters";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  SmartHomeSaveRequestSchema,
  SmartHomeTestRequestSchema,
  type SmartHomeConnectionStatus,
  type SmartHomeEverydayResult,
  type SmartHomePermissionMode,
  type SmartHomeRemoveResult,
  type SmartHomeTestResult,
} from "../../src/shared/model/host-contracts/smart-home";
import { SmartHomeEverydayDevices } from "./everyday-devices";
import { VALID_ENTITY_ID_RE } from "./ha-allowlist";
import { HomeAssistantClient, SmartHomeClientError } from "./ha-client";
import { resetDamagedReceipts } from "./receipt-store";
import { normalizeSmartHomePermissionMode } from "./smart-home-permission";
import { SmartHomeToolError } from "./tool-error";
import { validateSmartHomeBaseUrl, type ValidatedSmartHomeUrl } from "./url-policy";

const CREDENTIAL_SLOT = "home-assistant";

type StoredSmartHomeConfig = {
  version: number;
  baseUrl?: string;
  permissionMode: SmartHomePermissionMode;
  /** Owner's everyday marks for `baseUrl`: entity ID to reviewed fingerprint. */
  everyday: Record<string, string>;
  updatedAt?: number;
};

const EMPTY_CONFIG: StoredSmartHomeConfig = {
  version: 0,
  permissionMode: "ask",
  everyday: {},
};

function parseEverydayMarks(raw: unknown): Record<string, string> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid everyday device marks.");
  }
  const marks: Record<string, string> = {};
  for (const [entityId, fingerprint] of Object.entries(raw)) {
    if (
      !VALID_ENTITY_ID_RE.test(entityId) ||
      typeof fingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(fingerprint)
    ) {
      throw new Error("Invalid everyday device mark.");
    }
    marks[entityId] = fingerprint;
  }
  return marks;
}

function parseStoredConfig(text: string): StoredSmartHomeConfig {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid smart home configuration.");
  }
  const obj = parsed as Record<string, unknown>;
  const version =
    typeof obj.version === "number" && Number.isSafeInteger(obj.version) && obj.version >= 0
      ? obj.version
      : 0;
  const baseUrl =
    typeof obj.baseUrl === "string" && obj.baseUrl.trim() ? obj.baseUrl.trim() : undefined;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isSafeInteger(obj.updatedAt) && obj.updatedAt >= 0
      ? obj.updatedAt
      : undefined;
  if (baseUrl !== undefined) {
    // Revalidate stored URL so tampered config fails closed.
    validateSmartHomeBaseUrl(baseUrl);
  }
  return {
    version,
    ...(baseUrl ? { baseUrl } : {}),
    permissionMode: normalizeSmartHomePermissionMode(obj.permissionMode),
    everyday: parseEverydayMarks(obj.everyday),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

/** The saved token may only ever go to the server it was entered for. */
function isSavedOrigin(config: StoredSmartHomeConfig, url: ValidatedSmartHomeUrl): boolean {
  return (
    config.baseUrl !== undefined && validateSmartHomeBaseUrl(config.baseUrl).origin === url.origin
  );
}

function validateAccessToken(raw: string): string {
  const token = raw.trim();
  if (!token || token.length > 2048 || hasControlCharacters(token) || /\s/.test(token)) {
    throw new Error("Invalid Home Assistant access token.");
  }
  return token;
}

export type SmartHomeConnectionOptions = {
  configPath: string;
  /** Receipts of `SmartHomeConversationTools`. Defaults to receipts.json beside `configPath`. */
  receiptsPath?: string;
  credentials: SocialCredentialStore;
  request?: typeof fetch;
  readTimeoutMs?: number;
  writeTimeoutMs?: number;
  now?: () => number;
};

/**
 * Owner-only Home Assistant connection manager.
 * Non-secret connection config lives in `configPath` (atomic JSON); the long-lived access token
 * lives only in the Host's OS-backed `SocialCredentialStore` and never leaves the Host.
 */
export class SmartHomeConnectionService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly request: typeof fetch;
  private readonly readTimeoutMs?: number;
  private readonly writeTimeoutMs?: number;
  private readonly now: () => number;
  private readonly everydayDevices: SmartHomeEverydayDevices;

  constructor(private readonly options: SmartHomeConnectionOptions) {
    this.request = options.request ?? fetch;
    this.readTimeoutMs = options.readTimeoutMs;
    this.writeTimeoutMs = options.writeTimeoutMs;
    this.now = options.now ?? (() => Date.now());
    this.everydayDevices = new SmartHomeEverydayDevices({
      resolveClient: async () => {
        const resolved = await this.resolveClient();
        const baseUrl = resolved?.status.baseUrl;
        return resolved && baseUrl ? { client: resolved.client, baseUrl } : undefined;
      },
      marks: {
        read: async (baseUrl) => {
          await this.queue.catch(() => undefined);
          const config = await this.readConfig();
          return config.baseUrl === baseUrl ? config.everyday : {};
        },
        write: (baseUrl, entityId, fingerprint) =>
          this.enqueue(async () => {
            const config = await this.readConfig();
            if (config.baseUrl !== baseUrl) {
              throw new Error("The Home Assistant address changed; nothing was saved.");
            }
            const everyday = { ...config.everyday };
            if (fingerprint === undefined) delete everyday[entityId];
            else everyday[entityId] = fingerprint;
            await this.writeConfig({
              ...config,
              everyday,
              version: config.version + 1,
              updatedAt: this.now(),
            });
          }),
      },
    });
  }

  private async readConfig(): Promise<StoredSmartHomeConfig> {
    const result = await readStateFile(this.options.configPath, parseStoredConfig, {
      quarantine: false,
    });
    if (result.status === "missing") return { ...EMPTY_CONFIG };
    if (result.status === "corrupt") {
      throw new SmartHomeToolError(
        "settings_damaged",
        "Smart home configuration file is corrupt; reconfigure in Settings.",
      );
    }
    return result.value;
  }

  /** For the owner's own save, remove and status: a corrupt file reads as undefined. */
  private async readRepairableConfig(): Promise<StoredSmartHomeConfig | undefined> {
    const result = await readStateFile(this.options.configPath, parseStoredConfig, {
      quarantine: false,
    });
    if (result.status === "missing") return { ...EMPTY_CONFIG };
    return result.value;
  }

  private async writeConfig(config: StoredSmartHomeConfig): Promise<void> {
    await writeFileAtomic(this.options.configPath, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(fn);
    this.queue = next;
    return next;
  }

  private async readToken(): Promise<string | undefined> {
    const stored = await this.options.credentials.get(CREDENTIAL_SLOT);
    const token = stored?.accessToken?.trim();
    return token || undefined;
  }

  private buildStatus(
    config: StoredSmartHomeConfig,
    tokenSaved: boolean,
  ): SmartHomeConnectionStatus {
    const validated: ValidatedSmartHomeUrl | undefined = config.baseUrl
      ? validateSmartHomeBaseUrl(config.baseUrl)
      : undefined;
    return {
      configured: Boolean(validated && tokenSaved),
      ...(validated ? { baseUrl: validated.baseUrl, origin: validated.origin } : {}),
      tokenSaved,
      permissionMode: normalizeSmartHomePermissionMode(config.permissionMode),
      ...(validated ? { isPrivateAddress: validated.isPrivateAddress } : {}),
      warnings: validated ? validated.warnings : [],
      ...(validated?.warningMessage ? { warningMessage: validated.warningMessage } : {}),
      version: config.version,
      ...(config.updatedAt !== undefined ? { updatedAt: config.updatedAt } : {}),
    };
  }

  async status(): Promise<SmartHomeConnectionStatus> {
    await this.queue.catch(() => undefined);
    const config = await this.readRepairableConfig();
    const token = await this.readToken().catch(() => undefined);
    if (!config) {
      return {
        ...this.buildStatus(EMPTY_CONFIG, Boolean(token)),
        warningMessage: "The saved smart home settings are damaged. Enter the connection again.",
      };
    }
    return this.buildStatus(config, Boolean(token));
  }

  async permissionMode(): Promise<SmartHomePermissionMode> {
    await this.queue.catch(() => undefined);
    const config = await this.readConfig();
    return normalizeSmartHomePermissionMode(config.permissionMode);
  }

  /** Owner-only `smartHome.everyday`: lists markable entities and sets or withdraws one mark. */
  everyday(raw: unknown, signal?: AbortSignal): Promise<SmartHomeEverydayResult> {
    return this.everydayDevices.request(raw, signal);
  }

  /** Internal gate lookup: the fingerprint the owner reviewed for this entity on this server. */
  async everydayMark(baseUrl: string, entityId: string): Promise<string | undefined> {
    await this.queue.catch(() => undefined);
    const { baseUrl: saved, everyday } = await this.readConfig();
    return saved === baseUrl && Object.hasOwn(everyday, entityId) ? everyday[entityId] : undefined;
  }

  /**
   * Owner-only: saves the base URL and long-lived access token (to the OS secret vault).
   * A saved token stays with its server, and everyday marks stay with their address.
   */
  save(raw: unknown, signal?: AbortSignal): Promise<SmartHomeConnectionStatus> {
    return this.enqueue(async () => {
      const input = SmartHomeSaveRequestSchema.parse(raw);
      const validatedUrl = validateSmartHomeBaseUrl(input.baseUrl);
      const existingConfig = (await this.readRepairableConfig()) ?? EMPTY_CONFIG;
      const existingToken = isSavedOrigin(existingConfig, validatedUrl)
        ? await this.readToken().catch(() => undefined)
        : undefined;
      const tokenToUse =
        input.token !== undefined ? validateAccessToken(input.token) : existingToken;
      if (!tokenToUse) {
        throw new Error("A Home Assistant long-lived access token is required.");
      }
      if (input.verify) {
        const result = await this.probeConnection(validatedUrl, tokenToUse, signal);
        if (!result.ok) {
          throw new Error(result.message ?? "Could not verify Home Assistant connection.");
        }
      }
      if (input.token !== undefined) {
        if (existingConfig.baseUrl && !isSavedOrigin(existingConfig, validatedUrl)) {
          // A crash between the two stores must not pair the new token with the old server.
          await this.writeConfig({ ...existingConfig, baseUrl: undefined, everyday: {} });
        }
        await this.options.credentials.set(CREDENTIAL_SLOT, { accessToken: tokenToUse });
      }
      const nextConfig: StoredSmartHomeConfig = {
        version: existingConfig.version + 1,
        baseUrl: validatedUrl.baseUrl,
        permissionMode:
          input.permissionMode !== undefined
            ? normalizeSmartHomePermissionMode(input.permissionMode)
            : normalizeSmartHomePermissionMode(existingConfig.permissionMode),
        everyday: existingConfig.baseUrl === validatedUrl.baseUrl ? existingConfig.everyday : {},
        updatedAt: this.now(),
      };
      await this.writeConfig(nextConfig);
      return this.buildStatus(nextConfig, true);
    });
  }

  /** Owner-only: updates the permission mode synced from Assistant access settings. */
  setPermissionMode(mode: SmartHomePermissionMode): Promise<SmartHomeConnectionStatus> {
    return this.enqueue(async () => {
      const existingConfig = await this.readConfig();
      const nextConfig: StoredSmartHomeConfig = {
        ...existingConfig,
        version: existingConfig.version + 1,
        permissionMode: normalizeSmartHomePermissionMode(mode),
        updatedAt: this.now(),
      };
      await this.writeConfig(nextConfig);
      const tokenSaved = Boolean(await this.readToken().catch(() => undefined));
      return this.buildStatus(nextConfig, tokenSaved);
    });
  }

  /** Owner-only: tests either supplied candidate settings or the saved connection. */
  async test(raw: unknown = {}, signal?: AbortSignal): Promise<SmartHomeTestResult> {
    await this.queue.catch(() => undefined);
    const input = SmartHomeTestRequestSchema.parse(raw ?? {});
    const savedConfig = (await this.readRepairableConfig()) ?? EMPTY_CONFIG;
    const rawUrl = input.baseUrl ?? savedConfig.baseUrl;
    if (!rawUrl) {
      return {
        ok: false,
        reachable: false,
        authenticated: false,
        warnings: [],
        errorCode: "not_configured",
        message: "Home Assistant is not configured yet.",
      };
    }
    let validatedUrl: ValidatedSmartHomeUrl;
    try {
      validatedUrl = validateSmartHomeBaseUrl(rawUrl);
    } catch (error) {
      return {
        ok: false,
        reachable: false,
        authenticated: false,
        warnings: [],
        errorCode: "invalid_url",
        message: error instanceof Error ? error.message : "Invalid Home Assistant URL.",
      };
    }
    let token: string | undefined;
    try {
      token =
        input.token !== undefined
          ? validateAccessToken(input.token)
          : isSavedOrigin(savedConfig, validatedUrl)
            ? await this.readToken()
            : undefined;
    } catch (error) {
      return {
        ok: false,
        reachable: false,
        authenticated: false,
        baseUrl: validatedUrl.baseUrl,
        origin: validatedUrl.origin,
        warnings: validatedUrl.warnings,
        ...(validatedUrl.warningMessage ? { warningMessage: validatedUrl.warningMessage } : {}),
        errorCode: "unauthorized",
        message: error instanceof Error ? error.message : "Invalid Home Assistant access token.",
      };
    }
    if (!token) {
      return {
        ok: false,
        reachable: false,
        authenticated: false,
        baseUrl: validatedUrl.baseUrl,
        origin: validatedUrl.origin,
        warnings: validatedUrl.warnings,
        ...(validatedUrl.warningMessage ? { warningMessage: validatedUrl.warningMessage } : {}),
        errorCode: "not_configured",
        message: "No Home Assistant access token is saved for this server. Enter it.",
      };
    }
    return this.probeConnection(validatedUrl, token, signal);
  }

  /**
   * Owner-only: removes the saved token from the OS vault and clears connection settings. Also
   * resets a damaged receipt file, which otherwise blocks every command.
   */
  remove(): Promise<SmartHomeRemoveResult> {
    return this.enqueue(async () => {
      const existingConfig = (await this.readRepairableConfig()) ?? EMPTY_CONFIG;
      const hadToken = Boolean(await this.readToken().catch(() => undefined));
      const hadConnection = Boolean(existingConfig.baseUrl || hadToken);
      await this.options.credentials.delete(CREDENTIAL_SLOT);
      const cleared: StoredSmartHomeConfig = {
        version: existingConfig.version + 1,
        permissionMode: "ask",
        everyday: {},
        updatedAt: this.now(),
      };
      await this.writeConfig(cleared);
      await resetDamagedReceipts(
        this.options.receiptsPath ?? join(dirname(this.options.configPath), "receipts.json"),
      );
      return {
        removed: hadConnection,
        status: this.buildStatus(cleared, false),
      };
    });
  }

  /** Internal Host helper: builds an authenticated client for the saved origin. Never exposed over RPC. */
  async resolveClient(): Promise<
    { client: HomeAssistantClient; status: SmartHomeConnectionStatus } | undefined
  > {
    await this.queue.catch(() => undefined);
    const config = await this.readConfig();
    if (!config.baseUrl) return undefined;
    const token = await this.readToken().catch((cause: unknown) => {
      throw new SmartHomeToolError(
        "credentials_unavailable",
        "The saved Home Assistant access token could not be read.",
        { cause },
      );
    });
    if (!token) return undefined;
    const validatedUrl = validateSmartHomeBaseUrl(config.baseUrl);
    const client = new HomeAssistantClient({
      url: validatedUrl,
      token,
      request: this.request,
      readTimeoutMs: this.readTimeoutMs,
      writeTimeoutMs: this.writeTimeoutMs,
    });
    return {
      client,
      status: this.buildStatus(config, true),
    };
  }

  private async probeConnection(
    validatedUrl: ValidatedSmartHomeUrl,
    token: string,
    signal?: AbortSignal,
  ): Promise<SmartHomeTestResult> {
    const startedAt = monotonicNow();
    const client = new HomeAssistantClient({
      url: validatedUrl,
      token,
      request: this.request,
      readTimeoutMs: this.readTimeoutMs,
      writeTimeoutMs: this.writeTimeoutMs,
    });
    try {
      const haConfig = await client.getConfig(signal);
      const latencyMs = Math.round(elapsedSince(startedAt));
      const { available: areasAvailable } = await client.getAreaMap(signal);
      return {
        ok: true,
        reachable: true,
        authenticated: true,
        baseUrl: validatedUrl.baseUrl,
        origin: validatedUrl.origin,
        ...(haConfig.locationName ? { locationName: haConfig.locationName } : {}),
        ...(haConfig.version ? { haVersion: haConfig.version } : {}),
        ...(haConfig.state ? { haState: haConfig.state } : {}),
        areasAvailable,
        latencyMs,
        warnings: validatedUrl.warnings,
        ...(validatedUrl.warningMessage ? { warningMessage: validatedUrl.warningMessage } : {}),
      };
    } catch (error) {
      const latencyMs = Math.round(elapsedSince(startedAt));
      if (error instanceof SmartHomeClientError) {
        const mappedCode =
          error.code === "aborted"
            ? "timeout"
            : error.code === "not_found"
              ? "http_error"
              : error.code;
        return {
          ok: false,
          reachable:
            error.code === "unauthorized" ||
            error.code === "http_error" ||
            error.code === "not_found",
          authenticated: false,
          baseUrl: validatedUrl.baseUrl,
          origin: validatedUrl.origin,
          latencyMs,
          warnings: validatedUrl.warnings,
          ...(validatedUrl.warningMessage ? { warningMessage: validatedUrl.warningMessage } : {}),
          errorCode: mappedCode,
          message: error.message,
        };
      }
      return {
        ok: false,
        reachable: false,
        authenticated: false,
        baseUrl: validatedUrl.baseUrl,
        origin: validatedUrl.origin,
        latencyMs,
        warnings: validatedUrl.warnings,
        ...(validatedUrl.warningMessage ? { warningMessage: validatedUrl.warningMessage } : {}),
        errorCode: "offline",
        message: "Could not reach Home Assistant.",
      };
    }
  }
}

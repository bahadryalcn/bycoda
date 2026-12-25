import { t } from "../../../shared/i18n";
import { classifyRemoteError } from "../../connections/public/remoteFailure";
import { hostToolRequest } from "../../connections/public/hostFeatureClient";
import {
  personalAccountsResponseSchema,
  type PersonalAccount,
  type PersonalAccountsRequest,
  type PersonalAccountsResponse,
} from "../../../shared/model/host-contracts/personal-accounts";
import {
  SmartHomeConnectionStatusSchema,
  SmartHomeEverydayResultSchema,
  SmartHomeRemoveResultSchema,
  SmartHomeTestResultSchema,
  type SmartHomeEverydayEntity,
  type SmartHomeEverydayRequest,
  type SmartHomeEverydayResult,
  type SmartHomeSaveRequest,
  type SmartHomeTestRequest,
} from "../../../shared/model/host-contracts/smart-home";
import { WebResearchStatusResultSchema } from "../../../shared/model/host-contracts/web-research";

export type AccountsSnapshot = Extract<PersonalAccountsResponse, { accounts: PersonalAccount[] }>;
export type EverydayDevices = Extract<SmartHomeEverydayResult, { op: "list" }>;
export type OAuthStart = Extract<PersonalAccountsRequest, { op: "oauth.start" }>;

const CONNECTION_CAPABILITIES = {
  "personal.accounts": "personal.accounts.v1",
  "smartHome.status": "smartHome.v1",
  "smartHome.save": "smartHome.v1",
  "smartHome.test": "smartHome.v1",
  "smartHome.remove": "smartHome.v1",
  "smartHome.everyday": "smartHome.v1",
  "webResearch.status": "webResearch.v1",
} as const;

const unreadableReply = () => new Error(t("The Host returned a reply this app cannot read."));

/** A schema's own error is raw data; the owner gets one sentence instead. */
function parseReply<T>(
  schema: { safeParse: (value: unknown) => { success: boolean; data?: T } },
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw unreadableReply();
  return parsed.data as T;
}

/**
 * Owner-only requests of the assistant's connections, pinned to the Host the settings opened for.
 * Requests may carry a password, token or private link; they go to the Host once and are never
 * kept or logged here. No reply contains one.
 */
export function connectionsClient(environmentId?: string) {
  // Each connection has its own Host capability; a Host without it is refused before anything is
  // sent, which `isHostOutdated` recognizes.
  const request = (
    method: keyof typeof CONNECTION_CAPABILITIES,
    params: Record<string, unknown> = {},
  ) =>
    hostToolRequest<unknown>(
      "",
      CONNECTION_CAPABILITIES[method],
      method,
      params,
      { kind: "local" },
      environmentId,
    );
  const accounts = async (input: Exclude<PersonalAccountsRequest, { op: "oauth.start" }>) => {
    const reply = parseReply(
      personalAccountsResponseSchema,
      await request("personal.accounts", input),
    );
    if (!reply.accounts) throw unreadableReply();
    return reply;
  };
  const everyday = async (input: SmartHomeEverydayRequest) =>
    parseReply(SmartHomeEverydayResultSchema, await request("smartHome.everyday", input));
  return {
    accounts,
    listAccounts: () => accounts({ op: "list" }),
    startSignIn: async (input: Omit<OAuthStart, "op">) => {
      const reply = parseReply(
        personalAccountsResponseSchema,
        await request("personal.accounts", { op: "oauth.start", ...input }),
      );
      if (reply.accounts) throw unreadableReply();
      return reply.oauth;
    },
    smartHomeStatus: async () =>
      parseReply(SmartHomeConnectionStatusSchema, await request("smartHome.status")),
    saveSmartHome: async (input: SmartHomeSaveRequest) =>
      parseReply(SmartHomeConnectionStatusSchema, await request("smartHome.save", input)),
    testSmartHome: async (input: SmartHomeTestRequest = {}) =>
      parseReply(SmartHomeTestResultSchema, await request("smartHome.test", input)),
    removeSmartHome: async () =>
      parseReply(SmartHomeRemoveResultSchema, await request("smartHome.remove")).status,
    listEverydayDevices: async (): Promise<EverydayDevices> => {
      const reply = await everyday({ op: "list" });
      if (reply.op !== "list") throw unreadableReply();
      return reply;
    },
    /** Marking names the exact state the owner saw, so a device that changed since is refused. */
    markEverydayDevice: async (seen: SmartHomeEverydayEntity, marked: boolean) => {
      const { entityId, fingerprint } = seen;
      const reply = await everyday({ op: "set", entityId, everyday: marked, fingerprint });
      if (reply.op !== "set") throw unreadableReply();
      return reply;
    },
    webSearchStatus: async () =>
      parseReply(WebResearchStatusResultSchema, await request("webResearch.status")),
  };
}

export type ConnectionsClient = ReturnType<typeof connectionsClient>;

/** The Host (or this app's native bridge) is too old to know the request. */
export function isHostOutdated(cause: unknown): boolean {
  const failure = classifyRemoteError(cause);
  return failure.kind === "outdated" || /^Update bycoda Host\b/.test(failure.message);
}

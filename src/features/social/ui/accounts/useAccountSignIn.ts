import { useState } from "react";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { t } from "../../../../shared/i18n";
import { classifyRemoteError } from "../../../connections/public/remoteFailure";
import { usePollingRefresh } from "../../hooks/usePollingRefresh";
import type { SocialOperation } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "./useAccountWrite";

const POLL_MS = 2_000;
/** The Host's fixed sentence when the platform's OAuth app is not configured on that computer. */
const OAUTH_APP_MISSING =
  "Configure the platform OAuth app and registered callback on the host first.";

export type SignInFlow = {
  accountId: string;
  kind: "browser" | "oauth" | "token";
  /**
   * The Host's status. `resuming` is a first look for a sign-in left open earlier, and `expired`
   * an OAuth request the Host no longer knows.
   */
  status: string;
  error?: string;
  source?: "existing-chrome" | "dedicated";
  candidates: { id: string; name: string }[];
};

export type OAuthRequest = {
  resourceId?: string;
  operations: SocialOperation[];
  linkedinLiveComments?: boolean;
};

/**
 * One sign-in at a time: starts it, follows it until the Host has verified the account, and
 * reports the account once. The browser and the OAuth flow are both followed without a click. The
 * Host owns the result; nothing here writes a permission.
 */
export function useAccountSignIn({
  client,
  disabled,
  resumeAccountId,
  onConnected,
  onCheckFailed,
}: {
  client: SocialClient;
  disabled: boolean;
  /** Look once for an OAuth sign-in of this account that was started before this view opened. */
  resumeAccountId?: string;
  onConnected(accountId: string): void;
  /** Whether the newest result says that the sign-in or the check failed. */
  onCheckFailed?(failed: boolean): void;
}) {
  const [flow, setFlow] = useState<SignInFlow | undefined>(() =>
    resumeAccountId
      ? { accountId: resumeAccountId, kind: "oauth", status: "resuming", candidates: [] }
      : undefined,
  );
  const [pollFailed, setPollFailed] = useState(false);
  const [appMissing, setAppMissing] = useState(false);
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The connection could not be started. Try again."),
  );
  const following =
    flow?.status === "waiting" || flow?.status === "checking" || flow?.status === "resuming";
  const choosing = flow?.candidates.some(({ id }) => is(`candidate:${id}`)) === true;

  const publish = (next: SignInFlow | undefined) => {
    setPollFailed(false);
    setFlow(next);
    onCheckFailed?.(next?.status === "failed");
    if (next?.status === "connected") onConnected(next.accountId);
  };
  const read = async (current: SignInFlow): Promise<SignInFlow | undefined> => {
    if (current.kind === "browser")
      return {
        ...current,
        error: undefined,
        ...(await client.browserStatus(current.accountId, true)),
      };
    const result = await client.oauthStatus(current.accountId);
    if (result.status !== "idle") return { ...current, error: undefined, ...result };
    return current.status === "resuming" ? undefined : { ...current, status: "expired" };
  };
  const refresh = usePollingRefresh({
    active: following && !disabled && !is("stop"),
    scope: client,
    intervalMs: POLL_MS,
    load: async (isCurrent) => {
      if (!flow) return;
      try {
        const next = await read(flow);
        if (isCurrent()) publish(next);
      } catch (error) {
        // A sign-in the owner did not start here must not greet them with an error.
        if (isCurrent() && flow.status !== "resuming") setPollFailed(true);
        throw error;
      }
    },
  });

  const begin = (work: () => Promise<SignInFlow | undefined>) =>
    write("start", async () => {
      setAppMissing(false);
      setFlow(undefined);
      publish(await work());
    }).catch(() => undefined);

  return {
    flow: flow?.status === "resuming" ? undefined : flow,
    /** The owner is signing in somewhere else and this view follows it. */
    pending: flow?.status === "waiting" || flow?.status === "checking",
    starting: is("start"),
    stopping: is("stop"),
    checking: is("check"),
    busy: is("start") || is("stop") || choosing,
    isChoosing: (candidateId: string) => is(`candidate:${candidateId}`),
    /** The last look at a running sign-in failed; the next one is already scheduled. */
    pollFailed: pollFailed && !disabled,
    appMissing,
    failure: failureTitle ? { title: failureTitle, details } : undefined,
    /** `prepare` returns the account to sign in; it may create it first. */
    startBrowser: (prepare: () => Promise<string>, resourceId?: string) =>
      begin(async () => {
        const accountId = await prepare();
        const result = await client.browserBegin(accountId, resourceId);
        return { accountId, kind: "browser", status: result.status, candidates: [] };
      }),
    startOAuth: (prepare: () => Promise<{ accountId: string; request: OAuthRequest }>) =>
      begin(async () => {
        const { accountId, request } = await prepare();
        try {
          const started = await client.oauthBegin(
            accountId,
            request.resourceId,
            request.operations,
            ...(request.linkedinLiveComments ? [true as const] : []),
          );
          await openExternal(started.url);
        } catch (error) {
          if (classifyRemoteError(error).message !== OAUTH_APP_MISSING) throw error;
          setAppMissing(true);
          return undefined;
        }
        return { accountId, kind: "oauth", status: "waiting", candidates: [] };
      }),
    startToken: (prepare: () => Promise<string>) =>
      begin(async () => {
        const accountId = await prepare();
        await client.tokenConnect(accountId);
        return { accountId, kind: "token", status: "connected", candidates: [] };
      }),
    choose: (candidateId: string) =>
      write(`candidate:${candidateId}`, async () => {
        if (!flow) return;
        await client.oauthSelect(flow.accountId, candidateId);
        publish({ ...flow, status: "connected", candidates: [] });
      }).catch(() => undefined),
    /** Reads a browser session now: the running sign-in, or the saved session of the account. */
    check: (accountId: string) =>
      write("check", async () => {
        if (following) await refresh();
        else
          publish({
            accountId,
            kind: "browser",
            candidates: [],
            ...(await client.browserStatus(accountId)),
          });
      }).catch(() => undefined),
    /** Stops following. A browser sign-in is also closed on the Host. */
    stop: () =>
      write("stop", async () => {
        if (flow?.kind === "browser")
          publish({
            ...flow,
            error: undefined,
            ...(await client.browserCancelLogin(flow.accountId)),
          });
        else publish(undefined);
      }).catch(() => undefined),
    reset: () => {
      setAppMissing(false);
      setPollFailed(false);
      setFlow(undefined);
    },
  };
}

export type AccountSignIn = ReturnType<typeof useAccountSignIn>;

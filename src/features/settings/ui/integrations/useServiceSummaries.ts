import { messagingServices } from "../../../../shared/model/managedIntegrations";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { githubStatus, type GithubStatus } from "../../../inbox/public/githubStatus";
import {
  AZUREDEVOPS_CHANGE_EVENT,
  azureDevOpsConnected,
  GITLAB_CHANGE_EVENT,
  gitlabConnected,
  JIRA_CHANGE_EVENT,
  jiraConnected,
  LINEAR_CHANGE_EVENT,
  linearConnected,
} from "../../../inbox/public/serviceStatus";
import {
  enabledMessagingProviders,
  listMessagingAccounts,
  MESSAGING_ACCOUNTS_CHANGE_EVENT,
  type MessagingAccount,
  type MessagingProvider,
} from "../../../messaging";
import {
  isInboxProviderEnabled,
  subscribeExperimentalFeatures,
} from "../../model/experimentalFeatures";

/**
 * `loading` before the first answer, `attention` when the service exists but needs the owner
 * (sign in, setup, missing credentials), `error` when its status could not be read.
 */
export type ServiceState = "loading" | "connected" | "disconnected" | "attention" | "error";

export type ServiceSummary = {
  state: ServiceState;
  hasConnectedAccount?: boolean;
  /** Short status word for the badge. */
  label: string;
  /** Account, site or organization; null when the service has none to show. */
  account: string | null;
};

export const loadingSummary = (): ServiceSummary => ({
  state: "loading",
  label: t("Checking"),
  account: null,
});

const DISCONNECTED = (): ServiceSummary => ({
  state: "disconnected",
  label: t("Not connected"),
  account: null,
});

/** A failed read keeps the last good answer visible but names the failure; it never reads as "none". */
export const FAILED_SUMMARY = (previous?: ServiceSummary): ServiceSummary => ({
  state: "error",
  label: t("Check failed"),
  account: previous?.account ?? null,
});

const connected = (account: string | null): ServiceSummary => ({
  state: "connected",
  label: t("Connected"),
  account,
});

export function summarizeGithub(status: GithubStatus): ServiceSummary {
  const account = t("This computer · GitHub CLI account");
  if (status.connected) return connected(account);
  if (status.installing) return { state: "attention", label: t("Installing"), account };
  if (status.installError) return { state: "attention", label: t("Setup failed"), account };
  if (status.installed) return { state: "attention", label: t("Sign in required"), account };
  return { state: "attention", label: t("Installing"), account };
}

export function summarizeUrl(status: { connected: boolean; url: string }): ServiceSummary {
  return status.connected ? connected(hostOf(status.url)) : DISCONNECTED();
}

export function summarizeAzureDevOps(status: {
  connected: boolean;
  url: string;
  organization: string;
}): ServiceSummary {
  return status.connected ? connected(status.organization || hostOf(status.url)) : DISCONNECTED();
}

export function summarizeJira(status: { connected: boolean; site: string }): ServiceSummary {
  return status.connected ? connected(hostOf(status.site) || null) : DISCONNECTED();
}

export function summarizeLinear(status: { connected: boolean }): ServiceSummary {
  return status.connected ? connected(null) : DISCONNECTED();
}

/** Several accounts show their count; every account keeps its own row inside the service. */
export function summarizeAccounts(accounts: readonly MessagingAccount[]): ServiceSummary {
  if (accounts.length === 0) return DISCONNECTED();
  const account =
    accounts.length === 1
      ? accounts[0]!.label || accounts[0]!.identity || null
      : t("{p0} accounts", { p0: accounts.length });
  if (accounts.some((item) => !item.connected))
    return { state: "attention", label: t("Credentials missing"), account };
  return connected(account);
}

/** Show the host of a URL; fall back to the text when it is not one. */
function hostOf(value: string): string {
  const text = value.trim();
  if (!text) return "";
  try {
    return new URL(text.includes("://") ? text : `https://${text}`).host;
  } catch {
    return text;
  }
}

export type ServiceSummaries = Record<string, ServiceSummary>;

function summarizeMessaging(
  provider: MessagingProvider,
  accounts: readonly MessagingAccount[],
): ServiceSummary {
  const matching = accounts.filter((account) => account.provider === provider);
  const summary = summarizeAccounts(matching);
  return summary.state === "attention" && matching.some((account) => account.connected)
    ? { ...summary, hasConnectedAccount: true }
    : summary;
}

/**
 * Connection summary of every service, read together so the list shows all of them at once.
 * Reads run on mount, window focus, each provider's change event and `refresh`. Only the newest
 * read may write; a rejected read keeps the last answer and marks that service `error`. Only the
 * `connected` flags, hosts and account labels the status commands return are read, never secrets.
 */
export function useServiceSummaries(active = true) {
  const [summaries, setSummaries] = useState<ServiceSummaries>({});
  const latest = useRef<ServiceSummaries>({});
  const newest = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++newest.current;
    const gitlabEnabled = isInboxProviderEnabled("gitlab");
    const adoEnabled = isInboxProviderEnabled("azuredevops");
    const linearEnabled = isInboxProviderEnabled("linear");
    const activeMessaging = enabledMessagingProviders();
    const [github, gitlab, azuredevops, jira, linear, messaging] = await Promise.allSettled([
      githubStatus(),
      gitlabEnabled ? gitlabConnected() : Promise.resolve({ connected: false, url: "" }),
      adoEnabled
        ? azureDevOpsConnected()
        : Promise.resolve({ connected: false, url: "", organization: "" }),
      jiraConnected(),
      linearEnabled ? linearConnected() : Promise.resolve({ connected: false }),
      activeMessaging.length > 0 ? listMessagingAccounts() : Promise.resolve([]),
    ]);
    if (generation !== newest.current) return;
    const next: ServiceSummaries = { ...latest.current };
    const apply = <T>(
      id: string,
      result: PromiseSettledResult<T>,
      summarize: (value: T) => ServiceSummary,
    ) => {
      next[id] = result.status === "fulfilled" ? summarize(result.value) : FAILED_SUMMARY(next[id]);
    };
    apply("github", github, summarizeGithub);
    if (gitlabEnabled) apply("gitlab", gitlab, summarizeUrl);
    if (adoEnabled) apply("azuredevops", azuredevops, summarizeAzureDevOps);
    apply("jira", jira, summarizeJira);
    if (linearEnabled) apply("linear", linear, summarizeLinear);
    for (const id of messagingServices) {
      if (!activeMessaging.includes(id)) continue;
      apply(id, messaging, (all) =>
        summarizeMessaging(id, Array.isArray(all) ? (all as MessagingAccount[]) : []),
      );
    }
    latest.current = next;
    setSummaries(next);
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Read every service status on mount and re-read when a provider, an account list, experimental flags or the window changes.
  useEffect(() => {
    if (!active) return;
    const read = () => {
      refresh().catch(() => undefined);
    };
    read();
    const events = [
      LINEAR_CHANGE_EVENT,
      JIRA_CHANGE_EVENT,
      GITLAB_CHANGE_EVENT,
      AZUREDEVOPS_CHANGE_EVENT,
      MESSAGING_ACCOUNTS_CHANGE_EVENT,
      "focus",
    ];
    events.forEach((name) => window.addEventListener(name, read));
    const stopExperimental = subscribeExperimentalFeatures(read);
    return () => {
      newest.current += 1;
      events.forEach((name) => window.removeEventListener(name, read));
      stopExperimental();
    };
  }, [active, refresh]);

  return { summaries, refresh };
}

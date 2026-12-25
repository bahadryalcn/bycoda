import { invoke } from "@tauri-apps/api/core";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import { hostProjectCwd, machineProjects } from "../../automations/public/hostMachines";
import {
  accountNeedsSignIn,
  socialClient,
  type UnreadPreviewFeedback,
} from "../../social/public/waiting";
import { buildSocialWaiting, type SocialWaitingItem } from "./socialWaiting";

/** The computer Social runs on: the authority Host when one is set, otherwise this computer. */
export async function socialMachine(): Promise<RemoteMachine | undefined> {
  const [machines, authority] = await Promise.all([
    invoke<RemoteMachine[]>("remote_machines"),
    invoke<{ authorityMachineId?: string }>("social_authority_status").catch(() => null),
  ]);
  const list = Array.isArray(machines) ? machines : [];
  return (
    list.find((machine) => machine.id === authority?.authorityMachineId) ??
    list.find(isLocalSyncMachine)
  );
}

type Accounts = Parameters<typeof buildSocialWaiting>[0]["accounts"];
type SocialClient = ReturnType<typeof socialClient>;

/**
 * How long one Host's accounts snapshot is reused by the waiting poll. Sign-in expiry is still
 * judged against the clock on every poll, and an account whose expiry falls inside this window is
 * always read fresh, so renewals and expiries are not hidden by the cache.
 */
const ACCOUNTS_TTL_MS = 5 * 60_000;

/** Last good accounts snapshot per Host id: one Host never reads another Host's accounts. */
const accountsByHost = new Map<string, { at: number; accounts: Accounts }>();

/**
 * Reuse a quiet Host's accounts snapshot until expiry is near. Browser notifications need
 * current grants to resolve project visibility. An unavailable read is retried on the next poll.
 */
async function readAccounts(
  machineId: string,
  client: SocialClient,
  refreshGrants: boolean,
): Promise<Accounts | undefined> {
  const now = Date.now();
  const cached = accountsByHost.get(machineId);
  if (
    !refreshGrants &&
    cached &&
    now - cached.at < ACCOUNTS_TTL_MS &&
    !cached.accounts.some(
      (account) => account.expiresAt !== undefined && account.expiresAt <= now + ACCOUNTS_TTL_MS,
    )
  ) {
    return cached.accounts;
  }
  // The Host's page limit is 1–100 (host/social/social.ts `workspaceSnapshot`); 200 was refused
  // as "Invalid page limit" on every poll, so due sign-ins were never seen.
  const accounts = await client.sectionSnapshot({ section: "accounts", limit: 100 }).then(
    (response) => response.snapshot?.accounts,
    () => undefined,
  );
  if (!accounts) return;
  accountsByHost.set(machineId, { at: Date.now(), accounts });
  return accounts;
}

/**
 * What waits for the owner on one Host: pending project account requests and browser tasks
 * that need a person, unread answers to preview links, plus accounts whose sign-in is due. An unavailable context read leaves
 * the result unknown so the caller can retry without treating project-scoped work as public.
 */
export async function readSocialWaiting(
  machine: RemoteMachine,
): Promise<SocialWaitingItem[] | undefined> {
  const client = socialClient(machine.id);
  const [requests, humans, feedback] = await Promise.all([
    client.accountRequests.list().then(
      (result) => result.items,
      () => undefined,
    ),
    client.browser.needsHuman.list().then(
      (result) => result.items,
      () => undefined,
    ),
    // A Host without this read has no feedback to announce.
    client.request<UnreadPreviewFeedback[]>("previewLinks.unread", {}).catch(() => []),
  ]);
  if (!requests && !humans) return undefined;
  const accounts = await readAccounts(machine.id, client, !!humans?.length);
  if (!accounts) return;
  const now = Date.now();
  // Projects only name the paths of items. With no list item and no sign-in due, nothing needs them.
  const signInDue = accounts.some((account) => accountNeedsSignIn(account, now));
  if (!requests?.length && !humans?.length && !feedback.length && !signInDue) return [];
  const projects = await machineProjects(machine).catch(() => undefined);
  if (!projects) return;
  return buildSocialWaiting({
    requests: requests ?? [],
    humans: humans ?? [],
    feedback,
    accounts,
    pathOfProject: new Map(
      projects.map((project) => [project.id, hostProjectCwd(machine, project)]),
    ),
  });
}

import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Plus } from "../../../../shared/ui/icons";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { Sheet } from "../../../../shared/ui/Sheet";
import { Surface } from "../../../../shared/ui/Surface";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Button } from "../../../../shared/ui/Button";
import type { SocialAccount } from "../../model/social";
import type { SocialAccountsTarget, SocialScreenProps } from "../shell/screens";
import { AccountDetail } from "./AccountDetail";
import { AccountRow } from "./AccountRow";
import {
  accountHealth,
  accountNeedsYou,
  accountProblemText,
  matchesAccountQuery,
} from "./accountsModel";
import { ConnectAccountDialog } from "./ConnectAccountDialog";
import { EmailAccountRow } from "./EmailAccountRow";
import { useAccountsData } from "./useAccountsData";
import "./accounts.css";

/** From this many accounts on, finding one by eye is slower than typing its name. */
const SEARCH_FROM = 6;

/** The open account. A new `visit` opens it again from its start, for a new target or button. */
type OpenAccount = Pick<SocialAccountsTarget, "accountSection" | "youtubeSection"> & {
  id: string;
  visit: number;
  signIn?: boolean;
  /** The id came from another screen, so the owner is told when this computer lacks it. */
  fromTarget?: boolean;
};

/**
 * "Does each account work?" One list of social accounts and email senders: what needs the owner
 * first, then what works, then what is paused. Accounts that are not connected are set aside.
 */
export function AccountsScreen({
  client,
  machineId,
  projectId,
  shellState,
  active,
  target,
  onNavigate,
}: SocialScreenProps) {
  const wanted = target as SocialAccountsTarget | undefined;
  const data = useAccountsData({
    client,
    machineId,
    projectId,
    active,
    target: wanted?.accountId ? target : undefined,
  });
  const [open, setOpen] = useState<OpenAccount>();
  const [query, setQuery] = useState("");
  const [connecting, setConnecting] = useState(false);
  // A navigation target opens the account it names, or the Connect account dialog, once.
  const [seenTarget, setSeenTarget] = useState<unknown>();
  const openAccount = (id: string, from: Omit<OpenAccount, "id" | "visit"> = {}) =>
    setOpen((current) => ({ ...from, id, visit: (current?.visit ?? 0) + 1 }));
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (wanted?.accountId)
      openAccount(wanted.accountId, {
        accountSection: wanted.accountSection,
        youtubeSection: wanted.youtubeSection,
        fromTarget: true,
      });
    if (wanted?.connect === true) setConnecting(true);
  }

  const { snapshot } = data;
  const accounts = snapshot?.accounts ?? [];
  const emailAccounts = data.emailAccounts ?? [];
  const hostOnline = snapshot?.hostOnline ?? shellState.hostOnline;
  const disabled = !hostOnline || shellState.unreachable;
  const showSearch = accounts.length + emailAccounts.length >= SEARCH_FROM;
  const activeQuery = showSearch ? query : "";
  const projectNames = new Map(data.projects.map((project) => [project.id, project.name]));

  const rows = accounts
    .filter((account) => matchesAccountQuery(account, activeQuery))
    .map((account) => {
      const input = {
        account,
        capabilities: snapshot?.capabilities[account.id] ?? [],
        needsHuman: data.needsHumanKnown ? data.needsHumanIds.has(account.id) : undefined,
        now: data.now,
      };
      return {
        account,
        needsYou: accountNeedsYou(input),
        waiting: input.needsHuman === true,
        status: accountHealth(input).status,
        text: accountProblemText(input),
      };
    });
  const emails = emailAccounts.filter((account) => {
    const needle = activeQuery.trim().toLocaleLowerCase();
    return `${account.name} ${account.from}`.toLocaleLowerCase().includes(needle);
  });
  const setAside = rows.filter((row) => !row.account.connected && !row.needsYou);
  const listed = rows.filter((row) => row.account.connected || row.needsYou);
  const needsYou = listed.filter((row) => row.needsYou);
  const working = listed.filter((row) => !row.needsYou && !row.account.paused);
  const paused = listed.filter((row) => !row.needsYou && row.account.paused);

  const selected = accounts.find((account) => account.id === open?.id);
  const targetMissing = open?.fromTarget === true && !selected && data.snapshotCurrent;
  // One notice with one Retry: the first failure wins, a reload retries every read.
  const loadProblem =
    data.failureTitle ||
    (data.projectsError
      ? t("Could not read projects. Previous results may be out of date.")
      : "") ||
    (data.needsHumanError ? t("Could not check whether accounts need your attention.") : "") ||
    (data.emailError ? t("Could not read email accounts. Try again.") : "");
  const nothingYet =
    snapshot !== undefined &&
    !accounts.length &&
    data.emailAccounts?.length === 0 &&
    !data.emailError &&
    !data.failureTitle;

  const row = ({ account, needsYou: calls, waiting, status, text }: (typeof rows)[number]) => (
    <AccountRow
      key={account.id}
      client={client}
      account={account}
      problem={
        text && (calls || !account.connected)
          ? { text, status: account.connected ? status : "ok", waiting }
          : undefined
      }
      projectNames={namesOf(account, projectNames)}
      disabled={disabled}
      onOpen={() => openAccount(account.id)}
      onSignIn={() => openAccount(account.id, { signIn: true })}
      onChanged={data.reload}
    />
  );

  return (
    <div className="social-accounts-screen">
      {snapshot && !nothingYet ? (
        <div className="social-accounts-toolbar">
          {showSearch ? (
            <SearchInput
              appearance="field"
              containerClassName="social-accounts-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search accounts…")}
              aria-label={t("Search accounts")}
            />
          ) : null}
          <Button
            variant="primary"
            size="sm"
            className="social-accounts-connect"
            startIcon={<Plus className="icon-sm" aria-hidden />}
            disabled={shellState.unreachable}
            disabledReason={t("Could not reach this computer.")}
            onClick={() => setConnecting(true)}
          >
            {t("Connect account")}
          </Button>
        </div>
      ) : null}
      {loadProblem ? (
        <InlineError
          details={data.failureTitle ? data.errorDetails : undefined}
          retry={{ onRetry: data.reload, label: t("Try again") }}
        >
          {loadProblem}
        </InlineError>
      ) : null}
      {targetMissing ? (
        <InlineError>{t("This account is not available on the owning Host.")}</InlineError>
      ) : null}
      {!snapshot && data.loading ? (
        <Skeleton
          delay={false}
          label={t("Loading…")}
          placeholder={
            <SkeletonList leading="icon" lines={2} rows={4} trailing="control" seed={1} />
          }
        />
      ) : null}
      {nothingYet ? (
        <EmptyState
          context="page"
          className="min-h-0 flex-1"
          title={t("Connect your first account")}
          description={t("You sign in once. Posts, messages and results then come together here.")}
          action={{
            label: t("Connect account"),
            variant: "primary",
            disabled: shellState.unreachable,
            disabledReason: t("Could not reach this computer."),
            onClick: () => setConnecting(true),
          }}
        />
      ) : null}
      {listed.length || emails.length ? (
        <Surface
          as="ul"
          padding="none"
          dividers="pane"
          className="social-account-list"
          aria-label={t("Accounts")}
        >
          {needsYou.map(row)}
          {working.map(row)}
          {emails.map((account) => (
            <EmailAccountRow
              key={account.id}
              account={account}
              client={client}
              disabled={shellState.unreachable}
              onSaved={(saved) => data.updateEmailAccount(saved.id, saved)}
              onRemoved={data.updateEmailAccount}
            />
          ))}
          {paused.map(row)}
        </Surface>
      ) : null}
      {activeQuery.trim() && !rows.length && !emails.length ? (
        <EmptyState
          size="inline"
          context="list"
          kind="filtered"
          title={t("No matching accounts")}
          resetLabel={t("Clear search")}
          onReset={() => setQuery("")}
        />
      ) : null}
      {setAside.length ? (
        <Disclosure
          summary={t("Not connected")}
          count={setAside.length}
          variant="row"
          defaultOpen={!listed.length && !emailAccounts.length}
        >
          <Surface
            as="ul"
            padding="none"
            dividers="pane"
            className="social-account-list"
            aria-label={t("Not connected")}
          >
            {setAside.map(row)}
          </Surface>
        </Disclosure>
      ) : null}
      {selected && snapshot && open ? (
        <Sheet title={selected.name} size="md" onClose={() => setOpen(undefined)}>
          <AccountDetail
            key={`${selected.id}:${open.visit}`}
            client={client}
            machineId={machineId}
            account={selected}
            snapshot={snapshot}
            projects={data.projects}
            needsHuman={data.needsHumanKnown ? data.needsHumanIds.has(selected.id) : undefined}
            now={data.now}
            hostOnline={hostOnline}
            startSignIn={open.signIn}
            onChanged={data.reload}
            youtubeSection={open.youtubeSection}
            accountSection={open.accountSection}
            onNavigate={(screen, nextTarget) => {
              setOpen(undefined);
              onNavigate(screen, nextTarget);
            }}
          />
        </Sheet>
      ) : null}
      {connecting ? (
        <ConnectAccountDialog
          client={client}
          accounts={accounts}
          projects={data.projects}
          initialProjectId={projectId}
          onClose={() => setConnecting(false)}
          onChanged={data.reload}
          onSignIn={(accountId) => {
            setConnecting(false);
            openAccount(accountId, { signIn: true });
            data.reload();
          }}
          onEmailCreated={() => {
            setConnecting(false);
            data.reload();
          }}
          onNavigate={(screen, nextTarget) => {
            setConnecting(false);
            onNavigate(screen, nextTarget);
          }}
        />
      ) : null}
    </div>
  );
}

/** The names of the projects that may use an account. A project that is gone has no name to show. */
function namesOf(account: SocialAccount, names: ReadonlyMap<string, string>): string[] {
  return Object.entries(account.grants).flatMap(([id, permissions]) => {
    const name = names.get(id);
    return permissions.length && name ? [name] : [];
  });
}

import { Badge } from "../../../../shared/ui/Badge";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Plus } from "../../../../shared/ui/icons";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Sheet } from "../../../../shared/ui/Sheet";
import { EmptyHint } from "../common/EmptyHint";
import { DisabledReason, gateProps, type ActionGate } from "../common/DisabledReason";
import type {
  SocialAccountsTarget,
  SocialPublishingSection,
  SocialScreenProps,
} from "../shell/screens";
import { AccountDetail } from "./AccountDetail";
import { AccountRow } from "./AccountRow";
import { ConnectAccountDialog } from "./ConnectAccountDialog";
import { EmailAccountCard } from "./EmailAccountCard";
import { GeneralSettings } from "./GeneralSettings";
import {
  accountHealth,
  matchesAccountFilter,
  matchesAccountQuery,
  type AccountsHealthFilter,
} from "./accountsModel";
import { useAccountsData } from "./useAccountsData";
import "./accounts.css";

function accountTargetId(target: unknown): string | undefined {
  return target && typeof target === "object" && "accountId" in target
    ? typeof target.accountId === "string"
      ? target.accountId
      : undefined
    : undefined;
}

function accountTargetFilter(target: unknown): AccountsHealthFilter | undefined {
  if (!target || typeof target !== "object" || !("filter" in target)) return undefined;
  const value = (target as SocialAccountsTarget).filter;
  return value === "all" || value === "attention" || value === "connected" || value === "paused"
    ? value
    : undefined;
}

function publishingTarget(target: unknown): { section: SocialPublishingSection } | undefined {
  if (!target || typeof target !== "object" || !("publishingSection" in target)) return undefined;
  const section = (target as SocialAccountsTarget).publishingSection;
  return section === "sets" ||
    section === "signatures" ||
    section === "feeds" ||
    section === "library"
    ? { section }
    : undefined;
}

/** Accounts & Settings: the account list, per-account detail and the general settings below it. */
export function AccountsScreen({
  client,
  machineId,
  projectId,
  shellState,
  active,
  target,
  onNavigate,
}: SocialScreenProps) {
  const targetAccountId = accountTargetId(target);
  const targetFilter = accountTargetFilter(target);
  const data = useAccountsData({
    client,
    machineId,
    projectId,
    active,
    target: targetAccountId ? target : undefined,
  });
  const [selectedId, setSelectedId] = useState<string>();
  const [filter, setFilter] = useState<AccountsHealthFilter>(targetFilter ?? "all");
  const [query, setQuery] = useState("");
  // A navigation target `{ accountId, filter }` opens that account or applies that health filter once.
  const [seenTarget, setSeenTarget] = useState<unknown>();
  const [reveal, setReveal] = useState<ReturnType<typeof publishingTarget>>();
  if (target !== seenTarget) {
    setSeenTarget(target);
    setReveal(publishingTarget(target));
    if (targetAccountId) setSelectedId(targetAccountId);
    if (targetFilter) setFilter(targetFilter);
  }
  const [connectOpen, setConnectOpen] = useState(false);
  const { snapshot } = data;
  const accounts = snapshot?.accounts ?? [];
  const accountRows = accounts.map((account) => ({
    account,
    health: accountHealth({
      account,
      capabilities: snapshot?.capabilities[account.id] ?? [],
      needsHuman: data.needsHumanKnown ? data.needsHumanIds.has(account.id) : undefined,
      now: data.now,
    }),
  }));
  const attentionCount = accountRows.filter(({ health }) => health.status !== "ok").length;
  const showFilters = accounts.length > 1;
  const showSearch = accounts.length > 5;
  const activeFilter: AccountsHealthFilter = showFilters ? filter : "all";
  const activeQuery = showSearch ? query : "";
  const visibleRows = accountRows.filter(
    ({ account, health }) =>
      matchesAccountFilter(account, health, activeFilter) &&
      matchesAccountQuery(account, activeQuery),
  );
  const emailAccounts = data.emailAccounts ?? [];
  const selected = accounts.find((account) => account.id === selectedId);
  const targetMissing =
    !!targetAccountId && selectedId === targetAccountId && !selected && data.snapshotCurrent;
  const youtubeSection =
    target &&
    typeof target === "object" &&
    "youtubeSection" in target &&
    target.youtubeSection === "videos" &&
    targetAccountId === selectedId
      ? "videos"
      : undefined;
  const hostOnline = snapshot?.hostOnline ?? shellState.hostOnline;
  const accountSection =
    target &&
    typeof target === "object" &&
    "accountSection" in target &&
    target.accountSection === "posting-times" &&
    targetAccountId === selectedId
      ? "posting-times"
      : undefined;
  const connectGate: ActionGate = shellState.unreachable
    ? { disabled: true, disabledReason: t("Could not reach this computer.") }
    : { disabled: false };
  // One notice with one Retry: the first failure wins, a reload retries all three reads.
  const loadProblem =
    data.failureTitle ||
    (data.projectsError
      ? t("Could not read projects. Previous results may be out of date.")
      : "") ||
    (data.needsHumanError ? t("Could not check whether accounts need your attention.") : "") ||
    (data.emailError ? t("Could not read email accounts. Try again.") : "");

  return (
    <div className="social-accounts-screen">
      <SectionLabel
        className="social-accounts-toolbar"
        as="h3"
        count={snapshot ? accounts.length + emailAccounts.length : null}
        actions={
          <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
            {attentionCount > 0 ? (
              <Badge tone="warning" size="sm">
                {attentionCount === 1
                  ? t("{p0} needs attention", { p0: formatNumber(attentionCount) })
                  : t("{p0} need attention", { p0: formatNumber(attentionCount) })}
              </Badge>
            ) : null}
            <DisabledReason
              variant="primary"
              size="sm"
              startIcon={<Plus className="icon-sm" aria-hidden />}
              onClick={() => setConnectOpen(true)}
              {...gateProps(connectGate)}
            >
              {t("Connect account")}
            </DisabledReason>
          </div>
        }
      >
        {t("Accounts")}
      </SectionLabel>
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
      <section className="social-accounts-section" aria-label={t("Accounts")}>
        {!snapshot && data.loading ? (
          <Skeleton
            delay={false}
            label={t("Loading…")}
            placeholder={
              <SkeletonList leading="icon" lines={2} rows={3} trailing="badge" framed seed={1} />
            }
          />
        ) : null}
        {accounts.length ? (
          <>
            {showFilters ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
                <SegmentedControl
                  label={t("Filter accounts")}
                  value={activeFilter}
                  onValueChange={(value) => setFilter(value as AccountsHealthFilter)}
                  options={[
                    { value: "all", label: t("All") },
                    { value: "attention", label: t("Needs attention") },
                    { value: "connected", label: t("Connected") },
                    { value: "paused", label: t("Paused") },
                  ]}
                />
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
              </div>
            ) : null}
            {visibleRows.length ? (
              <ul className="social-account-list">
                {visibleRows.map(({ account, health }) => (
                  <AccountRow
                    key={account.id}
                    account={account}
                    selected={account.id === selectedId}
                    health={health}
                    onOpen={() => setSelectedId(account.id)}
                  />
                ))}
              </ul>
            ) : (
              <EmptyState
                size="inline"
                context="list"
                kind="filtered"
                title={t("No matching accounts")}
                onReset={() => {
                  setFilter("all");
                  setQuery("");
                }}
              />
            )}
          </>
        ) : snapshot && data.emailAccounts?.length === 0 && !data.emailError ? (
          <EmptyHint message={t("No accounts yet. Connect one to start.")} />
        ) : null}
      </section>
      {emailAccounts.length ? (
        <section className="social-accounts-section" aria-label={t("Email accounts")}>
          <SectionLabel as="h4">{t("Email accounts")}</SectionLabel>
          <ul className="social-account-list">
            {emailAccounts.map((account) => (
              <EmailAccountCard
                key={account.id}
                account={account}
                client={client}
                disabled={shellState.unreachable}
                onSaved={(saved) => data.updateEmailAccount(saved.id, saved)}
                onRemoved={data.updateEmailAccount}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {snapshot ? (
        <GeneralSettings
          client={client}
          snapshot={snapshot}
          hostOnline={hostOnline}
          projects={data.projects}
          projectId={projectId}
          reveal={reveal}
          onChanged={data.reload}
        />
      ) : null}
      {selected && snapshot ? (
        <Sheet title={selected.name} size="md" onClose={() => setSelectedId(undefined)}>
          <AccountDetail
            key={selected.id}
            client={client}
            account={selected}
            snapshot={snapshot}
            projects={data.projects}
            needsHuman={data.needsHumanKnown ? data.needsHumanIds.has(selected.id) : undefined}
            now={data.now}
            hostOnline={hostOnline}
            onChanged={data.reload}
            youtubeSection={youtubeSection}
            accountSection={accountSection}
            onNavigate={(screen, nextTarget) => {
              setSelectedId(undefined);
              onNavigate(screen, nextTarget);
            }}
          />
        </Sheet>
      ) : null}
      {connectOpen ? (
        <ConnectAccountDialog
          client={client}
          projects={data.projects}
          initialProjectId={projectId}
          onClose={() => setConnectOpen(false)}
          onCreated={(accountId) => {
            setConnectOpen(false);
            setSelectedId(accountId);
            data.reload();
          }}
          onEmailCreated={() => {
            setConnectOpen(false);
            data.reload();
          }}
        />
      ) : null}
    </div>
  );
}

import { InlineError } from "../../../../shared/ui/InlineError";
import { Plus } from "../../../../shared/ui/icons";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Sheet } from "../../../../shared/ui/Sheet";
import { EmptyHint } from "../common/EmptyHint";
import { DisabledReason, gateProps, type ActionGate } from "../common/DisabledReason";
import type { SocialScreenProps } from "../shell/screens";
import { AccountDetail } from "./AccountDetail";
import { AccountRow } from "./AccountRow";
import { ConnectAccountDialog } from "./ConnectAccountDialog";
import { EmailAccountCard } from "./EmailAccountCard";
import { GeneralSettings } from "./GeneralSettings";
import { accountHealth } from "./accountsModel";
import { useAccountsData } from "./useAccountsData";
import "./accounts.css";

function accountTargetId(target: unknown): string | undefined {
  return target && typeof target === "object" && "accountId" in target
    ? typeof target.accountId === "string"
      ? target.accountId
      : undefined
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
}: SocialScreenProps) {
  const targetAccountId = accountTargetId(target);
  const data = useAccountsData({
    client,
    machineId,
    projectId,
    active,
    target: targetAccountId ? target : undefined,
  });
  const [selectedId, setSelectedId] = useState<string>();
  // A navigation target `{ accountId }` (an approved account request) opens that account once.
  const [seenTarget, setSeenTarget] = useState<unknown>();
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (targetAccountId) setSelectedId(targetAccountId);
  }
  const [connectOpen, setConnectOpen] = useState(false);
  const { snapshot } = data;
  const accounts = snapshot?.accounts ?? [];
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
          <DisabledReason
            variant="primary"
            size="sm"
            startIcon={<Plus className="icon-sm" aria-hidden />}
            onClick={() => setConnectOpen(true)}
            {...gateProps(connectGate)}
          >
            {t("Connect account")}
          </DisabledReason>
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
          <ul className="social-account-list">
            {accounts.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                selected={account.id === selectedId}
                health={accountHealth({
                  account,
                  capabilities: snapshot?.capabilities[account.id] ?? [],
                  needsHuman: data.needsHumanKnown ? data.needsHumanIds.has(account.id) : undefined,
                  now: data.now,
                })}
                onOpen={() => setSelectedId(account.id)}
              />
            ))}
          </ul>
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
          projectId={projectId}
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

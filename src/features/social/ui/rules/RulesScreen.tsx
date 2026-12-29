import { useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Plus } from "../../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import { SubTabs } from "../../../../shared/ui/SubTabs";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { PlatformIcon } from "../common/PlatformIcon";
import type { SocialRuleKind, SocialRulesTarget, SocialScreenProps } from "../shell/screens";
import { AiPermissions } from "./AiPermissions";
import { RULE_GROUPS, ruleKindLabel, visibleRules } from "./ruleRows";
import { RulesList, type RulesFilter } from "./RulesList";
import { useRules } from "./useRules";

type View = NonNullable<SocialRulesTarget["view"]>;
type OpenForm = { kind?: SocialRuleKind; key?: string };

const KINDS: readonly SocialRuleKind[] = RULE_GROUPS.flatMap((group) => group.kinds);

function readTarget(target: unknown): SocialRulesTarget | undefined {
  return target && typeof target === "object" ? (target as SocialRulesTarget) : undefined;
}

/** A repeating post is made in the post editor, so only the other kinds open a form here. */
const formOf = (target: SocialRulesTarget | undefined): OpenForm | undefined =>
  target?.openNew ? { kind: target.kind === "repeat" ? undefined : target.kind } : undefined;

/** Rules: everything that runs by itself, and what AI may do. */
export function RulesScreen({
  client,
  machineId,
  projectId,
  projects = [],
  shellState,
  active,
  target,
  onNavigate,
  openChat,
  turnOnSending,
}: SocialScreenProps) {
  useLocale();
  const data = useRules(client, active);
  const [first] = useState(() => readTarget(target));
  const [view, setView] = useState<View>(first?.view ?? "rules");
  const [filter, setFilter] = useState<RulesFilter>({
    accountId: first?.accountId,
    kind: first?.kind,
  });
  const [openForm, setOpenForm] = useState<OpenForm | undefined>(() => formOf(first));
  const [openRuleId, setOpenRuleId] = useState(first?.ruleId);
  const [seenTarget, setSeenTarget] = useState(target);
  // A navigation is a new object: it sets the view it names once and leaves the rest to the person.
  if (target !== seenTarget) {
    setSeenTarget(target);
    const next = readTarget(target);
    if (next) {
      setView(next.view ?? "rules");
      setFilter({ accountId: next.accountId, kind: next.kind });
      setOpenForm(formOf(next));
      setOpenRuleId(next.ruleId);
    }
  }
  const blocker = useAccountWrite(t("The change was not saved. Try again."));
  const disabledReason =
    shellState.hostOnline && !shellState.unreachable
      ? undefined
      : t("Could not reach this computer.");
  const hasRules = visibleRules(data.rows, {}).length > 0;
  const accounts = [
    ...data.accounts.map(({ id, name, platform }) => ({ id, name, platform })),
    ...(view === "ai"
      ? data.emails.map(({ id, name }) => ({ id, name, platform: undefined }))
      : []),
  ];
  const usedKinds = KINDS.filter(
    (kind) => kind === filter.kind || data.rows.some((row) => row.kind === kind && !row.fixed),
  );
  const accountId = accounts.some((item) => item.id === filter.accountId)
    ? filter.accountId
    : undefined;
  const anyOn = data.rows.some((row) => row.enabled && row.kind !== "collect");

  return (
    <section className="flex min-w-0 flex-1 flex-col gap-(--space-3)" aria-label={t("Rules")}>
      <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
        <SubTabs
          id="social-rules"
          label={t("Rules")}
          value={view}
          onValueChange={setView}
          items={[
            { value: "rules", label: t("Rules") },
            { value: "ai", label: t("What AI may do") },
          ]}
        />
        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-(--space-2)">
          {accounts.length > 1 && (hasRules || view === "ai") ? (
            <Select
              fieldVariant="compact"
              label={t("Account")}
              hideLabel
              value={accountId ?? ""}
              options={[
                { value: "", label: t("All accounts") },
                ...accounts.map((account) => ({
                  value: account.id,
                  label: account.name,
                  icon: account.platform ? <PlatformIcon platform={account.platform} /> : undefined,
                })),
              ]}
              onValueChange={(next) => setFilter({ ...filter, accountId: next || undefined })}
            />
          ) : null}
          {view === "rules" && hasRules && (usedKinds.length > 1 || filter.kind) ? (
            <Select
              fieldVariant="compact"
              label={t("Kind of rule")}
              hideLabel
              value={filter.kind ?? ""}
              options={[
                { value: "", label: t("All rules") },
                ...usedKinds.map((kind) => ({ value: kind, label: ruleKindLabel(kind) })),
              ]}
              onValueChange={(next) =>
                setFilter({ ...filter, kind: (next || undefined) as SocialRuleKind | undefined })
              }
            />
          ) : null}
          {view === "rules" && hasRules ? (
            <Button
              variant="primary"
              size="sm"
              startIcon={<Plus className="icon-sm" aria-hidden />}
              disabled={!!disabledReason}
              disabledReason={disabledReason}
              onClick={() => setOpenForm({})}
            >
              {t("New rule")}
            </Button>
          ) : null}
        </div>
      </div>
      {blocker.failureTitle ? (
        <InlineError details={blocker.details}>{blocker.failureTitle}</InlineError>
      ) : null}
      {disabledReason ? null : shellState.sendingOn === false && anyOn ? (
        <InlineMessage
          tone="warning"
          live="off"
          action={
            turnOnSending
              ? {
                  label: t("Turn on sending"),
                  pending: blocker.is("sending"),
                  onClick: () =>
                    void blocker.write("sending", turnOnSending).catch(() => undefined),
                }
              : undefined
          }
        >
          {t("Sending is off, so rules only prepare.")}
        </InlineMessage>
      ) : shellState.aiStopped && anyOn ? (
        <InlineMessage
          tone="warning"
          live="off"
          action={{
            label: t("Turn on AI"),
            pending: blocker.is("ai"),
            onClick: () =>
              void blocker
                .write("ai", async () => {
                  await client.ai.resume();
                  await data.reload();
                })
                .catch(() => undefined),
          }}
        >
          {t("AI is stopped, so rules do not run.")}
        </InlineMessage>
      ) : null}
      {view === "rules" ? (
        <RulesList
          client={client}
          data={data}
          projects={projects}
          projectId={projectId}
          filter={{ accountId, kind: filter.kind }}
          disabledReason={disabledReason}
          openForm={openForm}
          openRuleId={openRuleId}
          onOpenForm={setOpenForm}
          onOpenRule={setOpenRuleId}
          onResetFilter={() => setFilter({})}
          onShowAi={(id) => {
            setView("ai");
            setFilter({ ...filter, accountId: id });
          }}
          onNavigate={onNavigate}
          openChat={openChat}
        />
      ) : (
        <AiPermissions
          client={client}
          machineId={machineId}
          data={data}
          projects={projects}
          projectId={projectId}
          accountId={accountId}
          active={active}
          disabledReason={disabledReason}
          onAccount={(id) => setFilter({ ...filter, accountId: id })}
          onConnect={() => onNavigate("accounts", { connect: true })}
        />
      )}
    </section>
  );
}

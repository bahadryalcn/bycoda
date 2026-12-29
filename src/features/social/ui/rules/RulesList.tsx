import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Surface } from "../../../../shared/ui/Surface";
import type { HostProject } from "../../../connections/public/protocol";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { FeedCheckResult } from "../../model/publishingKit";
import { allowAccess, type LeftBehind } from "../../model/ruleForms";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { ContentProgramReview } from "../content/ContentProgramReview";
import type { SocialRuleKind, SocialScreenProps } from "../shell/screens";
import { NewRuleChoice, RuleForm } from "./NewRule";
import {
  canDeleteRule,
  deleteRule,
  letSeriesSend,
  ruleAccess,
  thenReload,
  turnRuleOff,
  turnRuleOn,
} from "./ruleActions";
import {
  useRuleAccessConfirmation,
  failureText,
  leftBehindText,
  outdatedHost,
  type RuleSaveOutcome,
} from "./RuleDialog";
import { RuleReview } from "./RuleReview";
import { RuleRowItem } from "./RuleRowItem";
import {
  RULE_GROUPS,
  ruleGroupLabel,
  ruleAccountLabels,
  visibleRules,
  type RuleFix,
  type RuleRow,
} from "./ruleRows";
import { RuleSheet } from "./RuleSheet";
import type { RulesData } from "./useRules";

export type RulesFilter = { accountId?: string; kind?: SocialRuleKind };

type OpenForm = { kind?: SocialRuleKind; key?: string };

/** The rules in four groups, the detail of one rule and the forms. */
export function RulesList({
  client,
  data,
  projects,
  projectId,
  filter,
  disabledReason,
  openForm,
  openRuleId,
  onOpenForm,
  onOpenRule,
  onResetFilter,
  onShowAi,
  onNavigate,
  openChat,
}: {
  client: SocialClient;
  data: RulesData;
  projects: readonly HostProject[];
  projectId?: string;
  filter: RulesFilter;
  disabledReason?: string;
  /** The new rule choice (no kind), a new form (kind) or a saved rule's form (key). */
  openForm?: OpenForm;
  openRuleId?: string;
  onOpenForm: (form: OpenForm | undefined) => void;
  onOpenRule: (ruleId: string | undefined) => void;
  onResetFilter: () => void;
  /** Opens "What AI may do", for one account when it is named. */
  onShowAi: (accountId?: string) => void;
  onNavigate: SocialScreenProps["onNavigate"];
  openChat: SocialScreenProps["openChat"];
}) {
  const confirmation = useRuleAccessConfirmation(data.accounts, projects);
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The rule could not be changed. Try again."),
  );
  // The row the last change ran on, so its failure shows there, with what it means for the rest.
  const [changed, setChanged] = useState<{ key: string; left?: LeftBehind }>();
  const [notice, setNotice] = useState<{ text: string; details?: string; failed?: boolean }>();
  const { rows, accounts } = data;
  const shown = visibleRules(rows, { ...filter, projectId });
  const openRow = rows.find((row) => row.id === openRuleId);
  const editedRow = rows.find((row) => row.key === openForm?.key);

  const run = (row: RuleRow, work: (left: LeftBehind) => Promise<unknown>) => {
    const left: LeftBehind = {};
    setChanged({ key: row.key });
    setNotice(undefined);
    void write(row.key, async () => {
      await thenReload(() => work(left), data.reload);
      return true;
    })
      .then((done) => {
        if (!done) setChanged({ key: row.key, left });
      })
      .catch(() => undefined);
  };
  const edit = (row: RuleRow) => {
    if (row.kind === "repeat") {
      onOpenRule(row.id);
      return;
    }
    onOpenRule(undefined);
    onOpenForm({ kind: row.kind, key: row.key });
  };
  const { allows } = confirmation;
  const setOn = (row: RuleRow, on: boolean) => {
    if (!on) {
      run(row, () => turnRuleOff(client.request, row));
      return;
    }
    // Its list has no project to send for yet; the form asks which one.
    if (row.kind === "series" && !row.projectId && data.listsRead) {
      edit(row);
      return;
    }
    run(row, async (left) => {
      const review = await ruleAccess(client.request, row, accounts);
      const { access } = review;
      const title = t("Turn on {p0}?", { p0: row.name });
      if (access.length && !(await allows(access, title, t("Allow and turn on")))) return;
      await turnRuleOn(client.request, row, review, left);
    });
  };
  const check = (row: RuleRow) =>
    run(row, async () => {
      const result = await client.request<FeedCheckResult>("feeds.check", { id: row.id });
      if (!result.feed.lastError)
        setNotice({
          text: result.created
            ? t("{p0}: new drafts {p1}", { p0: row.name, p1: formatNumber(result.created) })
            : t("{p0}: no new items", { p0: row.name }),
        });
    });
  const fix = (row: RuleRow, step: RuleFix) => {
    switch (step.kind) {
      case "edit":
        edit(row);
        return;
      case "check":
        check(row);
        return;
      case "find-people":
        onNavigate("people");
        return;
      case "model":
        onOpenRule(undefined);
        onShowAi();
        return;
      case "account":
        onNavigate("accounts", { accountId: step.accountId, accountSection: "connection" });
        return;
      case "resume":
        run(row, () =>
          client.request("accounts.pause", { accountId: step.accountId, paused: false }),
        );
        return;
      case "access":
        run(row, async (left) => {
          const { access, activation } = await ruleAccess(client.request, row, accounts);
          const title = t("Allow what {p0} needs?", { p0: row.name });
          if (access.length && (await allows(access, title, t("Allow it"))))
            await allowAccess(client.request, activation, access, left);
        });
        return;
      case "access-view":
        onOpenRule(undefined);
        onShowAi(step.accountId);
        return;
      case "let-send":
        run(row, () => letSeriesSend(client.request, step.waits));
    }
  };
  const remove = (row: RuleRow) => {
    if (!canDeleteRule(row)) {
      setNotice({ failed: true, text: outdatedHost({})! });
      return;
    }
    void confirmation
      .confirm({
        title: t("Delete {p0}?", { p0: row.name }),
        message: t("It stops now. What it already sent, collected or prepared stays."),
        confirmLabel: t("Delete"),
        danger: true,
        onConfirm: async () => {
          try {
            await thenReload(() => deleteRule(client.request, row), data.reload);
          } catch (error) {
            // Only the answer was lost when the rule is gone.
            if (data.holds(row)) throw error;
          }
          onOpenRule(undefined);
        },
      })
      .catch(() => undefined);
  };
  const saved = ({ name, error, left }: RuleSaveOutcome) => {
    onOpenForm(undefined);
    setNotice(
      error === undefined
        ? undefined
        : {
            failed: true,
            text: [
              t("{p0} was saved, but it could not be turned on.", { p0: name }),
              leftBehindText(left, data),
            ]
              .filter(Boolean)
              .join(" "),
            details: presentRemoteError(error, { explicit: true }),
          },
    );
  };
  const failureOf = (row: RuleRow) =>
    changed?.key === row.key && failureTitle
      ? {
          title: failureText(failureTitle, changed.left, data),
          details,
        }
      : undefined;
  const canEdit = (row: RuleRow) => !row.fixed && row.reason?.fix?.kind !== "find-people";
  const names = (row: RuleRow) => ruleAccountLabels(data, row);

  const nothingYet = data.complete && !visibleRules(rows, {}).length;
  return (
    <>
      {data.failures.map((failure) => (
        <InlineError
          key={failure.text}
          details={failure.details}
          retry={{ onRetry: data.retry, label: t("Try again") }}
        >
          {failure.text}
        </InlineError>
      ))}
      {notice ? (
        notice.failed ? (
          <InlineError details={notice.details}>{notice.text}</InlineError>
        ) : (
          <InlineMessage tone="success">{notice.text}</InlineMessage>
        )
      ) : null}
      {data.loading && !rows.length ? (
        <Skeleton
          delay={false}
          label={t("Loading…")}
          placeholder={<SkeletonList lines={2} rows={4} trailing="control" framed seed={6} />}
        />
      ) : null}
      {nothingYet ? (
        <div className="flex flex-1 flex-col justify-center">
          {accounts.length || data.emails.length ? (
            <EmptyState
              context="page"
              title={t("Nothing runs by itself yet")}
              description={t(
                "A rule answers people, collects them, writes to them or prepares posts for you.",
              )}
              action={{
                label: t("New rule"),
                variant: "primary",
                disabled: !!disabledReason,
                disabledReason,
                onClick: () => onOpenForm({}),
              }}
              secondaryAction={
                openChat
                  ? {
                      label: t("Ask AI"),
                      onClick: () => openChat(t("Which rules would help my accounts?")),
                    }
                  : undefined
              }
            />
          ) : (
            <EmptyState
              context="page"
              title={t("Connect an account first")}
              description={t("Rules answer, collect and post through your accounts.")}
              action={{
                label: t("Connect account"),
                variant: "primary",
                onClick: () => onNavigate("accounts", { connect: true }),
              }}
            />
          )}
        </div>
      ) : null}
      {data.complete && !nothingYet && !shown.length ? (
        <EmptyState
          context="list"
          kind="filtered"
          title={t("No rules match")}
          resetLabel={t("Show all rules")}
          onReset={onResetFilter}
        />
      ) : null}
      {RULE_GROUPS.map((group) => {
        const items = shown.filter((row) => group.kinds.includes(row.kind));
        if (!items.length) return null;
        return (
          <section key={group.id} className="flex min-w-0 flex-col gap-(--space-1)">
            <SectionLabel>{ruleGroupLabel(group.id)}</SectionLabel>
            <Surface as="ul" variant="card" padding="none" dividers="card">
              {items.map((row) => (
                <RuleRowItem
                  key={row.key}
                  row={row}
                  accountNames={names(row)}
                  disabledReason={disabledReason}
                  pending={is(row.key)}
                  failure={failureOf(row)}
                  onOpen={() => onOpenRule(row.id)}
                  onSetOn={(on) => setOn(row, on)}
                  onFix={(step) => fix(row, step)}
                  onEdit={() => edit(row)}
                  onCheck={row.kind === "feed" ? () => check(row) : undefined}
                  onDelete={() => remove(row)}
                />
              ))}
            </Surface>
            {group.id === "answer" ? (
              <RuleReview
                client={client}
                rules={items.flatMap((row) => (row.kind === "reply" ? [row.rule] : []))}
                disabledReason={disabledReason}
                onChanged={data.reload}
              />
            ) : null}
          </section>
        );
      })}
      {openRow && !openForm ? (
        openRow.kind === "repeat" ? (
          <ContentProgramReview
            key={openRow.id}
            id={openRow.id}
            client={client}
            accounts={[...accounts]}
            projects={projects}
            available={!disabledReason}
            onEdit={(draft) => onNavigate("posts", { view: "calendar", draft })}
            onChange={() => void data.reload()}
            onClose={() => onOpenRule(undefined)}
          />
        ) : (
          <RuleSheet
            key={openRow.key}
            row={openRow}
            client={client}
            data={data}
            projectName={projects.find((item) => item.id === openRow.projectId)?.name}
            disabledReason={disabledReason}
            pending={is(openRow.key)}
            failure={failureOf(openRow)}
            onSetOn={(on) => setOn(openRow, on)}
            onFix={(step) => fix(openRow, step)}
            onEdit={canEdit(openRow) ? () => edit(openRow) : undefined}
            onNavigate={onNavigate}
            onClose={() => onOpenRule(undefined)}
          />
        )
      ) : null}
      {openForm && !openForm.kind ? (
        <NewRuleChoice
          openChat={openChat}
          noAccount={!accounts.length}
          onChoose={(kind) => {
            if (kind === "repeat") {
              onOpenForm(undefined);
              onNavigate("posts", { view: "calendar", openNew: true, repeat: true });
            } else onOpenForm({ kind });
          }}
          onClose={() => onOpenForm(undefined)}
        />
      ) : null}
      {openForm?.kind && data.formReady && (!openForm.key || editedRow) ? (
        <RuleForm
          key={openForm.key ?? openForm.kind}
          kind={openForm.kind}
          record={editedRow}
          client={client}
          data={data}
          projects={projects}
          projectId={projectId}
          accountId={filter.accountId}
          onBack={openForm.key ? undefined : () => onOpenForm({})}
          onNavigate={onNavigate}
          onSaved={saved}
          onClose={() => onOpenForm(undefined)}
        />
      ) : null}
      {confirmation.dialog}
    </>
  );
}

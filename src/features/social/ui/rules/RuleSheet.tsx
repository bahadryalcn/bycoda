import type { ReactNode } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Sheet } from "../../../../shared/ui/Sheet";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { Sequence } from "../../model/outreach";
import type { SocialJob, SocialRule } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import {
  channelLabel,
  listDisplayName,
  rateText,
  ruleConditionSummary,
} from "../audience/audienceModel";
import type { SocialScreenProps } from "../shell/screens";
import { ruleFixLabel } from "./RuleRowItem";
import {
  ruleAccountLabels,
  ruleKindLabel,
  senderLabel,
  type RuleFix,
  type RuleRow,
} from "./ruleRows";
import { SeriesPeopleOnHold } from "./SeriesPeopleOnHold";
import { isHeld, useSeriesPeople } from "./seriesPeople";
import type { RulesData } from "./useRules";

const RECENT_ANSWERS = 10;

/** One rule with everything it did: its switch, what holds it back, its results and settings. */
export function RuleSheet({
  row,
  client,
  data,
  projectName,
  disabledReason,
  pending,
  failure,
  onSetOn,
  onFix,
  onEdit,
  onNavigate,
  onClose,
}: {
  row: RuleRow;
  client: SocialClient;
  data: RulesData;
  projectName?: string;
  disabledReason?: string;
  pending: boolean;
  failure?: { title: string; details?: string };
  onSetOn: (on: boolean) => void;
  onFix: (fix: RuleFix) => void;
  /** Absent for a rule that can only be switched or deleted. */
  onEdit?: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
  onClose: () => void;
}) {
  const { reason, result } = row;
  const fixAction =
    reason?.fix && !disabledReason
      ? { label: ruleFixLabel(reason.fix), onClick: () => onFix(reason.fix!) }
      : undefined;
  const accounts = ruleAccountLabels(data, row);
  return (
    <Sheet
      title={row.name}
      size="sm"
      onClose={onClose}
      headerActions={
        onEdit ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={!!disabledReason}
            disabledReason={disabledReason}
            onClick={onEdit}
          >
            {t("Edit")}
          </Button>
        ) : undefined
      }
    >
      <div className="flex min-w-0 flex-col gap-(--space-4)">
        <Switch
          label={row.enabled ? t("On") : t("Off")}
          labelPosition="start"
          aria-label={row.name}
          checked={row.enabled}
          disabled={!!disabledReason || pending}
          onCheckedChange={onSetOn}
        />
        {failure ? <InlineError details={failure.details}>{failure.title}</InlineError> : null}
        {reason?.details ? (
          <InlineError live="off" details={reason.details} action={fixAction}>
            {reason.text}
          </InlineError>
        ) : reason ? (
          <InlineMessage tone="warning" live="off" action={fixAction}>
            {reason.text}
          </InlineMessage>
        ) : null}
        <DescriptionList>
          <DescriptionItem term={t("Rule")}>
            {row.sentence ?? ruleKindLabel(row.kind)}
          </DescriptionItem>
          <DescriptionItem term={t("Accounts")}>
            {accounts.length ? accounts.join(", ") : t("All accounts")}
          </DescriptionItem>
          {projectName ? (
            <DescriptionItem term={t("Project")}>{projectName}</DescriptionItem>
          ) : null}
          {row.mode ? (
            <DescriptionItem term={t("Sending (rule)")}>{row.mode}</DescriptionItem>
          ) : null}
          {result ? (
            <DescriptionItem term={t("Result")}>
              {result.text}
              {result.at ? (
                <>
                  {" "}
                  <Timestamp value={result.at} />
                </>
              ) : null}
            </DescriptionItem>
          ) : null}
          <Settings row={row} />
        </DescriptionList>
        {row.kind === "reply" ? (
          <RecentAnswers
            rule={row.rule}
            jobs={data.snapshot?.jobs ?? []}
            waiting={row.waiting}
            onOpenInbox={() => {
              onClose();
              onNavigate("inbox", { accountId: row.rule.accountId });
            }}
          />
        ) : null}
        {row.kind === "series" ? (
          <SeriesResults
            series={row.rule}
            client={client}
            data={data}
            disabledReason={disabledReason}
            onOpenPeople={() => {
              onClose();
              onNavigate("people", { listId: row.rule.listId });
            }}
          />
        ) : null}
        {row.kind === "collect" ? (
          <CollectTarget
            data={data}
            listId={row.rule.targetListId}
            onOpenPeople={() => {
              onClose();
              onNavigate("people", { listId: row.rule.targetListId });
            }}
          />
        ) : null}
      </div>
    </Sheet>
  );
}

/** The settings that matter for one kind, in the words of its form. */
function Settings({ row }: { row: RuleRow }): ReactNode {
  switch (row.kind) {
    case "reply":
      return (
        <>
          {row.rule.instructions ? (
            <DescriptionItem term={t("Instructions")}>{row.rule.instructions}</DescriptionItem>
          ) : null}
          <DescriptionItem term={t("Most answers a day")}>
            {formatNumber(row.rule.dailyLimit)}
          </DescriptionItem>
          {row.rule.stopWords.length ? (
            <DescriptionItem term={t("Stop words")}>
              {row.rule.stopWords.join(", ")}
            </DescriptionItem>
          ) : null}
        </>
      );
    case "collect": {
      const conditions = ruleConditionSummary(row.rule.filter);
      return conditions.length ? (
        <DescriptionItem term={t("Only when")}>{conditions.join(", ")}</DescriptionItem>
      ) : null;
    }
    case "series":
      return (
        <DescriptionItem term={t("Pace")}>
          {t("{p0} an hour, {p1} a day", {
            p0: formatNumber(row.rule.pacing.perHour),
            p1: formatNumber(row.rule.pacing.perDay),
          })}
        </DescriptionItem>
      );
    case "feed":
      return (
        <>
          <DescriptionItem term={t("Feed address")} truncate>
            {row.rule.url}
          </DescriptionItem>
          <DescriptionItem term={t("Drafts made")}>
            {formatNumber(row.rule.createdDrafts)}
          </DescriptionItem>
        </>
      );
    case "follow-up":
      return (
        <>
          {row.rule.action.kind === "comment" ? (
            <DescriptionItem term={t("Comment")}>{row.rule.action.text}</DescriptionItem>
          ) : null}
          <DescriptionItem term={t("Times run")}>{formatNumber(row.rule.fired)}</DescriptionItem>
        </>
      );
    case "repeat":
      return null;
  }
}

function answerState(job: Pick<SocialJob, "status">): string | undefined {
  switch (job.status) {
    case "succeeded":
      return undefined;
    case "queued":
    case "running":
      return t("Sending");
    case "review":
      return t("Waits for you");
    case "failed":
      return t("Not sent");
    case "cancelled":
      return t("Cancelled");
  }
}

function RecentAnswers({
  rule,
  jobs,
  waiting,
  onOpenInbox,
}: {
  rule: SocialRule;
  jobs: readonly SocialJob[];
  /** Absent when the Host cannot count them. */
  waiting?: number;
  onOpenInbox: () => void;
}) {
  const answers = jobs
    .filter((job) => job.ruleId === rule.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, RECENT_ANSWERS);
  return (
    <section className="flex min-w-0 flex-col gap-(--space-2)">
      <SectionLabel
        actions={
          <Button variant="ghost" size="sm" onClick={onOpenInbox}>
            {waiting ? t("Check waiting answers") : t("Open Inbox")}
          </Button>
        }
      >
        {t("Last answers")}
      </SectionLabel>
      {answers.length ? (
        <ul className="flex min-w-0 flex-col gap-(--space-2)">
          {answers.map((job) => {
            const state = answerState(job);
            return (
              <li key={job.id} className="flex min-w-0 flex-col">
                <Text as="span" size="secondary" truncate>
                  {job.payload.text}
                </Text>
                <Text as="span" size="caption" tone={job.status === "failed" ? "danger" : "muted"}>
                  {state ? `${state} · ` : null}
                  <Timestamp value={job.createdAt} size="caption" />
                </Text>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState size="inline" description={t("Nothing sent yet.")} />
      )}
    </section>
  );
}

function SeriesResults({
  series,
  client,
  data,
  disabledReason,
  onOpenPeople,
}: {
  series: Sequence;
  client: SocialClient;
  data: RulesData;
  disabledReason?: string;
  onOpenPeople: () => void;
}) {
  const stats = data.stats[series.id];
  const enrollments = useSeriesPeople(client, series.id);
  const people = enrollments.data ?? [];
  const count = (status: (typeof people)[number]["status"]) =>
    formatNumber(people.filter((item) => item.status === status).length);
  const next = people.reduce<number | undefined>(
    (at, item) =>
      item.status === "active" &&
      item.nextAt !== undefined &&
      (at === undefined || item.nextAt < at)
        ? item.nextAt
        : at,
    undefined,
  );
  return (
    <section className="flex min-w-0 flex-col gap-(--space-2)">
      <SectionLabel
        actions={
          <Button variant="ghost" size="sm" onClick={onOpenPeople}>
            {t("Open People")}
          </Button>
        }
      >
        {t("Results")}
      </SectionLabel>
      <DescriptionList>
        {stats ? (
          <>
            <DescriptionItem term={t("Sent")}>{formatNumber(stats.sent)}</DescriptionItem>
            <DescriptionItem term={t("Answered")}>
              {stats.sent
                ? `${formatNumber(stats.replied)} (${rateText(stats.replied, stats.sent)})`
                : formatNumber(stats.replied)}
            </DescriptionItem>
            <DescriptionItem term={t("Asked to stop")}>
              {formatNumber(stats.optedOut)}
            </DescriptionItem>
            <DescriptionItem term={t("Not sent")}>{formatNumber(stats.failed)}</DescriptionItem>
          </>
        ) : null}
        {enrollments.data ? (
          <>
            <DescriptionItem term={t("People still in it")}>{count("active")}</DescriptionItem>
            <DescriptionItem term={t("People who finished")}>{count("done")}</DescriptionItem>
            {next !== undefined && series.status === "active" ? (
              <DescriptionItem term={t("Next message")}>
                <Timestamp value={next} />
              </DescriptionItem>
            ) : null}
          </>
        ) : null}
      </DescriptionList>
      {enrollments.isPending ? <LoadingText>{t("Loading…")}</LoadingText> : null}
      {enrollments.isError ? (
        <InlineError
          details={presentRemoteError(enrollments.error, { explicit: true })}
          retry={{ onRetry: () => void enrollments.refetch(), pending: enrollments.isFetching }}
        >
          {t("The people in this series could not be read.")}
        </InlineError>
      ) : null}
      <SeriesPeopleOnHold
        people={people.filter(isHeld)}
        steps={series.steps}
        client={client}
        disabledReason={disabledReason}
        onChanged={data.reload}
      />
      <SectionLabel>{t("Messages")}</SectionLabel>
      <ol className="flex min-w-0 flex-col gap-(--space-2)">
        {series.steps.map((step) => (
          <li key={step.id} className="flex min-w-0 flex-col">
            <Text as="span" size="secondary" truncate>
              {step.template}
            </Text>
            <Text as="span" size="caption" tone="muted">
              {[
                channelLabel(step.channel),
                senderLabel(data, step.accountId ?? "", step.channel === "email"),
                step.delayHours
                  ? t("After {p0} hours", { p0: formatNumber(step.delayHours) })
                  : t("At once"),
              ].join(" · ")}
            </Text>
          </li>
        ))}
      </ol>
    </section>
  );
}

function CollectTarget({
  data,
  listId,
  onOpenPeople,
}: {
  data: RulesData;
  listId: string;
  onOpenPeople: () => void;
}) {
  const list = data.lists.find((item) => item.id === listId);
  if (!list) return null;
  return (
    <div>
      <Button variant="secondary" size="sm" onClick={onOpenPeople}>
        {t("Open {p0}", { p0: listDisplayName(list) })}
      </Button>
    </div>
  );
}

import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Plus } from "../../../../shared/ui/icons";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import type { SocialList } from "../../model/audience";
import type { Sequence } from "../../model/outreach";
import {
  canSendToList,
  missingAccess,
  saveSeries,
  seriesPermissions,
  seriesProject,
  type LeftBehind,
} from "../../model/ruleForms";
import { listDisplayName } from "../audience/audienceModel";
import {
  AccessNote,
  defaultProject,
  FieldPair,
  MoreOptions,
  outdatedHost,
  RuleDialog,
  ruleDraftKey,
  ruleName,
  RuleNameField,
  RuleProjectField,
  type RuleFormProps,
} from "./RuleDialog";
import {
  newSeriesStep,
  seriesSenders,
  seriesStepDraft,
  seriesStepOf,
  seriesStepProblem,
  type SeriesStepDraft,
} from "./seriesSteps";
import { useSeriesPeople } from "./seriesPeople";
import { SeriesStepFields } from "./SeriesStepFields";
import { useRuleDraft } from "./useRuleDraft";

const MAX_STEPS = 10;

type Fields = {
  listId: string;
  /** The project for a list that has none; follows the screen until the person picks one. */
  picked?: string;
  steps: SeriesStepDraft[];
  perHour: string;
  perDay: string;
  warmupDays: string;
  typedName?: string;
};

const whole = (value: string, minimum: number): number | undefined => {
  const number = value.trim() ? Number(value) : Number.NaN;
  return Number.isInteger(number) && number >= minimum ? number : undefined;
};

/** Messages that go to everyone on a list, one after another, until the person answers. */
export function SeriesForm({
  client,
  data,
  projects,
  projectId: fixedProject,
  accountId: filteredAccount,
  rule,
  onBack,
  onNavigate,
  onSaved,
  onClose,
}: RuleFormProps<Sequence>) {
  const senders = seriesSenders(data);
  // The Host sends for the list's project, so on a project's screen another project's list is not
  // a choice. A list without a project is given one when the series is turned on.
  const lists = data.lists.filter(
    (item) =>
      canSendToList(item) &&
      (!fixedProject ||
        !item.projectIds.length ||
        item.projectIds[0] === fixedProject ||
        item.id === rule?.listId),
  );
  const form = useRuleDraft(
    client,
    ruleDraftKey("series", fixedProject, rule),
    rule,
    (): Fields => ({
      listId: rule?.listId ?? lists[0]?.id ?? "",
      steps: rule
        ? rule.steps.map(seriesStepDraft)
        : [
            newSeriesStep(
              senders.find((item) => item.id === filteredAccount && !item.issue) ??
                senders.find((item) => !item.issue),
              0,
            ),
          ],
      perHour: String(rule?.pacing.perHour ?? 10),
      perDay: String(rule?.pacing.perDay ?? 50),
      warmupDays: String(rule?.pacing.warmupDays ?? 3),
      typedName: rule?.name,
    }),
  );
  const { change } = form;
  const { listId, picked, steps, perHour, perDay, warmupDays } = form.fields;
  const list = lists.find((item) => item.id === listId);
  const projectId = seriesProject(
    list,
    picked ?? defaultProject(data.accounts[0], fixedProject, projects),
  );
  const project = projects.find((item) => item.id === projectId);
  const mixed = new Set(lists.map((item) => item.projectIds[0] ?? "")).size > 1;
  const listLabel = (item: SocialList) => {
    const owner = projects.find(({ id }) => id === item.projectIds[0]);
    return mixed && owner
      ? t("{p0} ({p1})", { p0: listDisplayName(item), p1: owner.name })
      : listDisplayName(item);
  };
  const newList = !!rule && !!list && listId !== rule.listId;
  const inIt = useSeriesPeople(client, newList ? rule.id : undefined);
  // These still get messages; the others are through with the series already.
  const leaving = inIt.data?.filter((person) => person.status === "active").length;
  const pacing = {
    perHour: whole(perHour, 1),
    perDay: whole(perDay, 1),
    warmupDays: whole(warmupDays, 0),
  };
  const { name, problem } = ruleName(
    form.fields.typedName,
    list ? t("Messages to {p0}", { p0: listDisplayName(list) }) : t("Message series"),
  );
  // Unread lists and senders are unknown, not gone.
  const unread = !data.listsRead
    ? t("The lists could not be read.")
    : !data.emailsRead && steps.some((step) => step.channel === "email")
      ? t("The email accounts could not be read.")
      : undefined;
  const noList = data.listsRead && !lists.length;
  const missing = noList
    ? t("There is no list to send to yet.")
    : !list
      ? t("Choose the list of people.")
      : !projectId
        ? t("Choose a project first.")
        : (steps.map((step) => seriesStepProblem(step, senders)).find(Boolean) ??
          (Object.values(pacing).includes(undefined)
            ? t("Enter whole numbers for the pace.")
            : problem));
  const blocked =
    outdatedHost(rule) ??
    unread ??
    missing ??
    // Who stops getting it is said before it can be saved.
    (newList && inIt.isPending ? t("Counting the people in this series.") : undefined);

  const save = async (turnOn: boolean, left: LeftBehind) => {
    const { saved, turnOnError } = await saveSeries(
      form.request,
      {
        name,
        list: list!,
        projectId,
        steps: steps.map(seriesStepOf),
        pacing: pacing as Sequence["pacing"],
      },
      {
        series: rule && { ...rule, version: form.version },
        accounts: data.accounts,
        start: turnOn,
        left,
      },
    );
    return { name: saved.name, error: turnOnError };
  };

  return (
    <RuleDialog
      title={rule ? t("Edit message series") : t("Message series")}
      on={rule && rule.status === "active"}
      blocked={blocked}
      blockedAction={
        unread ? (
          <Button variant="secondary" size="sm" onClick={data.retry}>
            {t("Try again")}
          </Button>
        ) : noList ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onClose();
              onNavigate("people");
            }}
          >
            {t("Open People")}
          </Button>
        ) : undefined
      }
      draft={form.draft}
      save={save}
      data={data}
      onBack={onBack}
      onSaved={onSaved}
      onClose={onClose}
    >
      {(saving) => (
        <>
          <FieldPair>
            <Select
              label={t("Send to (list)")}
              value={listId}
              disabled={saving || noList}
              options={[
                ...(list
                  ? []
                  : [
                      {
                        value: listId,
                        label: listId && unread ? t("The saved list") : t("Choose a list"),
                      },
                    ]),
                ...lists.map((item) => ({ value: item.id, label: listLabel(item) })),
              ]}
              onValueChange={(next) => change({ listId: next })}
            />
            {list && !list.projectIds.length ? (
              <RuleProjectField
                projects={projects}
                value={projectId}
                fixed={!!fixedProject}
                disabled={saving}
                onChange={(next) => change({ picked: next })}
              />
            ) : null}
          </FieldPair>
          {newList && !inIt.isPending && leaving !== 0 ? (
            <InlineMessage tone="warning">
              {leaving === undefined
                ? t("The people in it now stop getting this series.")
                : leaving === 1
                  ? t("1 person stops getting this series.")
                  : t("{p0} people stop getting this series.", {
                      p0: formatNumber(leaving),
                    })}
            </InlineMessage>
          ) : null}
          {steps.map((step, index) => (
            <SeriesStepFields
              key={step.id}
              index={index}
              step={step}
              senders={senders}
              saving={saving}
              onChange={(next) =>
                change({ steps: steps.map((item) => (item.id === step.id ? next : item)) })
              }
              onRemove={
                steps.length > 1
                  ? () => change({ steps: steps.filter((item) => item.id !== step.id) })
                  : undefined
              }
            />
          ))}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
            <Button
              variant="secondary"
              size="sm"
              startIcon={<Plus className="icon-sm" aria-hidden />}
              disabled={saving || steps.length >= MAX_STEPS}
              disabledReason={
                steps.length >= MAX_STEPS
                  ? t("A series can have at most {p0} messages.", {
                      p0: formatNumber(MAX_STEPS),
                    })
                  : undefined
              }
              onClick={() => {
                const last = steps[steps.length - 1];
                change({
                  steps: [
                    ...steps,
                    newSeriesStep(
                      senders.find((item) => item.id === last?.accountId),
                      48,
                      last?.channel,
                    ),
                  ],
                });
              }}
            >
              {t("Add message")}
            </Button>
            <Text as="p" size="secondary" tone="muted">
              {t("The series ends for a person as soon as they answer.")}
            </Text>
          </div>
          {list ? (
            <div className="flex min-w-0 flex-col gap-(--space-1)">
              {project && projects.length > 1 ? (
                <Text as="p" size="secondary" tone="muted">
                  {t("{p0} sends this series.", { p0: project.name })}
                </Text>
              ) : null}
              <AccessNote
                access={missingAccess(data.accounts, projectId, seriesPermissions(steps))}
                accounts={data.accounts}
                projects={projects}
              />
            </div>
          ) : null}
          <MoreOptions
            value={[
              name,
              t("{p0} an hour, {p1} a day", { p0: perHour, p1: perDay }),
              t("Warm-up days: {p0}", { p0: warmupDays }),
            ].join(" · ")}
          >
            <RuleNameField
              value={name}
              disabled={saving}
              onChange={(typedName) => change({ typedName })}
            />
            <div className="grid min-w-0 grid-cols-1 gap-(--space-3) @[32rem]:grid-cols-3">
              <NumberField
                label={t("Most messages per hour")}
                min={1}
                value={perHour}
                disabled={saving}
                onChange={(event) => change({ perHour: event.target.value })}
              />
              <NumberField
                label={t("Most messages per day")}
                min={1}
                value={perDay}
                disabled={saving}
                onChange={(event) => change({ perDay: event.target.value })}
              />
              <NumberField
                label={t("Warm-up days")}
                description={t("The first days send fewer messages.")}
                min={0}
                value={warmupDays}
                disabled={saving}
                onChange={(event) => change({ warmupDays: event.target.value })}
              />
            </div>
          </MoreOptions>
        </>
      )}
    </RuleDialog>
  );
}

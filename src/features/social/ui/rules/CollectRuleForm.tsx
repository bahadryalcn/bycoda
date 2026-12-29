import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Select } from "../../../../shared/ui/Select";
import { TagInput } from "../../../../shared/ui/TagInput";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import type { CaptureRule } from "../../model/audience";
import {
  COLLECT_NEEDS,
  idleCollectReason,
  isCollectSource,
  missingAccess,
  reviewed,
  saveCollectRule,
  type CollectSource,
  type LeftBehind,
} from "../../model/ruleForms";
import { listDisplayName, sentimentLabel, uniqueTags } from "../audience/audienceModel";
import {
  AccessNote,
  defaultProject,
  FieldPair,
  firstAccount,
  MoreOptions,
  outdatedHost,
  RuleAccountField,
  RuleDialog,
  ruleDraftKey,
  ruleName,
  RuleNameField,
  RuleProjectField,
  type RuleFormProps,
} from "./RuleDialog";
import { useRuleDraft } from "./useRuleDraft";

const NEW_LIST = "";
type After = "none" | "tag" | "enroll";
type Tone = NonNullable<CaptureRule["filter"]["sentiment"]> | "";

type Fields = {
  source: CollectSource;
  accountId: string;
  /** The rule collects from this post only; empty for every post. */
  postRef?: string;
  keywords: string[];
  tone: Tone;
  listId: string;
  listName?: string;
  picked?: string;
  after: After;
  tag: string;
  seriesId: string;
  typedName?: string;
};

/** Adds the people who write to the person's accounts to a list, as they come in. */
export function CollectRuleForm({
  client,
  data,
  projects,
  projectId: fixedProject,
  accountId: filteredAccount,
  rule,
  onBack,
  onSaved,
  onClose,
}: RuleFormProps<CaptureRule>) {
  const { accounts } = data;
  const lists = data.lists.filter((list) => list.kind === "static");
  const form = useRuleDraft(
    client,
    ruleDraftKey("collect", fixedProject, rule),
    rule,
    (): Fields => ({
      source: rule && isCollectSource(rule.source.kind) ? rule.source.kind : "own_post_comments",
      accountId: rule?.source.accountId ?? firstAccount(accounts, filteredAccount),
      postRef: rule && "postRef" in rule.source ? rule.source.postRef : undefined,
      keywords: rule?.filter.keywords ?? [],
      tone: rule?.filter.sentiment ?? "",
      listId: rule?.targetListId ?? NEW_LIST,
      after: rule?.action?.kind ?? "none",
      tag: rule?.action?.kind === "tag" ? rule.action.tag : "",
      seriesId: rule?.action?.kind === "enroll" ? rule.action.sequenceId : "",
      typedName: rule?.name,
    }),
  );
  const { change } = form;
  const { source, accountId, keywords, tone, listId, picked, after, tag, seriesId } = form.fields;

  // The built-in Commenters rule already covers every account, so "All accounts" turns it on.
  const builtIn = rule ? undefined : data.collect.find((item) => item.system === "commenters");
  const everyone = source === "own_post_comments" && !accountId && !!builtIn;
  const account = accounts.find((item) => item.id === accountId);
  const projectId = picked ?? defaultProject(account, fixedProject, projects);
  const accountName = account?.name ?? "";
  const suggestedList =
    source === "own_post_comments"
      ? t("Commenters of {p0}", { p0: accountName })
      : t("People who wrote to {p0}", { p0: accountName });
  const newListName = form.fields.listName ?? suggestedList;
  const chosenList = lists.find((list) => list.id === listId);
  // Not found while the lists are unread says nothing: the saved list stays the target.
  const unknownList = !!listId && !chosenList && !data.listsRead;
  // The Host starts a series only for people on its own list, so no other series is a choice.
  const seriesOf = (target: string) => data.series.filter((item) => item.listId === target);
  const fitting = chosenList || unknownList ? seriesOf(listId) : [];
  const chosenSeries = data.series.find((item) => item.id === seriesId);
  const unknownSeries = after === "enroll" && !chosenSeries && !data.seriesRead;
  const otherList = after === "enroll" && !!chosenSeries && !fitting.includes(chosenSeries);
  const noSeries = !data.series.length
    ? data.seriesRead
      ? t("There is no message series yet.")
      : t("The message series could not be read.")
    : !chosenList && !unknownList
      ? t("A series can be added once the list exists.")
      : t("No message series writes to this list yet.");
  const chooseList = (next: string) => {
    const nextSeries = seriesOf(next);
    change({
      listId: next,
      // A series of another list would never start for the people collected here.
      ...(after !== "enroll" || nextSeries.some((item) => item.id === seriesId)
        ? {}
        : { seriesId: "", ...(nextSeries.length ? {} : { after: "none" as const }) }),
    });
  };
  const onePost = source === "own_post_comments" && !!account;
  const postRef = onePost ? form.fields.postRef?.trim() : undefined;
  const savedPost = rule && "postRef" in rule.source ? rule.source.postRef : undefined;
  const { name, problem } = ruleName(
    form.fields.typedName,
    t("Collect: {p0}", { p0: chosenList ? listDisplayName(chosenList) : newListName }),
  );
  const blocked =
    outdatedHost(rule) ??
    (everyone
      ? undefined
      : unknownList
        ? t("The lists could not be read.")
        : unknownSeries
          ? t("The message series could not be read.")
          : !account
            ? t("Choose an account.")
            : !chosenList && !newListName.trim()
              ? t("Enter a name for the list.")
              : !chosenList && !projectId
                ? t("Choose a project first.")
                : after === "tag" && !tag.trim()
                  ? t("Enter the tag to add.")
                  : after === "enroll" && (!chosenSeries || otherList)
                    ? t("Choose a message series.")
                    : problem);
  const idle = rule && idleCollectReason(rule);
  const collectsFor = chosenList ? chosenList.projectIds[0] : projectId;
  const access =
    everyone || !collectsFor
      ? []
      : missingAccess(accounts, collectsFor, new Map([[accountId, COLLECT_NEEDS]]));

  const save = async (turnOn: boolean, left: LeftBehind) => {
    if (everyone) {
      const saved = await client.request<CaptureRule>("captureRules.setEnabled", {
        id: builtIn.id,
        enabled: turnOn,
        ...reviewed(builtIn),
      });
      return { name: t("Collect everyone who comments"), saved };
    }
    try {
      const saved = await saveCollectRule(
        form.request,
        {
          name,
          account: account!,
          projectId,
          source,
          ...(postRef ? { postRef } : {}),
          keywords: uniqueTags(keywords),
          ...(tone ? { sentiment: tone } : {}),
          list: chosenList ? { id: chosenList.id } : { name: newListName },
          ...(after === "tag"
            ? { action: { kind: "tag" as const, tag: tag.trim() } }
            : after === "enroll"
              ? { action: { kind: "enroll" as const, sequenceId: seriesId } }
              : {}),
          enabled: turnOn,
        },
        rule?.id,
        { version: form.version, access, left },
      );
      return { name: saved.name };
    } catch (error) {
      // The next try fills the list this one made.
      if (left.listId) change({ listId: left.listId });
      throw error;
    }
  };

  return (
    <RuleDialog
      title={rule ? t("Edit rule") : t("Collect people")}
      on={rule?.enabled}
      blocked={blocked}
      blockedAction={
        unknownList || unknownSeries ? (
          <Button variant="secondary" size="sm" onClick={data.retry}>
            {t("Try again")}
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
          {idle === "followers" || idle === "language" ? (
            <InlineMessage tone="info">
              {t(
                "This rule has a condition that new people never meet. Saving removes that condition.",
              )}
            </InlineMessage>
          ) : null}
          <RadioGroup
            label={t("Who to collect")}
            variant="inline"
            disabled={saving}
            value={source}
            onValueChange={(next) =>
              change({
                source: next as CollectSource,
                accountId: accountId || firstAccount(accounts, filteredAccount),
              })
            }
            options={[
              { value: "own_post_comments", label: t("People who comment on my posts") },
              { value: "dm_senders", label: t("People who message me") },
            ]}
          />
          <FieldPair>
            <RuleAccountField
              accounts={accounts}
              value={accountId}
              allLabel={builtIn && source === "own_post_comments" ? t("All accounts") : undefined}
              disabled={saving}
              // A post belongs to one account.
              onChange={(next) => change({ accountId: next, postRef: undefined })}
            />
            {everyone ? null : (
              <Select
                label={t("Add them to")}
                value={chosenList || unknownList ? listId : NEW_LIST}
                disabled={saving}
                options={[
                  { value: NEW_LIST, label: t("A new list") },
                  ...(unknownList ? [{ value: listId, label: t("The saved list") }] : []),
                  ...lists.map((list) => ({ value: list.id, label: listDisplayName(list) })),
                ]}
                onValueChange={chooseList}
              />
            )}
          </FieldPair>
          {everyone ? (
            <InlineMessage tone="info">
              {t("Everyone who comments on your posts is added to the Commenters list.")}
            </InlineMessage>
          ) : (
            <>
              {chosenList || unknownList ? null : (
                <FieldPair>
                  <TextField
                    label={t("List name")}
                    value={newListName}
                    maxLength={100}
                    disabled={saving}
                    onChange={(event) => change({ listName: event.target.value })}
                  />
                  <RuleProjectField
                    projects={projects}
                    value={projectId}
                    fixed={!!fixedProject}
                    disabled={saving}
                    onChange={(next) => change({ picked: next })}
                  />
                </FieldPair>
              )}
              {onePost ? (
                <TextField
                  label={t("Post link or ID (optional)")}
                  placeholder={t("All posts")}
                  value={form.fields.postRef ?? ""}
                  maxLength={300}
                  error={
                    rule?.statusReason && postRef === savedPost
                      ? t("The post it is limited to was not found.")
                      : undefined
                  }
                  disabled={saving}
                  onChange={(event) => change({ postRef: event.target.value || undefined })}
                />
              ) : null}
              <TagInput
                label={t("Only when they write one of these (optional)")}
                value={keywords}
                onValueChange={(next) => change({ keywords: next })}
                placeholder={t("Add a word…")}
                inputProps={{ disabled: saving }}
              />
              <FieldPair>
                <Select
                  label={t("Then")}
                  value={after}
                  disabled={saving}
                  options={[
                    { value: "none", label: t("Nothing more") },
                    { value: "tag", label: t("Add a tag") },
                    {
                      value: "enroll",
                      label: t("Start a message series"),
                      disabled: !fitting.length,
                      disabledReason: noSeries,
                    },
                  ]}
                  onValueChange={(next) =>
                    change({
                      after: next as After,
                      ...(next === "enroll" ? { seriesId: fitting[0]?.id ?? "" } : {}),
                    })
                  }
                />
                {after === "tag" ? (
                  <TextField
                    label={t("Tag")}
                    value={tag}
                    maxLength={60}
                    disabled={saving}
                    onChange={(event) => change({ tag: event.target.value })}
                  />
                ) : after === "enroll" ? (
                  <Select
                    label={t("Message series")}
                    value={seriesId}
                    disabled={saving}
                    error={
                      otherList
                        ? t("It writes to another list, so nobody here gets it.")
                        : undefined
                    }
                    options={[
                      ...(chosenSeries && !otherList
                        ? []
                        : [
                            {
                              value: seriesId,
                              label: otherList
                                ? chosenSeries.name
                                : unknownSeries
                                  ? t("The saved series")
                                  : t("Choose a series"),
                              ...(otherList ? { disabled: true } : {}),
                            },
                          ]),
                      ...fitting.map((item) => ({ value: item.id, label: item.name })),
                    ]}
                    onValueChange={(next) => change({ seriesId: next })}
                  />
                ) : null}
              </FieldPair>
              {data.series.length && !chosenList && !unknownList ? (
                <Text size="caption" tone="muted">
                  {t("A series can be added once the list exists.")}
                </Text>
              ) : null}
              <AccessNote access={access} accounts={accounts} projects={projects} />
              <MoreOptions
                value={[name, tone ? t("Tone {p0}", { p0: sentimentLabel(tone) }) : undefined]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <RuleNameField
                  value={name}
                  disabled={saving}
                  onChange={(typedName) => change({ typedName })}
                />
                <Select
                  label={t("Tone")}
                  description={t("Works only while a decision model is set up.")}
                  value={tone}
                  disabled={saving}
                  options={[
                    { value: "", label: t("Any tone") },
                    { value: "positive", label: sentimentLabel("positive") },
                    { value: "neutral", label: sentimentLabel("neutral") },
                    { value: "negative", label: sentimentLabel("negative") },
                  ]}
                  onValueChange={(next) => change({ tone: next as Tone })}
                />
              </MoreOptions>
            </>
          )}
        </>
      )}
    </RuleDialog>
  );
}

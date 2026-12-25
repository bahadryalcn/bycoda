import { useEffect, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { NumberField } from "../../../../shared/ui/NumberField";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Select } from "../../../../shared/ui/Select";
import { TagInput } from "../../../../shared/ui/TagInput";
import { TextField } from "../../../../shared/ui/TextField";
import type { HostProject } from "../../../connections/public/protocol";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { CaptureRule, CaptureSource, SocialList } from "../../model/audience";
import type { Sequence } from "../../model/outreach";
import type { BoostRule } from "../../model/publishingKit";
import type { SocialAccount, SocialProjectProfile, SocialRule } from "../../model/social";
import { SOCIAL_PLATFORM_NAMES } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import {
  FIND_PEOPLE_KINDS,
  buildFindPeopleSource,
  captureSourceLabel,
  emptyFindPeopleForm,
  findPeopleNeeds,
  type CaptureSourceKind,
  type FindPeopleForm,
} from "../audience/findPeopleSource";
import { PlatformIcon } from "../common/PlatformIcon";
import { FollowUpRuleFields } from "./FollowUpRule";
import { emptyFollowUpForm, followUpInput } from "./followUpRuleModel";

type AutomationKind = "capture" | "reply" | "follow-up";
type CaptureActionChoice = "list" | "tag" | "enroll";

export type NewAutomationDialogProps = {
  client: SocialClient;
  accounts: readonly SocialAccount[];
  profiles: readonly SocialProjectProfile[];
  projectId?: string;
  projects: readonly HostProject[];
  onClose: () => void;
  onCreatedCapture: (rule: CaptureRule) => void;
  onCreatedReply: (rule: SocialRule) => void;
  onCreatedFollowUp: (rule: BoostRule) => void;
};

function uniqueClean(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
  }
  return clean;
}

/**
 * Dialog for creating a Capture rule (`captureRules.save`), a Reply rule (`automations.create`)
 * or a Follow-up rule (`boosts.save`). Every rule is created paused so the owner reviews and
 * activates them explicitly from the Automations table.
 */
export function NewAutomationDialog({
  client,
  accounts,
  profiles,
  projectId,
  projects,
  onClose,
  onCreatedCapture,
  onCreatedReply,
  onCreatedFollowUp,
}: NewAutomationDialogProps) {
  const [kind, setKind] = useState<AutomationKind>("capture");
  const [name, setName] = useState("");

  // Capture rule state.
  const [source, setSource] = useState<FindPeopleForm>(() => emptyFindPeopleForm(accounts[0]?.id));
  const [captureKeywords, setCaptureKeywords] = useState<string[]>([]);
  const [actionChoice, setActionChoice] = useState<CaptureActionChoice>("list");
  const [actionTag, setActionTag] = useState("");
  const [targetListId, setTargetListId] = useState("");
  const [sequenceId, setSequenceId] = useState("");
  const [lists, setLists] = useState<SocialList[]>([]);
  const [listsLoading, setListsLoading] = useState(true);
  const [listsError, setListsError] = useState<string>();
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [sequencesLoaded, setSequencesLoaded] = useState(false);

  // Reply rule state.
  const initialProjectId =
    (projectId && profiles.some((profile) => profile.projectId === projectId)
      ? projectId
      : profiles[0]?.projectId) ??
    projectId ??
    "";
  const [replyAccountId, setReplyAccountId] = useState(accounts[0]?.id ?? "");
  const [replyProjectId, setReplyProjectId] = useState(initialProjectId);
  const [replyTrigger, setReplyTrigger] = useState<SocialRule["trigger"]>("comment");
  const [replyMode, setReplyMode] = useState<SocialRule["mode"]>("approval");
  const [replyFactId, setReplyFactId] = useState(() => {
    const profile = profiles.find((item) => item.projectId === initialProjectId);
    return profile?.facts[0]?.id ?? "";
  });
  const [replyKeywords, setReplyKeywords] = useState<string[]>([]);
  const [replyTopics, setReplyTopics] = useState<string[]>([]);
  const [replyStopWords, setReplyStopWords] = useState<string[]>([]);
  const [replyDailyLimit, setReplyDailyLimit] = useState("10");

  const [followUp, setFollowUp] = useState(() => emptyFollowUpForm(accounts, projectId));

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads target lists from the Host once when the dialog opens; `alive` drops results after close.
  useEffect(() => {
    let alive = true;
    setListsLoading(true);
    setListsError(undefined);
    void client
      .request<{ items?: SocialList[] }>("lists.list")
      .then((result) => {
        if (!alive) return;
        const staticLists = (result?.items ?? []).filter((item) => item.kind !== "dynamic");
        setLists(staticLists);
        setTargetListId((current) => current || staticLists[0]?.id || "");
        setListsLoading(false);
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setListsError(presentRemoteError(reason, { explicit: true }));
        setListsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [client]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads outreach sequences only when the owner chooses "Enroll in sequence" so other flows never trigger extra Host RPCs.
  useEffect(() => {
    if (kind !== "capture" || actionChoice !== "enroll" || sequencesLoaded) return;
    let alive = true;
    void client
      .request<{ items?: Sequence[] }>("sequences.list")
      .then((result) => {
        if (!alive) return;
        const items = result?.items ?? [];
        setSequences(items);
        setSequencesLoaded(true);
        setSequenceId((current) => current || items[0]?.id || "");
      })
      .catch(() => {
        if (!alive) return;
        setSequencesLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [actionChoice, client, kind, sequencesLoaded]);

  const accountOptions = accounts.map((account) => ({
    value: account.id,
    label: t("{p0} ({p1})", {
      p0: account.name,
      p1: SOCIAL_PLATFORM_NAMES[account.platform],
    }),
    icon: <PlatformIcon platform={account.platform} />,
  }));

  const builtSource = buildFindPeopleSource(source);
  const sourceNeeds = findPeopleNeeds(source.kind);

  const selectedProfile = profiles.find((profile) => profile.projectId === replyProjectId);
  const availableFacts = selectedProfile?.facts ?? [];
  const selectedFact = availableFacts.find((fact) => fact.id === replyFactId) ?? availableFacts[0];

  const cleanReplyKeywords = uniqueClean(replyKeywords);
  const parsedDailyLimit = Number(replyDailyLimit);

  const captureBlocker = !name.trim()
    ? t("Enter a name for the rule.")
    : "error" in builtSource
      ? builtSource.error
      : !targetListId
        ? t("Choose the list the people are added to.")
        : actionChoice === "tag" && !actionTag.trim()
          ? t("Enter the tag to add.")
          : actionChoice === "enroll" && !sequenceId
            ? t("Choose a sequence.")
            : undefined;

  const replyBlocker = !name.trim()
    ? t("Enter a name for the rule.")
    : !replyAccountId
      ? t("Choose an account.")
      : !replyProjectId
        ? t("Choose a project first.")
        : !selectedFact
          ? t("Choose a verified fact.")
          : cleanReplyKeywords.length === 0
            ? t("Add at least one trigger keyword.")
            : !Number.isInteger(parsedDailyLimit) || parsedDailyLimit < 1 || parsedDailyLimit > 100
              ? t("Enter a daily limit between 1 and 100.")
              : undefined;

  const builtFollowUp = followUpInput(name, followUp, accounts);
  const followUpBlocker = "blocker" in builtFollowUp ? builtFollowUp.blocker : undefined;

  const blockedReason =
    kind === "capture" ? captureBlocker : kind === "reply" ? replyBlocker : followUpBlocker;

  const submit = async () => {
    if (blockedReason) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      if (kind === "capture") {
        if ("error" in builtSource) return;
        const filter: CaptureRule["filter"] = {};
        const cleanKeywords = uniqueClean(captureKeywords);
        if (cleanKeywords.length) filter.keywords = cleanKeywords;
        const action =
          actionChoice === "tag"
            ? { kind: "tag" as const, tag: actionTag.trim() }
            : actionChoice === "enroll"
              ? { kind: "enroll" as const, sequenceId }
              : undefined;
        const saved = await client.request<CaptureRule>("captureRules.save", {
          name: name.trim(),
          source: builtSource.source as CaptureSource,
          filter,
          targetListId,
          enabled: false,
          ...(action ? { action } : {}),
        });
        onCreatedCapture(saved);
        onClose();
        return;
      }

      if (kind === "follow-up") {
        if (!("input" in builtFollowUp)) return;
        onCreatedFollowUp(await client.request<BoostRule>("boosts.save", builtFollowUp.input));
        onClose();
        return;
      }

      if (!selectedFact) return;
      const topics = uniqueClean([selectedFact.topic, ...replyTopics]);
      const answers = cleanReplyKeywords.map((keyword) => ({
        keyword: keyword.toLocaleLowerCase(),
        factId: selectedFact.id,
      }));
      const saved = await client.request<SocialRule>("automations.create", {
        name: name.trim(),
        accountId: replyAccountId,
        projectId: replyProjectId,
        trigger: replyTrigger,
        mode: replyMode,
        topics,
        dailyLimit: parsedDailyLimit,
        stopWords: uniqueClean(replyStopWords),
        answers,
      });
      onCreatedReply(saved);
      onClose();
    } catch (reason) {
      setSaveError(presentRemoteError(reason, { explicit: true }));
    } finally {
      setSaving(false);
    }
  };

  const visibleReason = saveError ? undefined : blockedReason;
  const hiddenReason = saveError ? blockedReason : undefined;

  return (
    <Modal
      title={t("New automation")}
      description={t("New rules start paused. Turn them on from the list when you are ready.")}
      size="lg"
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <ModalActions
          start={saveError ? <InlineError details={saveError} /> : undefined}
          reason={visibleReason}
        >
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={Boolean(blockedReason)}
            disabledReason={hiddenReason}
            onClick={() => void submit().catch(() => undefined)}
          >
            {t("Save rule")}
          </Button>
        </ModalActions>
      }
    >
      <div className="@container flex min-w-0 flex-col gap-(--space-3)">
        <RadioGroup
          label={t("Automation type")}
          variant="inline"
          disabled={saving}
          value={kind}
          onValueChange={(next) => {
            setKind(next as AutomationKind);
            setSaveError(undefined);
          }}
          options={[
            { value: "capture", label: t("Capture rule") },
            { value: "reply", label: t("Reply rule") },
            { value: "follow-up", label: t("Follow-up rule") },
          ]}
        />

        <TextField
          label={t("Rule name")}
          value={name}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
        />

        {kind === "capture" ? (
          <>
            <FieldGroup legend={t("Source")} disabled={saving}>
              <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-2">
                <Select
                  label={t("Account")}
                  value={source.accountId}
                  disabled={saving || !accounts.length}
                  options={accountOptions}
                  onValueChange={(accountId) => setSource({ ...source, accountId })}
                />
                <Select
                  label={t("Where to look")}
                  value={source.kind}
                  disabled={saving}
                  options={FIND_PEOPLE_KINDS.map((item) => ({
                    value: item,
                    label: captureSourceLabel(item),
                  }))}
                  onValueChange={(next) =>
                    setSource({ ...source, kind: next as CaptureSourceKind })
                  }
                />
              </div>
              {sourceNeeds === "postRef" ? (
                <TextField
                  label={t("Post link or ID (optional)")}
                  value={source.postRef}
                  disabled={saving}
                  onChange={(event) => setSource({ ...source, postRef: event.target.value })}
                />
              ) : null}
              {sourceNeeds === "query" ? (
                <TextField
                  label={t("Keyword or hashtag")}
                  value={source.query}
                  disabled={saving}
                  onChange={(event) => setSource({ ...source, query: event.target.value })}
                />
              ) : null}
              {sourceNeeds === "handle" ? (
                <TextField
                  label={t("Account handle")}
                  placeholder="@name"
                  value={source.handle}
                  disabled={saving}
                  onChange={(event) => setSource({ ...source, handle: event.target.value })}
                />
              ) : null}
              <TagInput
                label={t("Keyword filter (optional)")}
                placeholder={t("Add a word")}
                value={captureKeywords}
                inputProps={{ disabled: saving }}
                onValueChange={setCaptureKeywords}
              />
            </FieldGroup>

            <FieldGroup legend={t("Action")} disabled={saving}>
              <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-2">
                <Select
                  label={t("Action")}
                  value={actionChoice}
                  disabled={saving}
                  options={[
                    { value: "list", label: t("Add to list") },
                    { value: "tag", label: t("Add tag") },
                    { value: "enroll", label: t("Enroll in sequence") },
                  ]}
                  onValueChange={(next) => setActionChoice(next as CaptureActionChoice)}
                />
                {listsLoading ? (
                  <TextField
                    label={t("Target list")}
                    value={t("Loading lists…")}
                    disabled
                    readOnly
                  />
                ) : lists.length > 0 ? (
                  <Select
                    label={t("Target list")}
                    value={targetListId}
                    disabled={saving}
                    options={[
                      { value: "", label: t("Choose a list") },
                      ...lists.map((list) => ({ value: list.id, label: list.name })),
                    ]}
                    onValueChange={setTargetListId}
                  />
                ) : null}
              </div>
              {listsError ? (
                <InlineError details={listsError}>
                  {t("Could not load lists. Try again.")}
                </InlineError>
              ) : !listsLoading && lists.length === 0 ? (
                <InlineMessage tone="warning">
                  {t("There is no list to add people to. Create a list in People first.")}
                </InlineMessage>
              ) : null}
              {actionChoice === "tag" ? (
                <TextField
                  label={t("Tag")}
                  value={actionTag}
                  disabled={saving}
                  onChange={(event) => setActionTag(event.target.value)}
                />
              ) : null}
              {actionChoice === "enroll" ? (
                <Select
                  label={t("Sequence")}
                  value={sequenceId}
                  disabled={saving || !sequences.length}
                  options={[
                    { value: "", label: t("Choose a sequence") },
                    ...sequences.map((sequence) => ({
                      value: sequence.id,
                      label: sequence.name,
                    })),
                  ]}
                  onValueChange={setSequenceId}
                />
              ) : null}
            </FieldGroup>
          </>
        ) : kind === "follow-up" ? (
          <FollowUpRuleFields
            accounts={accounts}
            projects={projects}
            form={followUp}
            disabled={saving}
            onChange={setFollowUp}
          />
        ) : (
          <>
            <FieldGroup legend={t("Reply setup")} disabled={saving}>
              <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-2">
                <Select
                  label={t("Account")}
                  value={replyAccountId}
                  disabled={saving || !accounts.length}
                  options={accountOptions}
                  onValueChange={setReplyAccountId}
                />
                {profiles.length > 1 ? (
                  <Select
                    label={t("Project")}
                    value={replyProjectId}
                    disabled={saving}
                    options={profiles.map((profile) => ({
                      value: profile.projectId,
                      label: profile.productName || profile.projectId,
                    }))}
                    onValueChange={(nextProjectId) => {
                      setReplyProjectId(nextProjectId);
                      const nextProfile = profiles.find(
                        (profile) => profile.projectId === nextProjectId,
                      );
                      setReplyFactId(nextProfile?.facts[0]?.id ?? "");
                    }}
                  />
                ) : null}
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-2">
                <Select
                  label={t("Trigger")}
                  value={replyTrigger}
                  disabled={saving}
                  options={[
                    { value: "comment", label: t("Comments") },
                    { value: "message", label: t("Messages") },
                  ]}
                  onValueChange={(next) => setReplyTrigger(next as SocialRule["trigger"])}
                />
                <Select
                  label={t("Reply mode")}
                  value={replyMode}
                  disabled={saving}
                  options={[
                    { value: "draft", label: t("Draft for review") },
                    { value: "approval", label: t("Ask me first") },
                    { value: "automatic", label: t("Automatic") },
                  ]}
                  onValueChange={(next) => setReplyMode(next as SocialRule["mode"])}
                />
              </div>
              {replyMode === "automatic" ? (
                <InlineMessage tone="info">
                  {t("Automatic rules start paused and require confirmation before turning on.")}
                </InlineMessage>
              ) : null}
            </FieldGroup>

            <FieldGroup legend={t("Matching & verified answers")} disabled={saving}>
              {availableFacts.length > 0 ? (
                <Select
                  label={t("Verified fact")}
                  value={selectedFact?.id ?? ""}
                  disabled={saving}
                  options={availableFacts.map((fact) => ({
                    value: fact.id,
                    label: `${fact.topic}: ${fact.text}`,
                  }))}
                  onValueChange={setReplyFactId}
                />
              ) : (
                <InlineMessage tone="warning">
                  {t(
                    "Add at least one verified fact to this project before creating a reply rule.",
                  )}
                </InlineMessage>
              )}
              <TagInput
                label={t("Trigger keywords")}
                placeholder={t("Add a keyword")}
                value={replyKeywords}
                inputProps={{ disabled: saving }}
                onValueChange={setReplyKeywords}
              />
              <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-2">
                <TagInput
                  label={t("Additional topics (optional)")}
                  placeholder={t("Add a topic")}
                  value={replyTopics}
                  inputProps={{ disabled: saving }}
                  onValueChange={setReplyTopics}
                />
                <NumberField
                  label={t("Daily limit")}
                  min={1}
                  max={100}
                  value={replyDailyLimit}
                  disabled={saving}
                  onChange={(event) => setReplyDailyLimit(event.target.value)}
                />
              </div>
              <TagInput
                label={t("Stop words (optional)")}
                placeholder={t("Add a stop word")}
                value={replyStopWords}
                inputProps={{ disabled: saving }}
                onValueChange={setReplyStopWords}
              />
            </FieldGroup>
          </>
        )}
      </div>
    </Modal>
  );
}

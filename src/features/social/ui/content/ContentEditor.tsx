import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useId, useRef, useState, type SetStateAction } from "react";
import { getLocale, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { ModalActions } from "../../../../shared/ui/Modal";
import { Select } from "../../../../shared/ui/Select";
import { Sheet } from "../../../../shared/ui/Sheet";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { SocialClient } from "../../model/socialClient";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialMediaEditor } from "../../model/socialMediaEditor";
import { capabilityReasonText } from "../common/capabilityText";
import type { SocialScreenProps, SocialShellState } from "../shell/screens";
import { useRuleAccessConfirmation } from "../rules/RuleDialog";
import { AdaptSuggestion, AdaptSummary, useContentAdapt } from "./ContentAdapt";
import { ContentEditorFields } from "./ContentEditorFields";
import { NoEditorAccounts } from "./EditorAccounts";
import { focusEditorField } from "./editorFocus";
import { PlatformPreviews } from "./PlatformPreviews";
import {
  mediaOf,
  repeats,
  draftName,
  setOverride,
  withUtm,
  type ContentDraft,
} from "./contentDraft";
import {
  accountLabel,
  buildDraftVariants,
  buildVariants,
  draftProblems,
  hasPostContent,
  isInstagramStory,
  publishLabel,
  isScheduledDraft,
  selectedAccounts,
  type Problem,
} from "./contentRules";
import {
  publishCampaign,
  ReviewedScheduleUnavailable,
  repeatChanged,
  repeatRevisionChanged,
  saveCampaign,
  saveRepeatProgram,
  startRepeatProgram,
  storeRepeatPost,
  type PreviewTarget,
} from "./contentPublish";
import { draftGate, publishGate } from "./contentGate";
import { repeatStart } from "./contentRepeat";
import { usePinterestBoards } from "./usePinterestBoards";
import { useTikTokCreators } from "./useTikTokCreators";
import type { HostProject } from "../../../connections/public/protocol";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import "./editor.css";

/** What happened to the draft; the screen closes the editor and clears the draft for each. */
export type EditorOutcome = "published" | "scheduled" | "draft" | "program" | "repeating";

export type ContentEditorProps = {
  client: SocialClient;
  editor: SocialMediaEditor;
  snapshot?: SocialSnapshot;
  projectId?: string;
  /** Available projects when opened from All-projects mode; renders a project selector for new posts. */
  projects?: HostProject[];
  onRefresh?: () => Promise<void>;
  onProjectChange?: (projectId: string) => void;
  shell: SocialShellState;
  draft: ContentDraft;
  onDraft: (next: SetStateAction<ContentDraft>) => void;
  /** Why this post cannot be changed (for example it is already scheduled). */
  locked?: string;
  /** Retained operation state when this project's editor was temporarily unmounted. */
  operationPending?: boolean;
  mediaPending?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onMediaBusyChange?: (busy: boolean) => void;
  /** Surfaces a failure on the screen when this editor was unmounted mid-operation (project switch). */
  operationError?: EditorFailure[];
  onOperationError?: (failure: EditorFailure[] | undefined) => void;
  /** The Host now holds this post under this identity; the screen keeps it on the draft. */
  onSaved: (identity: { campaignId: string; revision: number; projectIds: string[] }) => void;
  /** `programId` names the saved repeating post. */
  onDone: (outcome: EditorOutcome, programId?: string) => void;
  onClose: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
  /** Turns sending on for this computer; absent while it cannot be reached. */
  turnOnSending?: SocialScreenProps["turnOnSending"];
};

export type EditorFailure = { title: string; details?: string };

function describeBlocked(target: PreviewTarget, accounts: SocialAccount[]): EditorFailure {
  const account = accounts.find((item) => item.id === target.accountId);
  const name = account ? accountLabel(account) : target.accountId;
  const reason = target.contentError
    ? t("The post could not be published.")
    : target.capability
      ? capabilityReasonText(target.capability)
      : t("Not available yet");
  return {
    title: `${name}: ${reason}`,
    details: target.contentError ? redactDiagnosticText(target.contentError) : undefined,
  };
}

/** The post editor: fields, previews and one publish action. Saving runs the Host's exact-revision flow. */
export function ContentEditor(props: ContentEditorProps) {
  const {
    client,
    editor,
    snapshot,
    projectId,
    projects,
    onProjectChange,
    shell,
    draft,
    onDraft,
    locked,
    onSaved,
    onDone,
    onClose,
    onNavigate,
    operationPending,
    mediaPending,
    onBusyChange,
    onMediaBusyChange,
    operationError,
    onOperationError,
    turnOnSending,
  } = props;
  const pending = useSocialPending();
  const reasonId = useId();
  const body = useRef<HTMLDivElement>(null);
  const submitting = useRef(false);
  const uploading = useRef(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [tab, setTab] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [localError, setLocalError] = useState<EditorFailure[]>();
  const [savedOff, setSavedOff] = useState(false);
  const setFailure = onOperationError ?? setLocalError;
  const failures = onOperationError ? operationError : localError;
  const fail = (title: string, cause: unknown) =>
    setFailure([
      {
        title,
        details:
          cause instanceof Error
            ? redactDiagnosticText(presentRemoteError(cause, { explicit: true }))
            : undefined,
      },
    ]);
  const accounts = snapshot?.accounts ?? [];
  const confirmation = useRuleAccessConfirmation(accounts, projects, true);
  const selected = selectedAccounts(draft, accounts);
  const repeating = repeats(draft);
  // Removing the open account returns the editor to what all accounts share.
  const openTab = selected.some((account) => account.id === tab) ? tab : undefined;
  const creators = useTikTokCreators(client, selected, !locked);
  const boards = usePinterestBoards(client, selected, !locked);
  const now = wallClockNow();
  const problems = draftProblems({
    draft,
    projectId,
    accounts,
    snapshot,
    creator: creators,
    now,
  });
  const submissionBusy =
    !!operationPending || pending.is("content.publish") || pending.is("content.draft");
  const busy = submissionBusy || mediaBusy || !!mediaPending;
  const mediaBusyChanged = (value: boolean) => {
    uploading.current = value;
    setMediaBusy(value);
    onMediaBusyChange?.(value);
  };
  const changeDraft = (next: SetStateAction<ContentDraft>) => {
    if (!submitting.current && !locked && !submissionBusy) {
      setSavedOff(false);
      onDraft(next);
    }
  };
  const fieldsLocked =
    locked ?? (submissionBusy ? t("Wait for the current action to finish.") : undefined);
  const captioned = selected.filter((account) => !isInstagramStory(account, draft));
  const adapt = useContentAdapt({
    client,
    projectId,
    accounts: captioned.length ? captioned : selected,
    draft,
    blocked: fieldsLocked ?? (shell.aiStopped ? t("AI is stopped on this computer.") : undefined),
    onUse: (texts) =>
      changeDraft((current) =>
        texts.reduce((next, item) => setOverride(next, item.accountId, item.text), current),
      ),
  });
  const common = {
    snapshot,
    projectId,
    shell,
    locked,
    busy,
    busyReason:
      mediaBusy || mediaPending
        ? t("Uploading…")
        : pending.is("content.draft")
          ? t("Saving…")
          : undefined,
  };
  const publish = publishGate({ ...common, problems });
  const variantInput = {
    draft,
    projectId: projectId!,
    accounts,
    snapshot,
    creator: creators,
    now,
  };
  const save = draftGate({
    ...common,
    hasAccounts: draft.accountIds.length > 0,
    hasMissingAccounts: selected.length !== draft.accountIds.length,
    hasContent:
      hasPostContent(draft, selected) ||
      (!!draft.saved &&
        buildDraftVariants(variantInput).some(
          (variant) =>
            variant.text.trim() ||
            variant.media.length ||
            variant.linkedinFormat ||
            variant.reddit?.title?.trim() ||
            variant.pinterest,
        )),
  });
  // A repeating post saved turned off sends nothing, so only the sending switch may stay off.
  const saveOff = publish.sendingOff ? { disabled: false as const } : publish;
  const campaignInput = (saveAsDraft = false) => ({
    campaignId: draft.campaignId,
    revision: draft.revision,
    name: draftName(draft),
    projectIds: draft.projectIds ?? [projectId!],
    variants: buildDraftVariants({ ...variantInput, now: wallClockNow() }, saveAsDraft),
  });

  const saveDraft = () => {
    if (
      repeating ||
      save.disabled ||
      submitting.current ||
      uploading.current ||
      mediaPending ||
      operationPending
    )
      return;
    void pending
      .run("content.draft", async () => {
        submitting.current = true;
        onBusyChange?.(true);
        setFailure(undefined);
        try {
          await saveCampaign(client, campaignInput(true));
          onDone("draft");
        } catch (caught) {
          fail(t("The post could not be saved."), caught);
        } finally {
          submitting.current = false;
          onBusyChange?.(false);
        }
      })
      .catch((cause: unknown) => fail(t("The post could not be saved."), cause));
  };

  /** Publishes or schedules the post; a repeating one is saved and, unless `off`, turned on. */
  const publishNow = (off = false) => {
    if (
      (off ? saveOff : publish).disabled ||
      submitting.current ||
      uploading.current ||
      mediaPending ||
      operationPending
    )
      return;
    void pending
      .run(off ? "content.draft" : "content.publish", async () => {
        submitting.current = true;
        onBusyChange?.(true);
        setFailure(undefined);
        setSavedOff(false);
        try {
          if (repeating) {
            const variants = buildVariants({ ...variantInput, now: wallClockNow() });
            const program = await saveRepeatProgram(client, {
              projectId: projectId!,
              name: draftName(draft),
              text: draft.text.trim(),
              link: withUtm(draft.link, draft.utm) || undefined,
              accountIds: draft.accountIds,
              factIds: draft.factIds,
              media: mediaOf(draft.media),
              repeat: draft.repeat,
              startsAt: repeatStart(draft, wallClockNow()),
              language: getLocale(),
              youtube: variants.find((variant) => variant.youtube)?.youtube,
              program: draft.program,
            });
            // A later step may fail; the next try then revises this post instead of adding one.
            const saved = { id: program.id, revision: program.revision };
            onDraft((current) => ({ ...current, program: { ...current.program, ...saved } }));
            if (off) {
              await storeRepeatPost(client, saved, variants);
              onDone("program", program.id);
              return;
            }
            const activated = await startRepeatProgram(client, saved, variants, {
              confirmAccess: (access) =>
                confirmation.allows(
                  access,
                  t("Turn on {p0}?", { p0: draftName(draft) }),
                  t("Allow and turn on"),
                ),
            });
            if (activated) onDone("repeating");
            else {
              await props.onRefresh?.();
              setSavedOff(true);
            }
            return;
          }
          const result = await publishCampaign(client, campaignInput(), (campaign) =>
            onSaved({
              campaignId: campaign.id,
              revision: campaign.revision,
              projectIds: campaign.projectIds,
            }),
          );
          if (result.blocked.length) {
            setFailure(result.blocked.map((target) => describeBlocked(target, accounts)));
            return;
          }
          onDone(isScheduledDraft(draft) ? "scheduled" : "published");
        } catch (caught) {
          if (repeating && repeatChanged(caught)) {
            await props.onRefresh?.();
            setFailure([
              {
                title: repeatRevisionChanged(caught)
                  ? t(
                      "The saved post changed. Copy your edits and reopen it to review the latest version.",
                    )
                  : t("The post or its access changed. Check the accounts and try again."),
              },
            ]);
          } else if (caught instanceof ReviewedScheduleUnavailable) {
            setFailure([
              { title: t("The app and this computer's Host need to be updated together.") },
            ]);
          } else {
            fail(
              !repeating
                ? t("The post could not be published.")
                : off
                  ? t("The repeating post could not be saved.")
                  : t("The repeating post could not be turned on."),
              caught,
            );
          }
        } finally {
          submitting.current = false;
          onBusyChange?.(false);
        }
      })
      .catch((cause: unknown) => fail(t("The post could not be published."), cause));
  };

  /** Leads to the control that answers the problem: its account's tab, or what accounts share. */
  const show = (problem: Problem) => {
    if (problem.fix === "accounts" && problem.accountId) {
      onNavigate("accounts", { accountId: problem.accountId });
      return;
    }
    if (problem.field === "accounts") {
      setPicking(true);
      return;
    }
    const { accountId, field } = problem;
    const shared = field === "media" || (field === "text" && !draft.overrides[accountId ?? ""]);
    setTab(shared ? undefined : accountId);
    focusEditorField(body.current, field);
  };
  const sending = () =>
    void pending
      .run("content.sending", async () => {
        setFailure(undefined);
        await turnOnSending!();
      })
      .catch((cause: unknown) => fail(t("Sending could not be turned on."), cause));

  const { problem } = publish;
  const owner = accounts.find((account) => account.id === problem?.accountId);
  const reason = publish.disabled
    ? owner
      ? `${accountLabel(owner)}: ${publish.disabledReason}`
      : publish.disabledReason
    : undefined;
  const reasonAction = problem
    ? {
        label: problem.fix === "accounts" ? t("Open account") : t("Show"),
        onClick: () => show(problem),
      }
    : publish.sendingOff && turnOnSending
      ? {
          label: t("Turn on sending"),
          pending: pending.is("content.sending"),
          onClick: sending,
        }
      : undefined;
  const second = repeating ? saveOff : save;
  const footer = (
    <ModalActions
      start={
        reason && !busy ? (
          <InlineMessage tone="neutral" live="off" action={reasonAction}>
            <span id={reasonId}>{reason}</span>
          </InlineMessage>
        ) : undefined
      }
    >
      <Button
        variant="secondary"
        size="sm"
        loading={pending.is("content.draft")}
        disabled={second.disabled}
        aria-describedby={second.disabled && reason ? reasonId : undefined}
        onClick={repeating ? () => publishNow(true) : saveDraft}
      >
        {repeating ? t("Save turned off") : t("Save draft")}
      </Button>
      <Button
        variant="primary"
        size="sm"
        loading={pending.is("content.publish")}
        disabled={publish.disabled}
        aria-describedby={reason ? reasonId : undefined}
        onClick={() => publishNow()}
      >
        {repeating ? t("Save and turn on") : publishLabel(draft)}
      </Button>
    </ModalActions>
  );
  const close = () => {
    if (!submitting.current && !uploading.current && !busy) onClose();
  };
  const title = draft.program
    ? t("Edit repeating post")
    : draft.campaignId
      ? t("Edit post")
      : t("New post");

  if (snapshot && !accounts.length && !draft.accountIds.length)
    return (
      <Sheet title={title} size="72rem" onClose={close}>
        <NoEditorAccounts onNavigate={onNavigate} />
      </Sheet>
    );

  return (
    <Sheet title={title} size="72rem" onClose={close} footer={footer}>
      <div className="content-editor-body" ref={body}>
        {locked ? <InlineMessage tone="info">{locked}</InlineMessage> : null}
        {savedOff ? (
          <InlineMessage tone="info">
            {t("The repeating post is saved and turned off.")}
          </InlineMessage>
        ) : null}
        {/* One notice slot: a failure, or the accounts the post could not go to. */}
        {failures?.map(({ title, details }, index) => (
          <InlineError key={index} details={details}>
            {title}
          </InlineError>
        ))}
        <div className="content-editor-columns" data-single={selected.length ? undefined : ""}>
          <ContentEditorFields
            client={client}
            editor={editor}
            snapshot={snapshot}
            projectId={projectId}
            project={
              projects?.length && onProjectChange && !draft.campaignId && !draft.program ? (
                <Select
                  label={t("Project")}
                  hideLabel
                  value={projectId ?? projects[0]!.id}
                  disabled={!!locked || busy}
                  options={projects.map((project) => ({ value: project.id, label: project.name }))}
                  onValueChange={onProjectChange}
                />
              ) : undefined
            }
            draft={draft}
            onDraft={changeDraft}
            tab={openTab}
            onTab={setTab}
            picking={picking}
            onPicking={setPicking}
            locked={fieldsLocked}
            onMediaBusyChange={mediaBusyChanged}
            adapt={adapt}
            creators={creators}
            boards={boards}
            onNavigate={onNavigate}
          />
          {selected.length ? (
            <PlatformPreviews
              client={client}
              accounts={selected}
              channel={openTab}
              draft={draft}
              policies={snapshot?.policies}
              problems={problems}
              onComplete={fieldsLocked ? undefined : show}
              suggestion={(account) => (
                <AdaptSuggestion
                  adapt={adapt}
                  account={account}
                  replacesOwn={!!draft.overrides[account.id]}
                />
              )}
            >
              <AdaptSummary adapt={adapt} single={!!openTab} />
            </PlatformPreviews>
          ) : null}
        </div>
      </div>
      {confirmation.dialog}
    </Sheet>
  );
}

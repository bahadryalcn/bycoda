import { useRef, useState } from "react";
import { formatNumber, useT } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { FileField } from "../../../../shared/ui/FileField";
import { InfoTooltip } from "../../../../shared/ui/InfoPopover";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Progress } from "../../../../shared/ui/Progress";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Surface } from "../../../../shared/ui/Surface";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { DICTATION_LANGUAGES, DICTATION_PROVIDER_NAMES } from "../../../voice/public/dictation";
import { useVoiceSettings } from "../../../voice/public/settings";
import type { ClipJob, LibraryItem } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { clipSourceSizeProblem } from "../../model/socialUploadLimits";
import { probeVideo } from "../content/mediaProbe";
import { kitErrorText, useMediaLibrary } from "../content/useContentKit";
import {
  CLIP_COUNT,
  CLIP_LENGTH,
  type ClipDraft,
  clipInput,
  clipLengthFits,
  clipNumber,
  clipSpeech,
  NEW_CLIP_DRAFT,
} from "./clipsModel";

const VIDEO_TYPES = ["video/mp4", "video/webm"];

export type ClipFormState = {
  draft: ClipDraft;
  origin: "upload" | "library";
  file?: File;
  item?: LibraryItem;
  /** A finished upload is kept per Host + project, so a retry does not send the file again. */
  uploaded?: { file: File; uploadId: string };
  sending?: { percent: number; controller: AbortController };
  creating: boolean;
  problem?: string;
  customizeOpen: boolean;
};

const EMPTY_CLIP_FORM: ClipFormState = {
  draft: NEW_CLIP_DRAFT,
  origin: "upload",
  creating: false,
  customizeOpen: false,
};

export type ClipFormOrigin = { client: SocialClient; projectId?: string };

export type ClipFormsStore = {
  forms: Record<string, ClipFormState>;
  patch: (scopeKey: string, update: (current: ClipFormState) => ClipFormState) => void;
  lock: (scopeKey: string) => boolean;
  unlock: (scopeKey: string) => void;
};

export function clipFormScopeKey(client: SocialClient, projectId?: string): string {
  return `${socialQueryScope(client).join(":")}:${projectId ?? ""}`;
}

/**
 * Retains one clip form per Host and project above section switches so switching projects never
 * leaks sources or text, while visiting Media and returning keeps the in-progress form intact.
 */
export function useClipForms(): ClipFormsStore {
  const [forms, setForms] = useState<Record<string, ClipFormState>>({});
  const inFlight = useRef(new Set<string>());
  return {
    forms,
    patch: (scopeKey, update) =>
      setForms((current) => ({
        ...current,
        [scopeKey]: update(current[scopeKey] ?? EMPTY_CLIP_FORM),
      })),
    lock: (scopeKey) => {
      if (inFlight.current.has(scopeKey)) return false;
      inFlight.current.add(scopeKey);
      return true;
    },
    unlock: (scopeKey) => {
      inFlight.current.delete(scopeKey);
    },
  };
}

type Props = {
  client: SocialClient;
  projectId?: string;
  /** The jobs run on this computer's Host, not on another connected one. */
  thisComputer: boolean;
  aiStopped: boolean;
  disabledReason?: string;
  /** Shared per-(Host, project) form store held above tab switches; falls back to local state. */
  forms?: ClipFormsStore;
  onCreated: (job: ClipJob, origin: ClipFormOrigin) => void;
};

function libraryItemValidForProject(
  item: LibraryItem | undefined,
  projectId: string | undefined,
): item is LibraryItem {
  if (!item?.media.uploadId) return false;
  return !item.projectId || !projectId || item.projectId === projectId;
}

/** Chooses one long video and how to cut it, then starts the job on the Host. */
export function ClipForm({
  client,
  projectId,
  thisComputer,
  aiStopped,
  disabledReason,
  forms: externalForms,
  onCreated,
}: Props) {
  const t = useT();
  const voice = useVoiceSettings();
  const localForms = useClipForms();
  const store = externalForms ?? localForms;
  const scopeKey = clipFormScopeKey(client, projectId);
  const form = store.forms[scopeKey] ?? EMPTY_CLIP_FORM;
  const { draft, origin, file, uploaded, sending, creating, problem, customizeOpen } = form;
  const item = libraryItemValidForProject(form.item, projectId) ? form.item : undefined;

  const patchScope = (targetKey: string, patch: Partial<ClipFormState>) =>
    store.patch(targetKey, (current) => ({ ...current, ...patch }));
  const change = (patch: Partial<ClipDraft>) =>
    store.patch(scopeKey, (current) => ({ ...current, draft: { ...current.draft, ...patch } }));
  const locked = creating || !!disabledReason;
  const countProblem =
    clipNumber(draft.count, CLIP_COUNT) === undefined
      ? t("Enter a whole number between {p0} and {p1}.", { p0: CLIP_COUNT.min, p1: CLIP_COUNT.max })
      : undefined;
  const lengthProblem =
    clipNumber(draft.maxSeconds, CLIP_LENGTH) === undefined
      ? t("Enter a whole number between {p0} and {p1}.", {
          p0: CLIP_LENGTH.min,
          p1: CLIP_LENGTH.max,
        })
      : undefined;
  const chosen = origin === "upload" ? file : item;
  const blocked =
    disabledReason ?? (!chosen ? t("Choose a video first.") : (countProblem ?? lengthProblem));
  const speech = clipSpeech(voice, thisComputer);

  const shapeLabel =
    draft.aspectRatio === "9:16"
      ? t("Vertical")
      : draft.aspectRatio === "1:1"
        ? t("Square")
        : t("Wide");
  const languageLabel =
    DICTATION_LANGUAGES.find(([value]) => value === draft.language)?.[1] ?? t("Automatic");
  const optionsSummary = [
    t("{p0} clips", { p0: draft.count || formatNumber(CLIP_COUNT.min) }),
    shapeLabel,
    t("max {p0}s", { p0: draft.maxSeconds || formatNumber(CLIP_LENGTH.min) }),
    draft.captions ? t("Captions on") : t("Captions off"),
    languageLabel,
  ].join(" · ");

  const localSpeechNote = t(
    "Speech is recognized on the Host computer. The sound does not leave it.",
  );
  const aiModelNote = t("The transcript goes to your Social AI model, which picks the parts.");
  const cloudSpeechWarning =
    speech.engine !== "local"
      ? t(
          "The sound of the video is sent to {p0} to recognize the speech, because it is your dictation engine.",
          { p0: DICTATION_PROVIDER_NAMES[speech.engine] },
        )
      : undefined;
  const aiStoppedWarning = aiStopped
    ? t("Social AI is stopped, so the parts with the most speech are cut.")
    : undefined;
  const defaultRoutingInfo = [
    speech.engine === "local" ? localSpeechNote : "",
    !aiStopped ? aiModelNote : "",
  ]
    .filter(Boolean)
    .join(" ");

  const pickFile = ([next]: File[]) => {
    const invalid = VIDEO_TYPES.includes(next.type)
      ? clipSourceSizeProblem(next)
      : t("Use an MP4 or WebM video.");
    store.patch(scopeKey, (current) => ({
      ...current,
      problem: invalid,
      ...(!invalid ? { file: next } : {}),
    }));
  };

  const create = () => {
    if (!store.lock(scopeKey)) return;
    // Capture the exact origin at click time so a project or tab switch never redirects the write.
    const originKey = scopeKey;
    const originClient = client;
    const originProjectId = projectId;
    const originDraft = draft;
    const originSpeech = speech;
    const originKind = origin;
    const originFile = file;
    const originItem = item;
    const originUploaded = uploaded;
    const originChosen = originKind === "upload" ? originFile : originItem;
    patchScope(originKey, { creating: true, problem: undefined });
    void (async () => {
      try {
        if (!originChosen) return;
        let uploadId: string | undefined;
        if (originKind === "library") {
          if (!libraryItemValidForProject(originItem, originProjectId)) return;
          uploadId = originItem.media.uploadId;
        } else if (originFile) {
          if (originUploaded?.file === originFile) {
            uploadId = originUploaded.uploadId;
          } else {
            const probe = await probeVideo(originFile).catch(() => undefined);
            if (!clipLengthFits(probe?.durationSeconds))
              throw new Error(t("Choose a video between 10 seconds and 2 hours long."));
            const controller = new AbortController();
            const report = (percent: number) =>
              patchScope(originKey, { sending: { percent, controller } });
            report(0);
            const sent = await originClient
              .uploadClipSource(originFile, report, controller.signal)
              .catch((error: unknown) => {
                // The owner cancelled: the file stays chosen, and there is nothing to report.
                if (controller.signal.aborted) return undefined;
                throw error;
              })
              .finally(() => patchScope(originKey, { sending: undefined }));
            if (sent) {
              patchScope(originKey, { uploaded: { file: originFile, uploadId: sent.uploadId } });
              uploadId = sent.uploadId;
            }
          }
        }
        if (!uploadId) return;
        const input = clipInput(
          originDraft,
          { name: originChosen.name, uploadId },
          originSpeech,
          originProjectId,
        );
        if (!input) return;
        const job = await originClient.request<ClipJob>("clips.create", input);
        onCreated(job, { client: originClient, projectId: originProjectId });
        patchScope(originKey, { file: undefined, item: undefined, uploaded: undefined });
      } catch (error: unknown) {
        patchScope(originKey, { problem: kitErrorText(error) });
      } finally {
        store.unlock(originKey);
        patchScope(originKey, { creating: false });
      }
    })();
  };

  return (
    <Surface variant="card" frame="card" radius="card" padding="md">
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
          <div className="flex min-w-0 items-center gap-(--space-2)">
            <SegmentedControl
              label={t("Source")}
              value={origin}
              disabled={locked}
              options={[
                { value: "upload", label: t("Upload") },
                { value: "library", label: t("Library") },
              ]}
              onValueChange={(next) => {
                patchScope(scopeKey, {
                  origin: next as "upload" | "library",
                  problem: undefined,
                });
              }}
            />
            {defaultRoutingInfo ? <InfoTooltip>{defaultRoutingInfo}</InfoTooltip> : null}
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={creating}
            disabled={!!blocked}
            disabledReason={blocked}
            onClick={create}
          >
            {t("Create clips")}
          </Button>
        </div>

        <div className="flex min-w-0 flex-col gap-(--space-2)">
          {origin === "upload" ? (
            <FileField
              label={t("Video")}
              hideLabel
              disabled={locked}
              accept={VIDEO_TYPES.join(",")}
              hint={file?.name ?? t("MP4 or WebM up to 4 GiB, from 10 seconds to 2 hours.")}
              onFiles={pickFile}
            />
          ) : (
            <LibraryVideoSelect
              client={client}
              projectId={projectId}
              disabled={locked}
              value={item}
              onChange={(next) => patchScope(scopeKey, { item: next })}
            />
          )}
          {sending ? (
            <div className="flex min-w-0 items-center gap-(--space-2)">
              <Progress
                compact
                className="min-w-0 flex-1"
                label={t("Uploading…")}
                value={sending.percent}
              />
              <Button variant="ghost" size="sm" onClick={() => sending.controller.abort()}>
                {t("Cancel upload")}
              </Button>
            </div>
          ) : null}
          {problem ? <InlineError>{problem}</InlineError> : null}
          {cloudSpeechWarning ? (
            <InlineMessage tone="warning" live="off">
              {cloudSpeechWarning}
            </InlineMessage>
          ) : null}
          {aiStoppedWarning ? (
            <InlineMessage tone="warning" live="off">
              {aiStoppedWarning}
            </InlineMessage>
          ) : null}
        </div>

        <Disclosure
          variant="compact"
          open={customizeOpen}
          onOpenChange={(open) => patchScope(scopeKey, { customizeOpen: open })}
          summary={
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-(--space-2)">
              <span>{t("Customize")}</span>
              <Text as="span" size="caption" tone="muted">
                {optionsSummary}
              </Text>
            </span>
          }
        >
          <div className="flex min-w-0 flex-col gap-(--space-3) pt-(--space-2)">
            <div className="grid grid-cols-1 gap-(--space-3) sm:grid-cols-3">
              <NumberField
                label={t("Number of clips")}
                min={CLIP_COUNT.min}
                max={CLIP_COUNT.max}
                value={draft.count}
                error={countProblem}
                disabled={locked}
                onChange={(event) => change({ count: event.target.value })}
              />
              <NumberField
                label={t("Longest clip (seconds)")}
                min={CLIP_LENGTH.min}
                max={CLIP_LENGTH.max}
                step={5}
                value={draft.maxSeconds}
                error={lengthProblem}
                disabled={locked}
                onChange={(event) => change({ maxSeconds: event.target.value })}
              />
              <SearchableSelect
                label={t("Spoken language")}
                value={draft.language}
                disabled={locked}
                options={[
                  { value: "", label: t("Automatic"), pinned: true },
                  ...DICTATION_LANGUAGES.map(([value, label]) => ({ value, label })),
                ]}
                onChange={(language) => change({ language })}
              />
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-3)">
              <SegmentedControl
                label={t("Shape")}
                value={draft.aspectRatio}
                disabled={locked}
                options={[
                  { value: "9:16", label: t("Vertical") },
                  { value: "1:1", label: t("Square") },
                  { value: "16:9", label: t("Wide") },
                ]}
                onValueChange={(aspectRatio) =>
                  change({ aspectRatio: aspectRatio as ClipDraft["aspectRatio"] })
                }
              />
              <Switch
                label={t("Captions")}
                description={t("Written into the picture.")}
                labelPosition="start"
                checked={draft.captions}
                disabled={locked}
                onCheckedChange={(captions) => change({ captions })}
              />
            </div>
            <TextareaField
              label={t("Instructions (optional)")}
              minRows={2}
              maxRows={6}
              autosize
              maxLength={2_000}
              disabled={locked}
              placeholder={t("For example: prefer the parts about pricing.")}
              value={draft.instructions}
              onChange={(event) => change({ instructions: event.target.value })}
            />
          </div>
        </Disclosure>
      </div>
    </Surface>
  );
}

/** Videos stored on the Host. A library item that is only a web address cannot be cut. */
function LibraryVideoSelect({
  client,
  projectId,
  disabled,
  value,
  onChange,
}: {
  client: SocialClient;
  projectId?: string;
  disabled?: boolean;
  value?: LibraryItem;
  onChange: (item: LibraryItem | undefined) => void;
}) {
  const t = useT();
  const library = useMediaLibrary(client, { projectId, kind: "video", query: "" });
  const items = (library.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (item) => item.media.uploadId,
  );
  return (
    <SearchableSelect
      label={t("Video")}
      hideLabel
      disabled={disabled}
      placeholder={t("Choose a video")}
      noOptionsLabel={t("The library has no videos stored on this Host.")}
      value={value?.id ?? ""}
      loading={library.isFetching}
      error={library.error ? kitErrorText(library.error) : undefined}
      onRetry={() => void library.refetch().catch(() => undefined)}
      options={items.map((item) => ({
        value: item.id,
        label: item.name,
        disabled: !clipLengthFits(item.durationSeconds),
        disabledReason: t("Choose a video between 10 seconds and 2 hours long."),
      }))}
      footer={
        library.hasNextPage ? (
          <Button
            variant="ghost"
            size="sm"
            loading={library.isFetchingNextPage}
            onClick={() => void library.fetchNextPage().catch(() => undefined)}
          >
            {t("Load more")}
          </Button>
        ) : undefined
      }
      onChange={(id) => onChange(items.find((item) => item.id === id))}
    />
  );
}

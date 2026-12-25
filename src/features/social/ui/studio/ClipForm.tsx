import { useState } from "react";
import { useT } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { FileField } from "../../../../shared/ui/FileField";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Progress } from "../../../../shared/ui/Progress";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { Group, Row, Segmented, SettingsFeedback, Toggle } from "../../../../shared/ui/settings";
import { DICTATION_LANGUAGES, DICTATION_PROVIDER_NAMES } from "../../../voice/public/dictation";
import { useVoiceSettings } from "../../../voice/public/settings";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { ClipJob, LibraryItem } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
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

type Props = {
  client: SocialClient;
  projectId?: string;
  /** The jobs run on this computer's Host, not on another connected one. */
  thisComputer: boolean;
  aiStopped: boolean;
  onCreated: (job: ClipJob) => void;
};

/** Chooses one long video and how to cut it, then starts the job on the Host. */
export function ClipForm({ client, projectId, thisComputer, aiStopped, onCreated }: Props) {
  const t = useT();
  const voice = useVoiceSettings();
  const pending = useSocialPending();
  const [draft, setDraft] = useState<ClipDraft>(NEW_CLIP_DRAFT);
  const [origin, setOrigin] = useState<"upload" | "library">("upload");
  const [file, setFile] = useState<File>();
  const [item, setItem] = useState<LibraryItem>();
  /** A finished upload is kept, so a second attempt does not send the file again. */
  const [uploaded, setUploaded] = useState<{ file: File; uploadId: string }>();
  const [sending, setSending] = useState<{ percent: number; controller: AbortController }>();
  const [problem, setProblem] = useState<string>();

  const change = (patch: Partial<ClipDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const creating = pending.is("create");
  const lock = {
    disabled: creating,
    disabledReason: creating ? t("Wait until the job has started.") : undefined,
  };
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
  const blocked = !chosen ? t("Choose a video first.") : (countProblem ?? lengthProblem);
  const speech = clipSpeech(voice, thisComputer);

  const pickFile = ([next]: File[]) => {
    const invalid = VIDEO_TYPES.includes(next.type)
      ? clipSourceSizeProblem(next)
      : t("Use an MP4 or WebM video.");
    setProblem(invalid);
    if (!invalid) setFile(next);
  };

  const upload = async (video: File) => {
    if (uploaded?.file === video) return uploaded.uploadId;
    const probe = await probeVideo(video).catch(() => undefined);
    if (!clipLengthFits(probe?.durationSeconds))
      throw new Error(t("Choose a video between 10 seconds and 2 hours long."));
    const controller = new AbortController();
    const report = (percent: number) => setSending({ percent, controller });
    report(0);
    const sent = await client
      .uploadClipSource(video, report, controller.signal)
      .catch((error: unknown) => {
        // The owner cancelled: the file stays chosen, and there is nothing to report.
        if (controller.signal.aborted) return undefined;
        throw error;
      })
      .finally(() => setSending(undefined));
    if (sent) setUploaded({ file: video, uploadId: sent.uploadId });
    return sent?.uploadId;
  };

  const create = () =>
    void pending
      .run("create", async () => {
        setProblem(undefined);
        const uploadId =
          origin === "library" ? item?.media.uploadId : file ? await upload(file) : undefined;
        if (!uploadId || !chosen) return;
        const input = clipInput(draft, { name: chosen.name, uploadId }, speech, projectId);
        if (!input) return;
        onCreated(await client.request<ClipJob>("clips.create", input));
        setFile(undefined);
        setItem(undefined);
        setUploaded(undefined);
      })
      .catch((error: unknown) => setProblem(kitErrorText(error)));

  return (
    <Group
      title={t("Clips")}
      layout="full"
      descriptionVisible
      description={t("Cuts the best parts of a long video into short clips for your library.")}
      feedback={
        problem ? (
          <SettingsFeedback state="error">{problem}</SettingsFeedback>
        ) : sending ? (
          <div className="flex min-w-0 items-center gap-2">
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
        ) : undefined
      }
    >
      <Row label={t("Source")} {...lock}>
        <Segmented
          label={t("Source")}
          value={origin}
          options={[
            { value: "upload", label: t("Upload") },
            { value: "library", label: t("Library") },
          ]}
          onChange={(next) => {
            setOrigin(next);
            setProblem(undefined);
          }}
        />
      </Row>
      {origin === "upload" ? (
        <Row label={t("Video")} stacked {...lock}>
          <FileField
            label={t("Video")}
            hideLabel
            accept={VIDEO_TYPES.join(",")}
            hint={file?.name ?? t("MP4 or WebM up to 4 GiB, from 10 seconds to 2 hours.")}
            onFiles={pickFile}
          />
        </Row>
      ) : (
        <Row
          label={t("Video")}
          descriptionVisible
          description={t("From 10 seconds to 2 hours, up to 4 GiB.")}
          controlWidth="wide"
          {...lock}
        >
          <LibraryVideoSelect
            client={client}
            projectId={projectId}
            value={item}
            onChange={setItem}
          />
        </Row>
      )}
      <Row label={t("Number of clips")} {...lock}>
        <NumberField
          label={t("Number of clips")}
          hideLabel
          min={CLIP_COUNT.min}
          max={CLIP_COUNT.max}
          value={draft.count}
          error={countProblem}
          onChange={(event) => change({ count: event.target.value })}
        />
      </Row>
      <Row label={t("Longest clip (seconds)")} {...lock}>
        <NumberField
          label={t("Longest clip (seconds)")}
          hideLabel
          min={CLIP_LENGTH.min}
          max={CLIP_LENGTH.max}
          step={5}
          value={draft.maxSeconds}
          error={lengthProblem}
          onChange={(event) => change({ maxSeconds: event.target.value })}
        />
      </Row>
      <Row label={t("Shape")} {...lock}>
        <Segmented
          label={t("Shape")}
          value={draft.aspectRatio}
          options={[
            { value: "9:16", label: t("Vertical") },
            { value: "1:1", label: t("Square") },
            { value: "16:9", label: t("Wide") },
          ]}
          onChange={(aspectRatio) => change({ aspectRatio })}
        />
      </Row>
      <Row
        label={t("Captions")}
        descriptionVisible
        description={t("Written into the picture.")}
        {...lock}
      >
        <Toggle
          label={t("Captions")}
          on={draft.captions}
          onChange={(captions) => change({ captions })}
        />
      </Row>
      <Row label={t("Spoken language")} {...lock}>
        <SearchableSelect
          label={t("Spoken language")}
          hideLabel
          value={draft.language}
          options={[
            { value: "", label: t("Automatic"), pinned: true },
            ...DICTATION_LANGUAGES.map(([value, label]) => ({ value, label })),
          ]}
          onChange={(language) => change({ language })}
        />
      </Row>
      <Row label={t("Instructions (optional)")} stacked {...lock}>
        <TextareaField
          label={t("Instructions (optional)")}
          hideLabel
          minRows={2}
          maxRows={6}
          autosize
          maxLength={2_000}
          placeholder={t("For example: prefer the parts about pricing.")}
          value={draft.instructions}
          onChange={(event) => change({ instructions: event.target.value })}
        />
      </Row>
      <Row
        label={chosen?.name ?? t("No video chosen")}
        feedback={
          <div className="flex min-w-0 flex-col gap-(--space-1)">
            <InlineMessage tone="neutral" live="off">
              {speech.engine === "local"
                ? t("Speech is recognized on the Host computer. The sound does not leave it.")
                : t(
                    "The sound of the video is sent to {p0} to recognize the speech, because it is your dictation engine.",
                    { p0: DICTATION_PROVIDER_NAMES[speech.engine] },
                  )}
            </InlineMessage>
            <InlineMessage tone="neutral" live="off">
              {aiStopped
                ? t("Social AI is stopped, so the parts with the most speech are cut.")
                : t("The transcript goes to your Social AI model, which picks the parts.")}
            </InlineMessage>
          </div>
        }
      >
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
      </Row>
    </Group>
  );
}

/** Videos stored on the Host. A library item that is only a web address cannot be cut. */
function LibraryVideoSelect({
  client,
  projectId,
  value,
  onChange,
}: {
  client: SocialClient;
  projectId?: string;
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

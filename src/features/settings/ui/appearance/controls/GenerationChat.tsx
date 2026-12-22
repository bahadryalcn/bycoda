import { convertFileSrc } from "@tauri-apps/api/core";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { useColorScheme } from "../../../../../shared/hooks/useColorScheme";
import { t } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { Dices, ImagePlus, Play, WandSparkles, X } from "../../../../../shared/ui/icons";
import { scrollAreaAttributes } from "../../../../../shared/ui/ScrollArea";
import { Skeleton, SkeletonBar } from "../../../../../shared/ui/Skeleton";
import { Surface, surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { setStudioKind, type StudioKind } from "../../../model/aiStudio";
import { resolveColorScheme } from "../../../model/appearance";
import { libraryImageSrc } from "../../../model/backgroundLibrary";
import { randomThemePrompt, themePromptParts } from "../../../model/themePromptIdeas";
import type { ThemeBackgroundMode } from "../../../model/themeSuggestionFields";
import { suggestionSwatches } from "../../../model/themeSuggestions";
import {
  dismissAppearanceJob,
  isActiveJob,
  retryAppearanceJob,
  useAppearanceJobs,
  type AppearanceJobView,
} from "../../../runtime/appearanceJobs";
import { useDraftSlot } from "../../../runtime/designDrafts";
import {
  forgetTurn,
  showLook,
  turnIdOfLook,
  useLooks,
  useThemeTurns,
  type LookImage,
  type ThemeTurn,
} from "../../../runtime/themeTurns";
import { AppearanceCard } from "./AppearanceCard";
import { GenerationComposer, kindExample } from "./GenerationComposer";
import { GenerationStatus, generationRunningLabel } from "./GenerationStatus";
import { LookArt } from "./LookArt";
import { DEFAULT_THEME_BACKGROUND_MODE, useGeneratorState } from "./themeGeneratorSession";
import { shuffleLooks, type Generation } from "./useGeneration";

/** One message of the owner and its answer. */
type Turn = {
  id: string;
  at: number;
  message: string;
  kind: StudioKind;
  job?: AppearanceJobView;
  looks?: ThemeTurn;
};

const lookOf = (job: AppearanceJobView) => job.look?.index ?? job.refineOf?.index;

function kindLabel(kind: StudioKind) {
  switch (kind) {
    case "themes":
      return t("Theme");
    case "image":
      return t("Image");
    case "scene":
      return t("Live scene");
    case "motion":
      return t("Motion preset");
  }
}

function kindIcon(kind: StudioKind) {
  if (kind === "image") return <ImagePlus />;
  return kind === "scene" ? <Play /> : <WandSparkles />;
}

function examples(kind: StudioKind): string[] {
  if (kind === "themes") return [0, 1, 2].map(() => randomThemePrompt());
  if (kind === "motion") return [kindExample(kind)];
  const { scenes } = themePromptParts();
  const start = Math.floor(Math.random() * scenes.length);
  return [
    ...new Set([
      kindExample(kind),
      scenes[start]!,
      scenes[(start + Math.ceil(scenes.length / 2)) % scenes.length]!,
    ]),
  ];
}

/** The first screen: what can be asked, with ideas that fill the message field. */
function Starters({ kind, onPick }: { kind: StudioKind; onPick: (prompt: string) => void }) {
  const [ideas] = useState(() => examples(kind));
  return (
    <div className="studio-starters">
      <EmptyState
        context="panel"
        illustration="preview-waiting"
        title={t("What do you want to create?")}
      />
      <div className="studio-ideas" role="group" aria-label={t("Examples")}>
        {ideas.map((idea) => (
          <Button key={idea} size="sm" onClick={() => onPick(idea)}>
            {idea}
          </Button>
        ))}
        {kind === "themes" ? (
          <Button
            size="sm"
            variant="ghost"
            startIcon={<Dices />}
            tooltip={t("Roll six random looks without a model")}
            onClick={shuffleLooks}
          >
            {t("Shuffle looks")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Holds the place of the looks that a running theme generation will bring. */
function LooksPending({ label }: { label: string }) {
  return (
    <div className="theme-looks">
      {[0, 1, 2].map((slot) => (
        // Only the first placeholder speaks; the other two repeat it visually.
        <div
          key={slot}
          {...surfaceAttributes({ frame: "pane", radius: "preview" }, "theme-look-placeholder")}
          aria-hidden={slot > 0 || undefined}
          data-look-placeholder=""
        >
          <span className="theme-look-placeholder-art">
            <Skeleton
              delay={false}
              label={slot === 0 ? label : undefined}
              aria-hidden={slot > 0 || undefined}
              className="absolute inset-0"
              placeholder={<SkeletonBar height="100%" className="absolute inset-0" />}
            />
          </span>
          <SkeletonBar width="60%" />
        </div>
      ))}
    </div>
  );
}

/** The looks of one answer. Choosing one shows it on the stage and draws its missing picture. */
function LookCards({
  turn,
  kind,
  generation,
}: {
  turn: ThemeTurn;
  kind: StudioKind;
  generation: Generation;
}) {
  const jobs = useAppearanceJobs();
  const looks = useLooks();
  const appScheme = useColorScheme();
  const [images] = useGeneratorState<Record<number, LookImage>>("chipImages", {});
  const [shown] = useGeneratorState<number | null>("reviewIndex", null);
  const [used] = useGeneratorState<number | null>("selectedIndex", null);
  const [, setChangeCurrent] = useGeneratorState("changeCurrent", true);
  const [backgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const select = (index: number) => {
    showLook(index);
    setChangeCurrent(true);
    setStudioKind("themes");
    const look = looks[index];
    if (!look?.imagePrompt || images[index]) return;
    if (backgroundMode === "auto" || backgroundMode === "image") generation.drawLook(look, index);
  };
  return (
    <ul className="theme-looks" aria-label={t("Suggested themes")}>
      {looks.slice(turn.start, turn.start + turn.count).map((look, offset) => {
        const index = turn.start + offset;
        const image = images[index]?.image;
        const drawing = jobs.some((job) => job.look?.index === index && isActiveJob(job));
        return (
          <AppearanceCard
            key={index}
            as="li"
            className="theme-look-card"
            title={look.name}
            label={t("Preview theme {p0}", { p0: look.name })}
            selected={kind === "themes" && shown === index}
            onSelect={() => select(index)}
            badge={used === index ? <Badge size="sm">{t("In use")}</Badge> : undefined}
            preview={
              <LookArt
                swatches={suggestionSwatches({
                  ...look,
                  // The same rule as the stage: a look without its own scheme follows the app.
                  scheme: look.scheme ? resolveColorScheme(look.scheme) : appScheme,
                })}
                image={image ? libraryImageSrc(image) : null}
                drawing={drawing ? t("Generating image…") : undefined}
              />
            }
          />
        );
      })}
    </ul>
  );
}

/** A finished image, scene or motion preset. One result of a kind is on the stage at a time. */
function DesignCard({
  job,
  kind,
  onOpen,
}: {
  job: AppearanceJobView;
  kind: StudioKind;
  onOpen: (job: AppearanceJobView) => void;
}) {
  const slot = useDraftSlot(job.kind === "themes" ? "image" : job.kind);
  const path = job.draft?.path;
  const image = job.image
    ? libraryImageSrc(job.image)
    : path && chatBackgroundKind(path) === "image"
      ? convertFileSrc(path)
      : null;
  return (
    <AppearanceCard
      className="studio-result-card"
      title={job.draft?.name ?? job.name}
      label={`${t("Open")} ${job.name}`}
      selected={kind === job.kind && slot?.resultOf === job.jobId}
      onSelect={() => onOpen(job)}
      preview={<LookArt swatches={[]} image={image} icon={kindIcon(job.kind)} />}
    />
  );
}

/** The conversation: every request with its answer, and the field for the next message. */
export function GenerationChat({
  kind,
  generation,
  field,
  sources,
  onOpen,
  onError,
}: {
  kind: StudioKind;
  generation: Generation;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Starting points that need no model, shown above the message field. */
  sources?: ReactNode;
  /** Puts a finished generation on the stage. */
  onOpen: (job: AppearanceJobView) => void;
  onError: (error: unknown) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const jobs = useAppearanceJobs();
  const looks = useLooks();
  const themeTurns = useThemeTurns();
  const [, setPrompt] = useGeneratorState("prompt", "");
  const [, setShown] = useGeneratorState<number | null>("reviewIndex", null);
  const [, setChangeCurrent] = useGeneratorState("changeCurrent", true);

  // A picture or check of one look belongs to the answer that brought the look.
  const ownerOf = (job: AppearanceJobView) => {
    const index = lookOf(job);
    return index === undefined ? undefined : turnIdOfLook(themeTurns, index);
  };
  const turns: Turn[] = [
    ...jobs
      .filter((job) => ownerOf(job) === undefined)
      .map((job) => ({
        id: job.jobId,
        at: job.startedAt,
        message: job.message ?? (job.prompt || job.name),
        kind: job.kind,
        job,
        looks: themeTurns[job.jobId],
      })),
    ...Object.entries(themeTurns)
      .filter(([, turn]) => turn.local)
      .map(([id, turn]) => ({
        id,
        at: turn.at,
        message: t("Shuffle looks"),
        kind: "themes" as const,
        looks: turn,
      })),
  ].sort((left, right) => left.at - right.at);

  const drop = (job: AppearanceJobView) =>
    void dismissAppearanceJob(job.jobId).catch(console.error);
  const retry = (job: AppearanceJobView) => {
    if (retryAppearanceJob(job, generation.retryChoice(job))) return;
    // Its settings did not survive a restart, so the request goes back to the message field.
    setPrompt(job.message ?? job.prompt);
    setChangeCurrent(false);
    setStudioKind(job.kind);
    field.current?.focus();
  };
  const status = (job: AppearanceJobView, hasPlaceholder: boolean, name?: string) => (
    <GenerationStatus
      key={job.jobId}
      job={job}
      hasPlaceholder={hasPlaceholder}
      name={name}
      // Reading a finished result again never has to wait, and pictures of looks run in parallel.
      retryBlocked={
        !job.hostDone &&
        !job.unresolved &&
        !job.look &&
        jobs.some((entry) => entry.kind === job.kind && !entry.look && isActiveJob(entry))
      }
      onRetry={retry}
      onDismiss={drop}
    />
  );

  return (
    <div className="studio-chat">
      <div
        ref={scroller}
        {...scrollAreaAttributes(
          { axis: "y", scrollbar: "always", gutter: "stable" },
          "studio-chat-scroll",
        )}
      >
        {turns.length ? (
          <ol className="studio-turns" aria-label={t("Conversation")}>
            {turns.map(({ id, message, kind: turnKind, job, looks: answer }) => {
              const parts = jobs.filter(
                (part) =>
                  ownerOf(part) === id && part.phase !== "done" && part.phase !== "cancelled",
              );
              const pendingLooks = job?.kind === "themes" && !job.autoRefine && isActiveJob(job);
              return (
                <li key={id} className="studio-turn">
                  <div className="studio-request">
                    <Surface variant="selected" radius="card" className="studio-bubble">
                      <Text as="p" size="body" className="select-text">
                        {message}
                      </Text>
                    </Surface>
                    <div className="studio-request-meta">
                      <Text size="caption" tone="muted">
                        {kindLabel(turnKind)}
                      </Text>
                      {!job || job.phase === "done" ? (
                        <Button
                          iconOnly
                          size="sm"
                          variant="ghost"
                          label={`${t("Dismiss")} ${job?.name ?? message}`}
                          onClick={() => {
                            jobs
                              .filter((part) => ownerOf(part) === id && !isActiveJob(part))
                              .forEach(drop);
                            if (job) drop(job);
                            else forgetTurn(id);
                            // Its look leaves the stage with it; an open draft stays.
                            setShown((index) =>
                              index !== null && turnIdOfLook(themeTurns, index) === id
                                ? null
                                : index,
                            );
                          }}
                        >
                          <X />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="studio-reply">
                    {pendingLooks ? <LooksPending label={generationRunningLabel(job)} /> : null}
                    {job ? status(job, pendingLooks) : null}
                    {answer ? (
                      <LookCards turn={answer} kind={kind} generation={generation} />
                    ) : job?.phase === "done" ? (
                      job.draft || job.image ? (
                        <DesignCard job={job} kind={kind} onOpen={onOpen} />
                      ) : (
                        <div className="design-studio-actions">
                          <Button
                            size="sm"
                            aria-label={`${t("Open")} ${job.name}`}
                            onClick={() => onOpen(job)}
                          >
                            {t("Open")}
                          </Button>
                        </div>
                      )
                    ) : null}
                    {parts.map((part) => status(part, false, looks[lookOf(part)!]?.name))}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <Starters
            key={kind}
            kind={kind}
            onPick={(prompt) => {
              setPrompt(prompt);
              field.current?.focus();
            }}
          />
        )}
      </div>
      <div className="studio-send">
        {sources}
        <GenerationComposer
          kind={kind}
          generation={generation}
          field={field}
          onError={onError}
          onSent={() => {
            // The log is laid out from its end, so zero is the newest message.
            if (scroller.current) scroller.current.scrollTop = 0;
          }}
        />
      </div>
    </div>
  );
}

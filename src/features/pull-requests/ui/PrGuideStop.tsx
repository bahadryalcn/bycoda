import { Fragment, useId, useMemo } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import type { ReviewGuideStop } from "../../../shared/model/host-contracts/pull-requests";
import { Badge, type BadgeTone } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Code } from "../../../shared/ui/Code";
import { Heading } from "../../../shared/ui/Heading";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Text } from "../../../shared/ui/Text";
import { ArrowLeft, ArrowRight, MessageSquare } from "../../../shared/ui/icons";
import type { UnifiedBlock } from "../../source-control";
import type { PrDiffFile } from "../../source-control/public/prDiff";
import {
  UnifiedDiffView,
  type UnifiedDiffFileModel,
} from "../../source-control/public/UnifiedDiffView";
import {
  codeSpans,
  diffFileFor,
  excerptLines,
  otherStopFiles,
  placeNotes,
  type LetteredNote,
} from "../model/guideView";

type Attention = NonNullable<ReviewGuideStop["attention"]>;
type Excerpt = ReviewGuideStop["excerpts"][number];

const ATTENTION_TONE: Record<Attention["kind"], BadgeTone> = {
  tradeoff: "info",
  contract: "warning",
  product: "accent",
  risk: "danger",
  accessibility: "warning",
};

function useAttentionLabel() {
  const t = useT();
  return (kind: Attention["kind"]) =>
    ({
      tradeoff: t("Trade-off"),
      contract: t("Contract"),
      product: t("Product call"),
      risk: t("Risk"),
      accessibility: t("Accessibility"),
    })[kind];
}

/** Guide prose with its Markdown code spans shown as code; every part renders as escaped text. */
function GuideText({ text }: { text: string }) {
  return codeSpans(text).map((span, at) =>
    span.code ? (
      <Code key={at} variant="chip">
        {span.text}
      </Code>
    ) : (
      <Fragment key={at}>{span.text}</Fragment>
    ),
  );
}

type Props = {
  stop: ReviewGuideStop;
  index: number;
  total: number;
  /** The pull request's parsed diff; undefined while it loads or when it could not be read. */
  files: readonly PrDiffFile[] | undefined;
  onAsk: (question: string) => void;
  onSelect: (index: number) => void;
};

/**
 * One stop of the tour: what this part of the change does, the call a maintainer has to make,
 * the code read-only with lettered notes, the other files it touches and the open questions.
 */
export function PrGuideStop({ stop, index, total, files, onAsk, onSelect }: Props) {
  const t = useT();
  const { formatNumber } = useFormat();
  const attentionLabel = useAttentionLabel();
  const titleId = useId();
  const { byExcerpt, other } = placeNotes(stop);
  const otherFiles = otherStopFiles(stop);
  return (
    <article
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-4"
      data-pr-guide-stop={index}
    >
      <header className="flex min-w-0 flex-col gap-1">
        <Text size="caption" tone="secondary" className="tabular-nums">
          {t("Stop {p0} of {p1}", { p0: formatNumber(index + 1), p1: formatNumber(total) })}
        </Text>
        <Heading id={titleId} size="section" level={3}>
          {stop.title}
        </Heading>
      </header>
      {stop.attention ? (
        <div className="flex min-w-0 flex-wrap items-baseline gap-2" data-pr-guide-attention>
          <Badge size="sm" tone={ATTENTION_TONE[stop.attention.kind]}>
            {attentionLabel(stop.attention.kind)}
          </Badge>
          <Text as="p" size="secondary" className="min-w-0 flex-1 whitespace-pre-wrap">
            <GuideText text={stop.attention.note} />
          </Text>
        </div>
      ) : null}
      {stop.summary ? (
        <Text as="p" size="body" className="whitespace-pre-wrap">
          <GuideText text={stop.summary} />
        </Text>
      ) : null}
      {stop.excerpts.map((excerpt, at) => (
        <GuideExcerpt
          key={`${excerpt.path}:${excerpt.side}:${excerpt.start}:${at}`}
          id={`${index}:${at}`}
          excerpt={excerpt}
          files={files}
          notes={byExcerpt[at] ?? []}
        />
      ))}
      {other.length ? (
        <section aria-label={t("Notes")} className="flex min-w-0 flex-col gap-2">
          <SectionLabel as="h4">{t("Notes")}</SectionLabel>
          <GuideNotes notes={other} />
        </section>
      ) : null}
      {otherFiles.length ? (
        <section aria-label={t("Also in this stop")} className="flex min-w-0 flex-col gap-2">
          <SectionLabel as="h4" count={otherFiles.length}>
            {t("Also in this stop")}
          </SectionLabel>
          <ul className="flex min-w-0 flex-col gap-1" data-pr-guide-files>
            {otherFiles.map((file) => (
              <li key={file.path} className="flex min-w-0 flex-col">
                <Text size="secondary" className="font-mono wrap-anywhere">
                  {file.path}
                </Text>
                {file.note ? (
                  <Text size="caption" tone="secondary">
                    <GuideText text={file.note} />
                  </Text>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {stop.questions.length ? (
        <section aria-label={t("Questions for you")} className="flex min-w-0 flex-col gap-2">
          <SectionLabel as="h4">{t("Questions for you")}</SectionLabel>
          <ul className="flex min-w-0 flex-col gap-2" data-pr-guide-questions>
            {stop.questions.map((question, at) => (
              <li key={at} className="flex min-w-0 items-start gap-2">
                <Text as="p" size="secondary" className="min-w-0 flex-1 whitespace-pre-wrap">
                  <GuideText text={question} />
                </Text>
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  startIcon={<MessageSquare className="icon-sm" />}
                  tooltip={t("Add this question to the chat")}
                  onClick={() => onAsk(question)}
                >
                  {t("Ask")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <footer className="flex min-w-0 items-center justify-between gap-2">
        <Button
          variant="secondary"
          startIcon={<ArrowLeft className="icon-sm" />}
          disabled={index === 0}
          disabledReason={t("This is the first stop.")}
          onClick={() => onSelect(index - 1)}
        >
          {t("Previous")}
        </Button>
        <Button
          variant="secondary"
          endIcon={<ArrowRight className="icon-sm" />}
          disabled={index >= total - 1}
          disabledReason={t("This is the last stop.")}
          onClick={() => onSelect(index + 1)}
        >
          {t("Next")}
        </Button>
      </footer>
    </article>
  );
}

function GuideNotes({ notes }: { notes: readonly LetteredNote[] }) {
  const t = useT();
  return (
    <ol className="flex min-w-0 flex-col gap-2" data-pr-guide-notes>
      {notes.map((note) => (
        <li key={note.letter} className="flex min-w-0 items-start gap-2">
          <Badge size="sm" appearance="subtle" aria-label={t("Note {p0}", { p0: note.letter })}>
            {note.letter}
          </Badge>
          <div className="flex min-w-0 flex-1 flex-col">
            <Text size="secondary" weight="medium">
              <GuideText text={note.title} />
            </Text>
            <Text size="caption" tone="secondary" className="font-mono wrap-anywhere">
              {`${note.path}:${note.line}`}
            </Text>
            {note.body ? (
              <Text as="p" size="secondary" className="whitespace-pre-wrap">
                <GuideText text={note.body} />
              </Text>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * One excerpt read-only through the shared diff reader. The reader keeps its "Add to chat" line
 * composer, so a line can still be quoted into the conversation.
 */
function GuideExcerpt({
  id,
  excerpt,
  files,
  notes,
}: {
  id: string;
  excerpt: Excerpt;
  files: readonly PrDiffFile[] | undefined;
  notes: readonly LetteredNote[];
}) {
  const t = useT();
  // The reader rebuilds every section when its file list changes identity.
  const model = useMemo((): UnifiedDiffFileModel[] | null => {
    if (!files) return null;
    const lines = excerptLines(diffFileFor(files, excerpt.path), excerpt);
    if (!lines.length) return null;
    const blocks: UnifiedBlock[] = [{ kind: "hunk", lines: lines.map((line) => ({ ...line })) }];
    return [
      {
        id: `guide:${id}:${excerpt.path}`,
        path: excerpt.path,
        label: `${excerpt.path}:${excerpt.start}–${excerpt.end}`,
        additions: lines.filter((line) => line.kind === "add").length,
        deletions: lines.filter((line) => line.kind === "del").length,
        blocks,
      },
    ];
  }, [excerpt, files, id]);
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2" data-pr-guide-excerpt>
      {excerpt.caption ? (
        <Text as="figcaption" size="secondary" tone="secondary" className="whitespace-pre-wrap">
          <GuideText text={excerpt.caption} />
        </Text>
      ) : null}
      {model ? (
        <UnifiedDiffView files={model} fill={false} fileLayout="cards" initialExpansion="all" />
      ) : (
        <Text size="caption" tone="secondary" className="font-mono wrap-anywhere">
          {files
            ? t("{p0} lines {p1}–{p2} are not in the loaded changes.", {
                p0: excerpt.path,
                p1: excerpt.start,
                p2: excerpt.end,
              })
            : `${excerpt.path}:${excerpt.start}–${excerpt.end}`}
        </Text>
      )}
      {notes.length ? <GuideNotes notes={notes} /> : null}
    </figure>
  );
}

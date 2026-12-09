import { Code } from "../../../shared/ui/Code";
import { Text } from "../../../shared/ui/Text";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { Button } from "../../../shared/ui/Button";
import { Portal } from "../../../shared/ui/Portal";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale } from "../../../shared/i18n/git";
import { useState, type ReactNode } from "react";
import { MessageSquare, MessageSquarePlus, X } from "../../../shared/ui/icons";
import { Popover, type PopoverAnchor } from "../../../shared/ui/Popover";
import {
  diffCommentLocation,
  formatDiffComment,
  readDiffCommentDraft,
  writeDiffCommentDraft,
} from "../model/diffComment";
import { requestAddToChat } from "../../sessions/public/quoteDraft";
import type { UnifiedLine } from "../model/unifiedDiff";

export type DiffCommentComposerTarget = {
  line: UnifiedLine;
  anchor: PopoverAnchor;
};

/** A review that takes the comment: its action becomes the primary one, "Add to chat" stays. */
export type DiffCommentReview = { label: string; onAdd: (body: string) => void };

type DiffCommentComposerProps = {
  path: string;
  target: DiffCommentComposerTarget;
  onDismiss: () => void;
  review?: DiffCommentReview;
};

/** Keyed by line so a draft never follows the form onto another line. */
function lineKey(path: string, line: UnifiedLine) {
  return `${line.kind}\0${diffCommentLocation({ path, line })}`;
}

/** Floating comment form, for diff views that cannot open a row inside the code. */
export function DiffCommentComposer(props: DiffCommentComposerProps) {
  const { path, target } = props;
  return <DiffCommentComposerBody key={lineKey(path, target.line)} {...props} />;
}

function DiffCommentComposerBody({ path, target, onDismiss, review }: DiffCommentComposerProps) {
  useLocale();
  const form = useDiffCommentForm(path, target.line, onDismiss, review);
  return (
    <Popover
      anchor={target.anchor}
      side="right"
      align="start"
      gap={6}
      width={320}
      // An outside press keeps unsent text; Escape and Cancel discard it.
      onDismiss={(reason) => {
        if (reason === "outside" && form.comment.trim()) return;
        form.discard();
      }}
      kind="dialog"
      aria-label={t("Comment on {p0}", { p0: form.location })}
      variant="compact"
    >
      <DiffCommentFormBody form={form} title={<Code size="inherit">{form.location}</Code>} />
    </Popover>
  );
}

/**
 * Comment form rendered into an editor-owned row under the commented line, so
 * it reads as part of the code instead of floating over it.
 */
export function DiffCommentInline({
  path,
  line,
  host,
  onDismiss,
}: {
  path: string;
  line: UnifiedLine;
  host: HTMLElement;
  onDismiss: () => void;
}) {
  return (
    <Portal target={host}>
      <DiffCommentInlineBody
        key={lineKey(path, line)}
        path={path}
        line={line}
        onDismiss={onDismiss}
      />
    </Portal>
  );
}

function DiffCommentInlineBody({
  path,
  line,
  onDismiss,
}: {
  path: string;
  line: UnifiedLine;
  onDismiss: () => void;
}) {
  useLocale();
  const form = useDiffCommentForm(path, line, onDismiss);
  const number = line.kind === "del" ? line.oldNumber : line.newNumber;
  return (
    <section
      {...surfaceAttributes(
        { frame: "card", edge: "all", radius: "card", tone: "accent", ring: "tone-accent" },
        "p-2",
      )}
      aria-label={t("Comment on {p0}", { p0: form.location })}
    >
      <DiffCommentFormBody
        form={form}
        title={
          <span className="inline-flex items-center gap-1.5">
            <MessageSquare className="icon-xs" strokeWidth={1.75} />
            {/* The full path:line stays in the tooltip and the accessible name. */}
            {number == null
              ? t("Comment on {p0}", { p0: form.location })
              : t("Comment on line {p0}", { p0: number })}
          </span>
        }
        inline
      />
    </section>
  );
}

type DiffCommentForm = ReturnType<typeof useDiffCommentForm>;

function useDiffCommentForm(
  path: string,
  line: UnifiedLine,
  onDismiss: () => void,
  review?: DiffCommentReview,
) {
  const draftTarget = { path, line };
  const [comment, setComment] = useState(() => readDiffCommentDraft(draftTarget));
  const discard = () => {
    writeDiffCommentDraft(draftTarget, "");
    onDismiss();
  };
  const addToChat = () => {
    const text = formatDiffComment(draftTarget, comment);
    if (!text) return;
    requestAddToChat(text, "plain");
    discard();
  };
  return {
    comment,
    location: diffCommentLocation(draftTarget),
    update: (next: string) => {
      setComment(next);
      writeDiffCommentDraft(draftTarget, next);
    },
    discard,
    addToChat,
    reviewLabel: review?.label,
    /** The primary action: the review when one takes comments, otherwise the chat. */
    submit: () => {
      const body = comment.trim();
      if (!body) return;
      if (!review) return addToChat();
      review.onAdd(body);
      discard();
    },
  };
}

function DiffCommentFormBody({
  form,
  title,
  inline = false,
}: {
  form: DiffCommentForm;
  title: ReactNode;
  /** Inline rows show a labelled Cancel; the popover keeps its close icon only. */
  inline?: boolean;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
      }}
    >
      <div className="mb-1.5 flex items-center gap-2 px-0.5">
        <OverflowTooltip label={form.location}>
          <Text truncate tone="secondary" className="min-w-0 flex-1">
            {title}
          </Text>
        </OverflowTooltip>
        {inline ? null : (
          <Button
            size="sm"
            iconOnly
            label={t("Cancel comment")}
            variant="ghost"
            motion="none"
            type="button"
            onClick={form.discard}
          >
            <X className="icon-xs" strokeWidth={1.75} />
          </Button>
        )}
      </div>
      <TextareaField
        hideLabel
        label={t("Comment")}
        autoFocus
        minRows={inline ? 2 : 3}
        maxRows={8}
        autosize
        value={form.comment}
        onChange={(event) => form.update(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && form.comment.trim()) {
            event.preventDefault();
            form.submit();
          }
          // The popover owns Escape itself; the in-code row has no overlay to do it.
          if (event.key === "Escape" && inline) {
            event.preventDefault();
            event.stopPropagation();
            form.discard();
          }
        }}
        placeholder={t("Leave a comment…")}
        className="w-full"
      />
      <div className="mt-2 flex justify-end gap-1.5">
        {inline ? (
          <Button
            size="sm"
            variant="ghost"
            motion="none"
            type="button"
            shortcut="Escape"
            onClick={form.discard}
          >
            {t("Cancel")}
          </Button>
        ) : null}
        {form.reviewLabel ? (
          <Button
            size="sm"
            variant="secondary"
            motion="none"
            type="button"
            disabled={!form.comment.trim()}
            onClick={form.addToChat}
          >
            {t("Add to chat")}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="primary"
          motion="none"
          type="submit"
          shortcut="Mod+Enter"
          disabled={!form.comment.trim()}
          startIcon={<MessageSquarePlus className="icon-sm" strokeWidth={1.75} />}
        >
          {form.reviewLabel ?? t("Add to chat")}
        </Button>
      </div>
    </form>
  );
}

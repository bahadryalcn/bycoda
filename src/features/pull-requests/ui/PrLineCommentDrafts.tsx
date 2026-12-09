import { useState, type ComponentType } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import type { ReviewDraftComment } from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { Pencil, Trash2 } from "../../../shared/ui/icons";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { TextareaField } from "../../../shared/ui/TextareaField";

type LineTarget = Pick<ReviewDraftComment, "path" | "side" | "line">;

export type PrLineCommentDraftsProps = {
  drafts: readonly ReviewDraftComment[];
  onEdit: (id: string, body: string) => void;
  onRemove: (id: string) => void;
};

/** Review comments on lines, in the shape the diff reader's `lineComments` takes. */
export type PrLineComments = PrLineCommentDraftsProps & {
  /** The line composer's review action. */
  label: string;
  onAdd: (target: LineTarget, body: string) => void;
  /** Lines GitHub accepts a review comment on; the composer offers no review action elsewhere. */
  canComment: (target: LineTarget) => boolean;
  Drafts: ComponentType<PrLineCommentDraftsProps>;
};

/**
 * One file's pending review comments under its patch, in line order: each can be edited in place
 * or removed until the review is submitted.
 */
export function PrLineCommentDrafts({ drafts, onEdit, onRemove }: PrLineCommentDraftsProps) {
  const t = useT();
  const ordered = [...drafts].sort((a, b) => a.line - b.line);
  return (
    <ul
      aria-label={t("Pending review comments")}
      {...surfaceAttributes({ frame: "pane", edge: "top" }, "flex flex-col py-1")}
      data-pr-line-drafts
    >
      {ordered.map((draft) => (
        <DraftRow key={draft.id} draft={draft} onEdit={onEdit} onRemove={onRemove} />
      ))}
    </ul>
  );
}

function DraftRow({
  draft,
  onEdit,
  onRemove,
}: {
  draft: ReviewDraftComment;
  onEdit: (id: string, body: string) => void;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const [editing, setEditing] = useState<string | null>(null);
  const line = formatNumber(draft.line);
  const where =
    draft.side === "old" ? t("Removed line {p0}", { p0: line }) : t("Line {p0}", { p0: line });
  const save = () => {
    const body = editing?.trim();
    if (!body) return;
    if (body !== draft.body) onEdit(draft.id, body);
    setEditing(null);
  };

  return (
    <li className="flex min-w-0 flex-col gap-1 px-3 py-2" data-pr-line-draft={draft.id}>
      <div className="flex min-w-0 items-center gap-2">
        <Text size="caption" tone="secondary" className="min-w-0 flex-1 tabular-nums" truncate>
          {where}
        </Text>
        {editing === null ? (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            motion="none"
            type="button"
            label={t("Edit comment")}
            onClick={() => setEditing(draft.body)}
          >
            <Pencil className="icon-sm" strokeWidth={1.75} />
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          motion="none"
          type="button"
          label={t("Remove comment")}
          onClick={() => onRemove(draft.id)}
        >
          <Trash2 className="icon-sm" strokeWidth={1.75} />
        </Button>
      </div>
      {editing === null ? (
        <Text as="p" size="secondary" className="whitespace-pre-wrap wrap-anywhere">
          {draft.body}
        </Text>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <TextareaField
            hideLabel
            label={t("Comment")}
            autoFocus
            autosize
            minRows={2}
            maxRows={8}
            value={editing}
            onChange={(event) => setEditing(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                save();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setEditing(null);
              }
            }}
            className="w-full"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              motion="none"
              type="button"
              onClick={() => setEditing(null)}
            >
              {t("Cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              motion="none"
              type="submit"
              shortcut="Mod+Enter"
              disabled={!editing.trim()}
            >
              {t("Save")}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

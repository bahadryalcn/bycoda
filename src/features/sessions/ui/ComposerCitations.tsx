import { MetaLine } from "../../../shared/ui/MetaLine";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { InlineError } from "../../../shared/ui/InlineError";
import { CopyButton } from "../../../shared/ui/CopyButton";
import {
  BlockQuote,
  FileScript,
  Globe,
  MessageSquare,
  Pencil,
  Smartphone,
  X,
} from "../../../shared/ui/icons";
import { copyMessage } from "../../../platform/tauri/clipboard";
import {
  chatCitationPreview,
  chatCitationToken,
  chipCitationLabel,
  fileCommentLabel,
  type ChatCitation,
  type ComposerCitation,
  type ToolContextKind,
} from "../model/chatCitation";
import { tokenLabel } from "../model/attachmentTokens";
import { highlightChatCitation } from "../model/chatCitationHighlight";
import { TerminalResultRow } from "./TerminalResult";
import styles from "./ComposerCitations.module.css";

function toolIcon(kind: ToolContextKind) {
  if (kind === "device") return <Smartphone tone="info" />;
  if (kind === "browser") return <Globe tone="info" />;
  return <FileScript tone="warning" />;
}

/** Quote chips above the composer; each names the `[quoteN]` token the draft text uses. */
export function ComposerCitations({
  citations,
  disabled,
  disabledReason,
  onChange,
  openFileComment,
  onCloseFileComment,
  drafts,
}: {
  citations: readonly ComposerCitation[];
  disabled?: boolean;
  disabledReason?: string;
  /** `removed` is the index taken out, so its inline token can go with it. */
  onChange: (citations: ComposerCitation[], removed?: number) => void;
  openFileComment?: { id: string; anchor: HTMLElement };
  onCloseFileComment?: () => void;
  drafts?: { current: Map<string, string> };
}) {
  const t = useT();
  const effectiveDisabledReason = disabledReason ?? t("Wait for the current action to finish.");
  const [editing, setEditing] = useState<{
    id: string;
    comment: string;
    anchor: HTMLElement;
  } | null>(() =>
    openFileComment
      ? {
          ...openFileComment,
          comment:
            drafts?.current.get(openFileComment.id) ??
            citations.find((c) => c.id === openFileComment.id)?.comment ??
            "",
        }
      : null,
  );
  const [unavailable, setUnavailable] = useState(false);
  const localDrafts = useRef(new Map<string, string>());
  const commentDrafts = drafts ?? localDrafts;
  const editingCitation = citations.find((c) => c.id === editing?.id && !c.dropped);
  // A file comment keeps its row while its chip sits in the text, so the comment
  // stays readable and editable wherever the chip is placed.
  const hasRows = !openFileComment && citations.some((citation) => !citation.dropped);
  if (!hasRows && !editingCitation) return null;
  const closeEditor = () => {
    setEditing(null);
    onCloseFileComment?.();
  };
  const editComment = (citation: ComposerCitation, anchor: HTMLElement) =>
    setEditing({
      id: citation.id,
      comment: commentDrafts.current.get(citation.id) ?? citation.comment,
      anchor,
    });
  const removeCitation = (index: number) => {
    commentDrafts.current.delete(citations[index].id);
    onChange(
      citations.filter((_, i) => i !== index),
      index,
    );
  };
  const preview = (citation: ChatCitation, navigate = false) => {
    if (
      !highlightChatCitation(citation, {
        navigate,
        onUnavailable: () => setUnavailable(true),
      }) &&
      navigate
    )
      setUnavailable(true);
    else if (navigate) setUnavailable(false);
  };
  return (
    <div className={hasRows ? styles.root : undefined} role="group" aria-label={t("Quoted reply")}>
      {hasRows
        ? citations.map((citation, index) =>
            citation.dropped ? null : citation.terminal ? (
              <TerminalResultRow
                key={`${citation.id}:${index}`}
                citation={citation}
                disabled={disabled}
                disabledReason={effectiveDisabledReason}
                className={styles.row}
                onRemove={() => removeCitation(index)}
              />
            ) : (
              <div
                {...surfaceAttributes({ frame: "card", edge: "all", radius: "card" }, styles.row)}
                key={`${citation.id}:${index}`}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  align="start"
                  className={styles.source}
                  aria-label={
                    citation.file
                      ? fileCommentLabel(citation.file)
                      : citation.tool
                        ? chipCitationLabel(citation)
                        : citation.comment.trim() || citation.text
                  }
                  startIcon={
                    citation.file ? (
                      <MessageSquare tone="feature" />
                    ) : citation.tool ? (
                      toolIcon(citation.tool.kind)
                    ) : (
                      <BlockQuote />
                    )
                  }
                  tooltip={citation.file?.path ?? citation.tool?.detail ?? citation.text}
                  tooltipWide
                  onPointerEnter={() => !citation.file && !citation.tool && preview(citation)}
                  onFocus={() => !citation.file && !citation.tool && preview(citation)}
                  onClick={(event) =>
                    citation.file || citation.tool
                      ? editComment(citation, event.currentTarget)
                      : preview(citation, true)
                  }
                >
                  <Text
                    as="span"
                    size="inherit"
                    tone={
                      citation.file
                        ? "feature"
                        : citation.tool
                          ? citation.tool.kind === "logs"
                            ? "warning"
                            : "info"
                          : "accent"
                    }
                    {...surfaceAttributes(
                      { radius: "control", tone: "accent", ring: "tone-accent" },
                      styles.token,
                    )}
                  >
                    {citation.file
                      ? fileCommentLabel(citation.file)
                      : citation.tool
                        ? chipCitationLabel(citation)
                        : tokenLabel(chatCitationToken(index))}
                  </Text>
                  <Text size="inherit" tone="secondary" truncate className={styles.excerpt}>
                    {chatCitationPreview(citation)}
                  </Text>
                </Button>
                <CopyButton
                  iconOnly
                  label={t("Copy quote")}
                  copiedLabel={t("Quote copied")}
                  size="sm"
                  resetKeys={[citation.id, citation.text]}
                  onCopy={() => copyMessage(citation.text)}
                />
                <Button
                  iconOnly
                  label={t("Edit citation comment")}
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  disabledReason={effectiveDisabledReason}
                  onClick={(event) => editComment(citation, event.currentTarget)}
                >
                  <Pencil />
                </Button>
                <Button
                  iconOnly
                  label={t("Remove citation")}
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  disabledReason={effectiveDisabledReason}
                  onClick={() => removeCitation(index)}
                >
                  <X />
                </Button>
              </div>
            ),
          )
        : null}
      {unavailable ? (
        <InlineError>
          {t("Source changed or unavailable. The saved quote is preserved.")}
        </InlineError>
      ) : null}
      {editing && editingCitation ? (
        <Popover
          anchor={editing.anchor}
          side="top"
          align="start"
          width={340}
          kind="dialog"
          aria-label={t("Edit citation comment")}
          variant="panel"
          onDismiss={(reason) => {
            if (
              openFileComment &&
              reason === "outside" &&
              editing.comment !== editingCitation.comment
            )
              return;
            closeEditor();
          }}
          flow="scroll"
        >
          <div className={styles.editor}>
            {editingCitation.file ? (
              <Text size="caption" tone="secondary" wrap="anywhere">
                {editingCitation.file.path}
              </Text>
            ) : editingCitation.tool ? (
              <MetaLine items={[editingCitation.tool.label, editingCitation.tool.detail]} />
            ) : null}
            <blockquote className={styles.quote}>
              <Text size="caption" leading="relaxed">
                {editingCitation.text}
              </Text>
            </blockquote>
            <TextareaField
              label={t("Comment (optional)")}
              value={editing.comment}
              minRows={2}
              maxRows={6}
              maxLength={64_000}
              fieldSize="sm"
              readOnly={disabled}
              onChange={(event) => {
                commentDrafts.current.set(editing.id, event.currentTarget.value);
                setEditing({ ...editing, comment: event.currentTarget.value });
              }}
            />
            <div className={styles.actions}>
              {openFileComment ? (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  label={t("Remove citation")}
                  disabled={disabled}
                  disabledReason={effectiveDisabledReason}
                  onClick={() => {
                    removeCitation(citations.indexOf(editingCitation));
                    closeEditor();
                  }}
                >
                  <X />
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  commentDrafts.current.delete(editing.id);
                  closeEditor();
                }}
              >
                {t("Cancel")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={disabled}
                disabledReason={effectiveDisabledReason}
                onClick={() => {
                  onChange(
                    citations.map((c) =>
                      c.id === editing.id ? { ...c, comment: editing.comment } : c,
                    ),
                  );
                  commentDrafts.current.delete(editing.id);
                  closeEditor();
                }}
              >
                {t("Save comment")}
              </Button>
            </div>
          </div>
        </Popover>
      ) : null}
    </div>
  );
}

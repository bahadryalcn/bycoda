import { useState } from "react";
import { copyMessage } from "../../../platform/tauri/clipboard";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Check, CornerDownRight, FilePlusCorner, MessageSquare } from "../../../shared/ui/icons";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import type { Block } from "../model/session";
import { AttachmentChip } from "./AttachmentChip";
import { UserMessageMarkdown } from "./UserTextPreview";

export function QuestionAnswerCard({
  block,
  cwd,
  embedded = false,
  onOpenFile,
  onSaveNote,
}: {
  block: Block;
  cwd?: string;
  embedded?: boolean;
  onOpenFile?: (path: string) => void;
  onSaveNote?: (text: string) => void | Promise<void>;
}) {
  const t = useT();
  const [savedNote, setSavedNote] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [noteFailed, setNoteFailed] = useState(false);
  const entries = block.questionAnswers ?? [];
  if (entries.length === 0) return null;

  const copyText =
    entries
      .map(({ answers }) => answers.join("\n"))
      .filter(Boolean)
      .join("\n\n") || block.text;

  const saveAsNote = async () => {
    if (!onSaveNote || savingNote) return;
    setSavingNote(true);
    setNoteFailed(false);
    const note = block.text || copyText;
    try {
      await onSaveNote(note);
      setSavedNote(true);
    } catch {
      setSavedNote(false);
      setNoteFailed(true);
    }
    setSavingNote(false);
  };

  return (
    <div
      data-question-answer
      role="group"
      aria-label={t("Question and answer")}
      className={`min-w-0 font-sans ${embedded ? "" : "px-4"} pbs-1.5 pbe-5`}
    >
      <div
        {...surfaceAttributes(
          { variant: "card", frame: "card", edge: "all", radius: "card" },
          "flex min-w-0 max-w-[min(100%,40rem)] flex-col gap-2.5 px-3.5 py-3",
        )}
      >
        <header className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <MessageSquare
              aria-hidden="true"
              tone="secondary"
              className="icon-xs shrink-0"
              strokeWidth={1.5}
            />
            <Text as="span" size="caption" tone="secondary" weight="medium">
              {t("Answered")}
            </Text>
          </div>
          <div data-question-answer-actions className="flex shrink-0 items-center gap-0.5">
            <CopyButton
              iconOnly
              size="xs"
              label={t("Copy message")}
              resetKeys={[block.id, copyText]}
              onCopy={() => copyMessage(copyText, block.attachments)}
            />
            {onSaveNote ? (
              <Button
                variant="ghost"
                size="xs"
                iconOnly
                label={savedNote ? t("Saved to Notes") : t("Save as note")}
                loading={savingNote}
                onClick={() => void saveAsNote()}
              >
                {savedNote ? (
                  <Check className="icon-sm" tone="success" strokeWidth={1.5} />
                ) : (
                  <FilePlusCorner className="icon-sm" strokeWidth={1.5} />
                )}
              </Button>
            ) : null}
          </div>
        </header>
        {noteFailed ? (
          <Text role="alert" size="caption" tone="danger">
            {t("Could not save note")}
          </Text>
        ) : null}

        <div
          {...surfaceAttributes(
            entries.length > 1 ? { dividers: "pane" } : {},
            "flex min-w-0 flex-col gap-3",
          )}
        >
          {entries.map(({ prompt, answers }, index) => {
            const primary = answers[0] ?? "";
            const extra = answers.slice(1).filter(Boolean);
            const showAttachments = index === entries.length - 1 && !!block.attachments?.length;
            return (
              <div key={index} className={`flex min-w-0 flex-col gap-2 ${index > 0 ? "pt-3" : ""}`}>
                <section aria-label={t("AI question")} className="min-w-0">
                  <Text as="div" size="body" tone="secondary" leading="relaxed" className="min-w-0">
                    <UserMessageMarkdown text={prompt} cwd={cwd} onOpenFile={onOpenFile} />
                  </Text>
                </section>
                <section
                  aria-label={t("Your answer")}
                  {...surfaceAttributes(
                    { variant: "inset", frame: "pane", edge: "inline-start", radius: "row" },
                    "flex min-w-0 items-start gap-2 px-3 py-2",
                  )}
                >
                  <CornerDownRight
                    aria-hidden="true"
                    tone="accent"
                    className="mt-0.5 icon-sm shrink-0"
                    strokeWidth={1.5}
                  />
                  <div
                    className="flex min-w-0 flex-1 flex-col gap-1"
                    data-selectable-agent-response={block.id}
                  >
                    {primary ? (
                      <Text
                        as="div"
                        size="body"
                        tone="primary"
                        weight="medium"
                        leading="relaxed"
                        className="min-w-0 whitespace-pre-wrap break-words"
                      >
                        {primary}
                      </Text>
                    ) : null}
                    {extra.length > 0 ? (
                      <Text
                        as="div"
                        size="caption"
                        tone="secondary"
                        leading="relaxed"
                        className="min-w-0 whitespace-pre-wrap break-words"
                      >
                        {extra.join("\n")}
                      </Text>
                    ) : null}
                    {showAttachments ? (
                      <div
                        role="group"
                        aria-label={t("Attachments")}
                        className="mt-1 flex min-w-0 flex-wrap gap-1.5"
                      >
                        {block.attachments!.map((file) => (
                          <AttachmentChip key={file.id} attachment={file} />
                        ))}
                      </div>
                    ) : null}
                  </div>
                </section>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

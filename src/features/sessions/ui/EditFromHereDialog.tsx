import { useState } from "react";
import { Code } from "../../../shared/ui/Code";
import { Text } from "../../../shared/ui/Text";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Switch } from "../../../shared/ui/Switch";
import type { SessionFilesRevertPlan } from "../model/editFromHere";
import { sentCardNames } from "../model/editLastTurn";
import type { Block } from "../model/session";

export type EditFromHereMode = "keep" | "files";

export type EditFromHereDialogProps = {
  /** The message. Its cards cannot return to the composer, so they are named before the rewind. */
  block?: Block;
  plan: SessionFilesRevertPlan | null;
  planLoading: boolean;
  pending: EditFromHereMode | null;
  error: string | null;
  /** False for a message that the owner did not write: it does not return to the composer. */
  returnsPrompt?: boolean;
  onCancel: () => void;
  onConfirm: (mode: EditFromHereMode) => void;
};

export function EditFromHereDialog({
  block,
  plan,
  planLoading,
  pending,
  error,
  returnsPrompt = true,
  onCancel,
  onConfirm,
}: EditFromHereDialogProps) {
  const t = useT();
  const [revertFiles, setRevertFiles] = useState(false);
  const unavailable = planLoading
    ? t("Checking session file history…")
    : (plan?.unavailable ?? (!plan ? t("Session file history is unavailable.") : undefined));
  const cards = block ? sentCardNames(block, t) : [];
  const onlyCards = cards.length > 0 && !block?.text.trim() && !block?.attachments?.length;
  const conflicts = plan?.files.filter((file) => file.conflict) ?? [];
  const mode: EditFromHereMode = revertFiles && !unavailable ? "files" : "keep";
  const reverting = revertFiles && !unavailable ? plan!.files.length - conflicts.length : 0;

  return (
    <Modal
      title={t("Edit from here?")}
      description={
        !returnsPrompt
          ? t(
              "The chat returns to before this message. You did not write it, so it does not return to the composer.",
            )
          : onlyCards
            ? t("The chat returns to before this message.")
            : t("The chat returns to before this message. Your prompt returns to the composer.")
      }
      size="md"
      onClose={() => {
        if (!pending) onCancel();
      }}
      footer={
        <ModalActions>
          <Button variant="secondary" disabled={!!pending} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={!!pending}
            loadingLabel={pending === "files" ? t("Reverting files…") : t("Rewinding…")}
            onClick={() => onConfirm(mode)}
          >
            {t("Edit from here")}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        {cards.length ? (
          <div className="flex min-w-0 flex-col gap-1">
            <InlineMessage tone="warning" live="off">
              {t("These do not return to the composer:")}
            </InlineMessage>
            <ul className="flex min-w-0 flex-col gap-1">
              {cards.map((name, index) => (
                <li key={index} className="break-words [overflow-wrap:anywhere]">
                  <Text as="span" size="body" tone="inherit">
                    {name}
                  </Text>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Switch
          label={t("Also revert file changes")}
          checked={revertFiles && !unavailable}
          disabled={!!pending || !!unavailable}
          onCheckedChange={setRevertFiles}
        />
        {planLoading ? (
          <LoadingText delay={false} size="body" tone="inherit">
            {unavailable}
          </LoadingText>
        ) : unavailable ? (
          <Text as="p" size="body" tone="inherit">
            {unavailable}
          </Text>
        ) : revertFiles ? (
          <Text as="p" size="body" tone="inherit">
            {t("Files to revert: {p0}", { p0: reverting })}
          </Text>
        ) : null}
        {revertFiles && !unavailable && conflicts.length ? (
          <div className="flex min-w-0 flex-col gap-1">
            <InlineMessage tone="warning" live="off">
              {t("These files will be skipped because they changed:")}
            </InlineMessage>
            <ul className="flex max-h-40 min-w-0 flex-col gap-1 overflow-y-auto">
              {conflicts.map((file) => (
                <li key={file.path} className="break-words [overflow-wrap:anywhere]">
                  <Code>{file.path}</Code>
                  {": "}
                  <Text as="span" size="inherit" tone="inherit">
                    {file.conflict}
                  </Text>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {error ? <InlineError details={error}>{t("Couldn’t rewind")}</InlineError> : null}
      </div>
    </Modal>
  );
}

import { useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { t } from "../../../shared/i18n/technical";
import { Alert } from "../../../shared/ui/Alert";
import { TextField } from "../../../shared/ui/TextField";
import type { BrowserPageDialog } from "../model/browserViewState";

const PROMPT_LIMIT = 4096;

function dialogTitle(type: BrowserPageDialog["type"]) {
  switch (type) {
    case "confirm":
      return t("This page asks for confirmation");
    case "prompt":
      return t("This page asks for input");
    default:
      return t("This page shows an alert");
  }
}

/**
 * The page's pending JavaScript dialog with its message, an answer field for prompts and
 * Accept / Dismiss. The parent keys it by dialog id so a new dialog starts with a fresh field;
 * `onAnswer` sends the reply with the panel's lease, and only the lease holder may answer.
 */
export function BrowserDialogBar({
  dialog,
  canAnswer,
  disabledReason,
  onAnswer,
}: {
  dialog: BrowserPageDialog;
  canAnswer: boolean;
  disabledReason?: string;
  onAnswer: (accept: boolean, promptText?: string) => Promise<unknown>;
}) {
  const [text, setText] = useState(dialog.defaultValue ?? "");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const answer = (accept: boolean) => {
    if (pending || !canAnswer) return;
    setPending(true);
    setFailure("");
    onAnswer(accept, dialog.type === "prompt" && accept ? text : undefined)
      .catch((cause: unknown) => setFailure(errorText(cause)))
      .finally(() => setPending(false));
  };
  const actionDisabledReason = !canAnswer ? disabledReason : undefined;
  return (
    <Alert
      tone={failure ? "danger" : "warning"}
      title={failure ? t("Could not answer the page dialog.") : dialogTitle(dialog.type)}
      action={{
        label: t("Accept"),
        onClick: () => answer(true),
        disabled: !canAnswer || pending,
        disabledReason: actionDisabledReason,
      }}
      secondaryAction={{
        label: t("Dismiss"),
        onClick: () => answer(false),
        disabled: !canAnswer || pending,
        disabledReason: actionDisabledReason,
      }}
      extra={
        dialog.type === "prompt" ? (
          <TextField
            label={t("Page dialog reply")}
            hideLabel
            value={text}
            maxLength={PROMPT_LIMIT}
            disabled={!canAnswer || pending}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                answer(true);
              }
            }}
          />
        ) : undefined
      }
    >
      {dialog.message}
    </Alert>
  );
}

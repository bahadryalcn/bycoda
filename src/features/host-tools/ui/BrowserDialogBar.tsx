import { useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { t } from "../../../shared/i18n/technical";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Text } from "../../../shared/ui/Text";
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

function dialogFailureRecovery(failure: string) {
  if (/BROWSER_CONTROL_REQUIRED|Claim browser control/i.test(failure))
    return t("Browser control expired. Wait for control to reconnect, then try again.");
  if (/BROWSER_DIALOG_GONE|dialog is no longer open/i.test(failure))
    return t("That dialog is no longer open. Refresh the frame to view the current page.");
  if (/BROWSER_BUSY|Shared browser is busy/i.test(failure))
    return t("The browser is busy with another request. Wait a moment and try again.");
  return undefined;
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
  const failureTitle = t("Could not answer the page dialog.");
  const failureRecovery = failure ? dialogFailureRecovery(failure) : undefined;
  const showErrorDetails = Boolean(failure && !failureRecovery);
  return (
    <Alert
      tone={failure ? "danger" : "warning"}
      title={failure ? failureTitle : dialogTitle(dialog.type)}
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
        dialog.type === "prompt" || showErrorDetails ? (
          <>
            {dialog.type === "prompt" ? (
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
            ) : null}
            {showErrorDetails ? <ErrorDetails title={failureTitle} detail={failure} /> : null}
          </>
        ) : undefined
      }
    >
      {dialog.message}
      {failureRecovery ? (
        <Text as="p" size="inherit" tone="inherit">
          {failureRecovery}
        </Text>
      ) : null}
    </Alert>
  );
}

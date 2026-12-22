import { Text } from "../../../shared/ui/Text";
import { useState } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { PasswordField } from "../../../shared/ui/PasswordField";
import type { SshSetup } from "../model/protocol";

/** Answers one SSH setup prompt. Render it with `key={prompt.id}` so a new
 * prompt starts with an empty answer and an enabled form. */
export function SshSetupPromptForm({
  prompt,
  onRespond,
}: {
  prompt: NonNullable<SshSetup["prompt"]>;
  /** Resolves false when the answer was not delivered. */
  onRespond: (value: string) => Promise<boolean>;
}) {
  const [answer, setAnswer] = useState("");
  // The answer on its way, so only the pressed button shows progress.
  const [answering, setAnswering] = useState<"accept" | "reject">();
  const respond = async (value: string) => {
    if (answering) return;
    setAnswering(prompt.confirm && value === "no" ? "reject" : "accept");
    if (await onRespond(value)) setAnswer("");
    else setAnswering(undefined);
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void respond(prompt.confirm ? "yes" : answer);
      }}
    >
      <Text as="p" tone="primary" leading="relaxed" className="whitespace-pre-wrap break-words">
        {prompt.message}
      </Text>
      {!prompt.confirm && (
        <PasswordField
          autoFocus
          label={t("SSH password or passphrase")}
          hideLabel
          aria-label={t("SSH password or passphrase")}
          autoComplete="off"
          disabled={Boolean(answering)}
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
        />
      )}
      <div className="flex gap-2">
        <Button
          loading={answering === "accept"}
          disabled={answering === "reject"}
          disabledReason={
            answering === "reject" ? t("Wait for the current action to finish.") : undefined
          }
          variant="primary"
          type="submit"
        >
          {prompt.confirm ? t("Trust host and continue") : t("Continue")}
        </Button>
        {prompt.confirm && (
          <Button
            type="button"
            loading={answering === "reject"}
            disabled={answering === "accept"}
            disabledReason={
              answering === "accept" ? t("Wait for the current action to finish.") : undefined
            }
            onClick={() => void respond("no")}
            variant="secondary"
          >
            {t("Reject")}
          </Button>
        )}
      </div>
    </form>
  );
}

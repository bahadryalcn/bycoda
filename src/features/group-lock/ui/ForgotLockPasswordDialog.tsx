import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { resetForgottenPassword } from "../model/groupLock";
import { incompleteMessage } from "./PasswordPromptDialog";

type Props = { onClose: () => void };

export function ForgotLockPasswordDialog({ onClose }: Props) {
  const locale = useLocale();
  const formId = useId();
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const closed = useRef(false);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks mounted lifetime so async reset results never update unmounted state.
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const phrase = t("reset lock");
  const phraseMatches = text.trim().toLocaleLowerCase(locale) === phrase.toLocaleLowerCase(locale);

  const closeOnce = () => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  };

  const confirm = async (event?: FormEvent) => {
    event?.preventDefault();
    if (inFlight.current || !phraseMatches) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await resetForgottenPassword();
      if (outcome !== "complete") throw new Error(incompleteMessage(outcome));
      if (alive.current) closeOnce();
    } catch (cause) {
      inFlight.current = false;
      if (!alive.current) return;
      setError(errorText(cause));
      setPending(false);
    }
  };

  return (
    <Modal
      size="sm"
      title={t("Reset lock password")}
      description={t("Removes the password and every group lock.")}
      initialFocus="[data-confirm-text] input"
      closeDisabled={pending}
      onClose={() => {
        if (!pending) closeOnce();
      }}
      footer={
        <ModalActions>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={closeOnce}>
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            size="sm"
            form={formId}
            variant="primary"
            tone="danger"
            loading={pending}
            // ui-drift-ignore: disabled-without-reason -- the type-to-confirm field directly above explains why Reset lock stays disabled until matched
            disabled={pending || !phraseMatches}
          >
            {t("Reset lock")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => void confirm(event)}
        aria-busy={pending || undefined}
        className="flex flex-col gap-3"
      >
        <Text as="p" size="caption" tone="secondary" leading="snug">
          {t(
            "The password cannot be recovered. Resetting removes it and unlocks all groups. Their projects stay in the groups and nothing is deleted. You can set a new password afterwards and lock groups again.",
          )}
        </Text>
        <Alert tone="warning">
          {t(
            "{p0} cannot check who you are, so anyone using this computer can do this. The lock is a privacy screen, not a security boundary.",
            { p0: PRODUCT_IDENTITY.displayName },
          )}
        </Alert>
        <div data-confirm-text="">
          <TextField
            label={t("Type “{p0}” to confirm", { p0: phrase })}
            value={text}
            disabled={pending}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        {error ? <InlineError details={error} className="break-words" /> : null}
      </form>
    </Modal>
  );
}

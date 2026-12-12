import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";

export function BrowserProfileSignInDialog({
  start,
  save,
  cancel,
  onClose,
}: {
  start: (name: string) => Promise<{ signInId: string }>;
  save: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [profileName, setProfileName] = useState("");
  const [signInId, setSignInId] = useState<string>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const signInRequest = useRef<Promise<{ signInId: string }> | undefined>(undefined);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Close the temporary Host browser when the dialog unmounts, even while it is opening.
  useEffect(
    () => () => {
      void signInRequest.current?.then(({ signInId }) => cancel(signInId)).catch(() => {});
    },
    [cancel],
  );

  const advance = async () => {
    setBusy(true);
    setProblem("");
    try {
      if (signInId) {
        await save(signInId);
        signInRequest.current = undefined;
        onClose();
      } else {
        const opening = start(profileName.trim());
        signInRequest.current = opening;
        setSignInId((await opening).signInId);
      }
    } catch (error) {
      const message = errorText(error);
      if (!signInId) signInRequest.current = undefined;
      if (message.includes("Browser sign-in is no longer open.")) {
        signInRequest.current = undefined;
        setSignInId(undefined);
        setProblem(t("The sign-in browser closed. Open it again to save a profile."));
      } else if (message.includes("no sign-in data")) {
        setProblem(t("Sign in to a site in the browser before saving."));
      } else if (message.includes("installing automatically")) {
        setProblem(t("Host browser setup is in progress. Try again shortly."));
      } else if (message.includes("Browser profile limit reached.")) {
        setProblem(t("Browser profile limit reached."));
      } else {
        setProblem(t("Could not save browser profile settings."));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("Sign in to create a profile")}
      size="sm"
      onClose={onClose}
      closeDisabled={busy}
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void advance()}
            loading={busy}
            disabled={!profileName.trim()}
          >
            {signInId ? t("Save profile") : t("Open sign-in page")}
          </Button>
        </ModalActions>
      }
    >
      <div className="grid gap-3">
        {signInId ? (
          <Text as="p" size="secondary" tone="secondary" leading="normal">
            {t(
              "Sign in to your sites in the browser window. Keep it open, then return here to save the profile.",
            )}
          </Text>
        ) : (
          <TextField
            label={t("Profile name")}
            value={profileName}
            maxLength={60}
            disabled={busy}
            onChange={(event) => setProfileName(event.currentTarget.value)}
          />
        )}
        {problem && <InlineError>{problem}</InlineError>}
      </div>
    </Modal>
  );
}

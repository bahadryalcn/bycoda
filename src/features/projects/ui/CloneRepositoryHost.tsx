import { useEffect, useId, useState, type FormEvent } from "react";
import { cloneRepo, isLocalDirectory, pickFolders } from "../../../platform/tauri/fs";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions, ModalFooter } from "../../../shared/ui/Modal";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { toast } from "../../../shared/ui/ToastRegion";
import {
  CLONE_REPOSITORY_EVENT,
  cloneAndOpenRepository,
  isCloneableGitUrl,
  repositoryDestination,
} from "../model/cloneRepository";
import { OPEN_PROJECT_PATH_EVENT } from "../model/contributeFlow";

type CloneError = { text: string; details?: string };

/** Listens for `CLONE_REPOSITORY_EVENT` and renders the Clone Git repository modal. */
export function CloneRepositoryHost() {
  const [open, setOpen] = useState(false);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens for the window-scoped command that opens the Clone Git repository dialog.
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(CLONE_REPOSITORY_EVENT, onOpen);
    return () => window.removeEventListener(CLONE_REPOSITORY_EVENT, onOpen);
  }, []);

  if (!open) return null;
  return <CloneRepositoryDialog onClose={() => setOpen(false)} />;
}

export function CloneRepositoryDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const formId = useId();
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [cloning, setCloning] = useState(false);
  const [error, setError] = useState<CloneError | null>(null);

  const destination = repositoryDestination(url, parent);
  const busyReason = cloning ? t("Wait for the current action to finish.") : undefined;
  const submitDisabledReason = cloning
    ? busyReason
    : !isCloneableGitUrl(url)
      ? t("Enter an https, ssh, or git repository URL.")
      : !parent.trim()
        ? t("Choose a destination folder.")
        : undefined;
  const canSubmit = !submitDisabledReason;

  const handleBrowse = () => {
    if (cloning) return;
    setError(null);
    void pickFolders(t("Choose where to clone"), false)
      .then((picked) => {
        if (picked[0]) setParent(picked[0]);
      })
      .catch(() => {
        setError({ text: t("Could not open the folder picker.") });
      });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (cloning) return;
    setError(null);
    setCloning(true);
    void cloneAndOpenRepository({
      url,
      parent,
      clone: cloneRepo,
      isDirectory: isLocalDirectory,
      open: (path) =>
        window.dispatchEvent(new CustomEvent(OPEN_PROJECT_PATH_EVENT, { detail: { path } })),
    })
      .then((result) => {
        if (result.status === "opened") {
          toast.show({
            tone: "success",
            title: t("Opened {p0}", { p0: result.name }),
          });
          onClose();
          return;
        }
        setCloning(false);
        if (result.reason === "invalid-url") {
          setError({ text: t("Enter an https, ssh, or git repository URL.") });
        } else if (result.reason === "missing-parent") {
          setError({ text: t("Choose a destination folder.") });
        } else if (result.reason === "exists") {
          setError({
            text: t("{p0} already exists and is not a Git repository.", {
              p0: result.destination ?? "",
            }),
          });
        } else if (result.reason === "git-missing") {
          setError({ text: t("Git is not installed. Install Git and try again.") });
        } else {
          setError({
            text: t("Could not clone repository. Check the URL and access permissions."),
            details: result.details,
          });
        }
      })
      .catch(() => {
        setCloning(false);
        setError({
          text: t("Could not clone repository. Check the URL and access permissions."),
        });
      });
  };

  return (
    <Modal
      title={t("Clone Git repository")}
      size="md"
      onClose={cloning ? () => {} : onClose}
      footer={
        <ModalFooter>
          <ModalActions>
            <Button
              variant="ghost"
              type="button"
              onClick={onClose}
              disabled={cloning}
              disabledReason={busyReason}
            >
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              type="submit"
              form={formId}
              loading={cloning}
              loadingLabel={t("Cloning…")}
              disabled={!canSubmit}
              disabledReason={submitDisabledReason}
            >
              {t("Clone")}
            </Button>
          </ModalActions>
        </ModalFooter>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-3">
        <TextField
          label={t("Repository URL")}
          placeholder="https://github.com/org/repo.git"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            if (error) setError(null);
          }}
          autoFocus
          disabled={cloning}
        />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <TextField
              label={t("Destination folder")}
              placeholder={t("Choose a parent folder")}
              value={parent}
              onChange={(event) => {
                setParent(event.target.value);
                if (error) setError(null);
              }}
              disabled={cloning}
            />
          </div>
          <Button
            variant="outline"
            type="button"
            onClick={handleBrowse}
            disabled={cloning}
            disabledReason={busyReason}
          >
            {t("Choose folder…")}
          </Button>
        </div>
        {destination ? (
          <Text size="caption" tone="secondary" truncate>
            {t("Clones into {p0}", { p0: destination })}
          </Text>
        ) : null}
        {error ? <InlineError details={error.details}>{error.text}</InlineError> : null}
      </form>
    </Modal>
  );
}

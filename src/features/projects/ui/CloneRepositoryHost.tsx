import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isLocalDirectory, pickFolders } from "../../../platform/tauri/fs";
import { useT } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { Laptop, Server } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Select, type SelectChoice } from "../../../shared/ui/Select";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { toast } from "../../../shared/ui/ToastRegion";
import { machineLabel, useRemoteMachines } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import {
  useMachineReasons,
  type MachineUnavailableReason,
} from "../../connections/public/machineAvailability";
import { defaultCloneParent, startProjectClone } from "../../connections/public/projectClones";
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
  const [targetId, setTargetId] = useState("");
  const [parent, setParent] = useState("");
  const [loadingParent, setLoadingParent] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<CloneError | null>(null);
  const parentEditedRef = useRef(false);

  const { machines } = useRemoteMachines();
  const remoteMachines = machines.filter((machine) => !isLocalSyncMachine(machine));
  const reasons = useMachineReasons(remoteMachines.map((machine) => machine.environmentId));

  const unavailableText = (reason: MachineUnavailableReason, name: string) => {
    switch (reason) {
      case "not-added":
        return t("This computer is no longer available in Settings → Devices & sharing.");
      case "pairing-refused":
        return t(
          "The machine no longer accepts this computer. Pair them again in Settings → Devices & sharing.",
        );
      case "needs-sign-in":
        return t(
          "The machine needs you to sign in again. Open Settings → Devices & sharing to reconnect.",
        );
      case "turned-off":
        return t(
          "The machine is turned off on this computer. Turn it on in Settings → Devices & sharing.",
        );
      case "offline":
        return t("{p0} is offline.", { p0: name });
    }
  };

  const remoteEntries = remoteMachines.map((machine, index) => {
    const label = machineLabel(remoteMachines, machine);
    const reason = reasons[index] || "";
    return { machine, label, reason };
  });
  const availableEntries = remoteEntries.filter((entry) => !entry.reason);
  const unavailableEntries = remoteEntries.filter((entry) => entry.reason);
  const computerOptions: SelectChoice[] = [
    {
      value: "",
      label: t("This computer"),
      icon: <Laptop className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden="true" />,
    },
    ...availableEntries.map((entry) => ({
      value: entry.machine.id,
      label: entry.label,
      icon: <Server className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden="true" />,
    })),
    ...unavailableEntries.map((entry) => ({
      value: entry.machine.id,
      label: entry.label,
      icon: <Server className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden="true" />,
      disabled: true,
      disabledReason: unavailableText(entry.reason as MachineUnavailableReason, entry.label),
    })),
  ];

  const selectedEntry = targetId
    ? remoteEntries.find((entry) => entry.machine.id === targetId)
    : undefined;
  const selectedMachineId = selectedEntry?.machine.id;
  const selectedEnvironmentId = selectedEntry?.machine.environmentId;
  const isLocal = !targetId;
  const selectedUnavailable = targetId
    ? selectedEntry
      ? selectedEntry.reason
        ? unavailableText(selectedEntry.reason as MachineUnavailableReason, selectedEntry.label)
        : undefined
      : t("This computer is no longer available in Settings → Devices & sharing.")
    : undefined;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the chosen computer's default home folder whenever the target computer changes.
  useEffect(() => {
    let active = true;
    const targetMachine =
      selectedMachineId && selectedEnvironmentId
        ? { id: selectedMachineId, environmentId: selectedEnvironmentId }
        : undefined;
    if (targetId && !targetMachine) {
      setLoadingParent(false);
      return;
    }
    setLoadingParent(true);
    defaultCloneParent(targetMachine)
      .then((home) => {
        if (active && !parentEditedRef.current && home) setParent(home);
      })
      .catch((reason: unknown) => {
        if (active && targetMachine) {
          setError({
            text: t("Could not read your home folder. Retry or choose a folder."),
            details: errorText(reason),
          });
        }
      })
      .finally(() => {
        if (active) setLoadingParent(false);
      });
    return () => {
      active = false;
    };
  }, [targetId, selectedMachineId, selectedEnvironmentId, t]);

  const destination = repositoryDestination(url, parent);
  const busyReason = submitting ? t("Wait for the current action to finish.") : undefined;
  const submitDisabledReason = submitting
    ? busyReason
    : selectedUnavailable
      ? selectedUnavailable
      : !isCloneableGitUrl(url)
        ? t("Enter an https, ssh, or git repository URL.")
        : !parent.trim()
          ? t("Choose a destination folder.")
          : undefined;
  const canSubmit = !submitDisabledReason;

  const handleComputerChange = (next: string) => {
    if (next === targetId) return;
    parentEditedRef.current = false;
    setTargetId(next);
    setParent("");
    setError(null);
  };

  const handleBrowse = () => {
    if (submitting || !isLocal) return;
    setError(null);
    void pickFolders(t("Choose where to clone"), false)
      .then((picked) => {
        if (picked[0]) {
          parentEditedRef.current = true;
          setParent(picked[0]);
        }
      })
      .catch(() => {
        setError({ text: t("Could not open the folder picker.") });
      });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submitting || selectedUnavailable) return;
    setError(null);
    setSubmitting(true);
    const target = selectedEntry
      ? {
          machineId: selectedEntry.machine.id,
          environmentId: selectedEntry.machine.environmentId,
          label: selectedEntry.label,
        }
      : { label: t("This computer") };
    void cloneAndOpenRepository({
      url,
      parent,
      target,
      startClone: startProjectClone,
      isDirectory: isLocalDirectory,
      open: (path) =>
        window.dispatchEvent(new CustomEvent(OPEN_PROJECT_PATH_EVENT, { detail: { path } })),
    })
      .then((result) => {
        if (result.status === "started") {
          onClose();
          return;
        }
        if (result.status === "opened") {
          toast.show({
            tone: "success",
            title: t("Opened {p0}", { p0: result.name }),
          });
          onClose();
          return;
        }
        setSubmitting(false);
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
        } else {
          setError({
            text: t("Could not clone repository. Check the URL and access permissions."),
            details: result.details,
          });
        }
      })
      .catch(() => {
        setSubmitting(false);
        setError({
          text: t("Could not clone repository. Check the URL and access permissions."),
        });
      });
  };

  return (
    <Modal
      title={t("Clone Git repository")}
      size="md"
      closeDisabled={submitting}
      onClose={submitting ? () => {} : onClose}
      footer={
        <ModalActions>
          <Button
            variant="ghost"
            type="button"
            onClick={onClose}
            disabled={submitting}
            disabledReason={busyReason}
          >
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={submitting}
            loadingLabel={t("Cloning…")}
            disabled={!canSubmit}
            disabledReason={submitDisabledReason}
          >
            {t("Clone")}
          </Button>
        </ModalActions>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-3">
        <Select
          label={t("Computer")}
          value={targetId}
          options={computerOptions}
          onValueChange={handleComputerChange}
          controlWidth="fill"
          disabled={submitting}
        />
        <TextField
          label={t("Repository URL")}
          placeholder="https://github.com/org/repo.git"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            if (error) setError(null);
          }}
          autoFocus
          disabled={submitting}
        />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <TextField
              label={t("Destination folder")}
              placeholder={loadingParent ? t("Loading…") : t("Choose a parent folder")}
              value={parent}
              onChange={(event) => {
                parentEditedRef.current = true;
                setParent(event.target.value);
                if (error) setError(null);
              }}
              disabled={submitting}
            />
          </div>
          {isLocal ? (
            <Button
              variant="secondary"
              type="button"
              onClick={handleBrowse}
              disabled={submitting}
              disabledReason={busyReason}
            >
              {t("Choose folder…")}
            </Button>
          ) : null}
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

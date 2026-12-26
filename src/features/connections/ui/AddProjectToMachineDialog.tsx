import { useEffect, useId, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { InlineError } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ArrowRight, FolderOpen } from "../../../shared/ui/icons";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import {
  cloneDestination,
  cloneUrlChoices,
  copiedByDefault,
  defaultCloneParent,
  listIgnoredFiles,
  repositoryNames,
  type AddProjectToMachineRequest,
  type CloneProtocol,
} from "../model/addProjectToMachine";
import { useRemoteMachines } from "../model/connections";
import { remoteProjectMachines } from "../model/localSync";
import { machineLabel } from "../model/machineIdentity";
import { pickFolderOnMachine } from "../model/machineFolderPick";
import { startProjectClone } from "../model/projectClones";
import { parseRemotePath } from "../model/remoteProjects";

/**
 * Puts the project at `request.sourceCwd` on another machine: clone its repository there
 * (optionally with files git ignores), or locate a folder that machine already has.
 * Pass the pending result to the caller so the dialog can close as soon as a clone starts.
 */
export function AddProjectToMachineDialog({
  request,
  onDone,
}: {
  request: AddProjectToMachineRequest;
  onDone: AddProjectToMachineRequest["settle"];
}) {
  useLocale();
  const { target, sourceCwd, url } = request;
  const formId = useId();
  const { machines: allMachines, loaded, error: machinesError } = useRemoteMachines();
  const machine =
    target.kind === "remote"
      ? remoteProjectMachines(allMachines).find((entry) => entry.id === target.machineId)
      : undefined;
  const unavailable = target.kind === "remote" && !machine && loaded;
  const choices = cloneUrlChoices(url);
  const [protocol, setProtocol] = useState<CloneProtocol>(choices.current);
  const [parent, setParent] = useState("");
  const [loadingParent, setLoadingParent] = useState(true);
  // undefined while the ignored files are being listed.
  const [ignored, setIgnored] = useState<string[]>();
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const busy = useRef(false);
  // Set on every mount: development StrictMode mounts, unmounts and mounts again.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the unmount guard that drops late async results current across StrictMode remounts
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const machineId = machine?.id;
  const environmentId = machine?.environmentId;
  const remote = target.kind === "remote";
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the target machine's default clone folder once it is known
  useEffect(() => {
    if (remote && !machineId) return;
    let current = true;
    defaultCloneParent(
      machineId && environmentId !== undefined ? { id: machineId, environmentId } : undefined,
    )
      .then((home) => {
        if (current) setParent(home);
      })
      .catch((reason: unknown) => {
        if (current) setError(errorText(reason));
      })
      .finally(() => {
        if (current) setLoadingParent(false);
      });
    return () => {
      current = false;
    };
  }, [remote, machineId, environmentId]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- lists the source checkout's git-ignored files for the copy choices
  useEffect(() => {
    let current = true;
    listIgnoredFiles(sourceCwd)
      .then((files) => {
        if (!current) return;
        setIgnored(files);
        setChecked(new Set(files.filter(copiedByDefault)));
      })
      .catch(() => {
        if (current) setIgnored([]);
      });
    return () => {
      current = false;
    };
  }, [sourceCwd]);

  const chosenUrl = choices[protocol];
  const unavailableReason = t("That machine is not available.");
  const ready =
    !unavailable && !loadingParent && !!parent.trim() && (target.kind === "local" || !!machine);

  const cloneBlockedReason = unavailable
    ? unavailableReason
    : !parent.trim() && !loadingParent
      ? t("Enter the folder to clone into.")
      : t("Wait for the folder to load.");

  const clone = () => {
    if (busy.current || !ready) return;
    busy.current = true;
    onDone(
      startProjectClone({
        target: machine
          ? { machineId: machine.id, environmentId: machine.environmentId, label: targetName }
          : { label: targetName },
        url: chosenUrl,
        parent,
        sessionId: request.sessionId,
        copyFrom: { cwd: sourceCwd, files: [...checked] },
      }),
    );
  };

  const locate = async () => {
    if (busy.current || unavailable) return;
    busy.current = true;
    setLocating(true);
    setError("");
    try {
      const path = await pickFolderOnMachine(target);
      if (!alive.current) return;
      if (path !== undefined) onDone(path);
      else setLocating(false);
    } catch (reason) {
      if (!alive.current) return;
      setError(errorText(reason));
      setLocating(false);
    } finally {
      busy.current = false;
    }
  };

  // The dialog steps aside while the folder browser is open and returns with its state intact.
  if (locating) return null;

  const targetName =
    target.kind === "local"
      ? t("this computer")
      : machine
        ? machineLabel(allMachines, machine)
        : t("another computer");
  const source = parseRemotePath(sourceCwd);
  const sourceMachine = source
    ? allMachines.find((entry) => entry.environmentId === source.environmentId)
    : undefined;
  const sourceName = source
    ? sourceMachine
      ? machineLabel(allMachines, sourceMachine)
      : t("Another computer")
    : t("This computer");
  const names = repositoryNames(url);
  const destination = parent.trim() ? cloneDestination(parent, url) : names.folder;

  return (
    <Modal
      title={t("Add to {p0}", { p0: targetName })}
      description={names.label}
      size="md"
      onClose={() => onDone(undefined)}
      footer={
        <ModalActions
          start={
            <Button
              type="button"
              variant="secondary"
              startIcon={<FolderOpen aria-hidden className="icon-sm" strokeWidth={1.5} />}
              disabled={unavailable}
              disabledReason={unavailable ? unavailableReason : undefined}
              onClick={() => void locate()}
            >
              {t("Locate folder")}
            </Button>
          }
        >
          <Button type="button" variant="ghost" onClick={() => onDone(undefined)}>
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={!ready}
            disabledReason={ready ? undefined : cloneBlockedReason}
          >
            {t("Clone")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          clone();
        }}
      >
        {unavailable ? (
          <EmptyState
            size="inline"
            kind="empty"
            description={t("That machine is not available.")}
          />
        ) : target.kind === "remote" && !machine ? (
          machinesError ? (
            <InlineError details={machinesError}>{t("Could not load the computers.")}</InlineError>
          ) : (
            <LoadingText />
          )
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-3">
              <Endpoint name={sourceName} path={source?.hostPath ?? sourceCwd} />
              <ArrowRight aria-hidden className="icon-sm shrink-0" tone="muted" strokeWidth={1.5} />
              <Endpoint name={targetName} path={destination} />
            </div>
            {choices.ssh !== choices.https ? (
              <div className="flex flex-wrap items-center gap-2">
                <Text tone="muted">{t("Clone over")}</Text>
                <SegmentedControl
                  size="sm"
                  label={t("Clone over")}
                  value={protocol}
                  options={[
                    { value: "ssh", label: "SSH" },
                    { value: "https", label: "HTTPS" },
                  ]}
                  onValueChange={(value) => setProtocol(value as CloneProtocol)}
                />
              </div>
            ) : null}
            <OverflowTooltip label={chosenUrl}>
              <Text truncate tone="muted" className="font-mono">
                {chosenUrl}
              </Text>
            </OverflowTooltip>
            <TextField
              label={t("Folder on {p0}", { p0: targetName })}
              value={parent}
              monospace
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              autoComplete="off"
              disabled={loadingParent}
              onChange={(event) => setParent(event.target.value)}
            />
            {ignored === undefined ? (
              <LoadingText>{t("Looking for ignored files…")}</LoadingText>
            ) : ignored.length > 0 ? (
              <div className="flex flex-col gap-1">
                <Text tone="muted">{t("Copy ignored files")}</Text>
                <Surface variant="card" padding="none" className="max-h-40 overflow-y-auto">
                  <div className="flex flex-col p-1">
                    {ignored.map((relative) => (
                      <Checkbox
                        key={relative}
                        label={relative}
                        checked={checked.has(relative)}
                        onChange={(event) => {
                          const next = new Set(checked);
                          if (event.target.checked) next.add(relative);
                          else next.delete(relative);
                          setChecked(next);
                        }}
                      />
                    ))}
                  </div>
                </Surface>
              </div>
            ) : null}
          </>
        )}
        {error ? (
          <InlineError details={error}>
            {t("Could not add the project to this computer.")}
          </InlineError>
        ) : null}
      </form>
    </Modal>
  );
}

function Endpoint({ name, path }: { name: string; path: string }) {
  useLocale();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <OverflowTooltip label={name}>
        <Text tone="primary" truncate>
          {name}
        </Text>
      </OverflowTooltip>
      <OverflowTooltip label={path}>
        <Text size="caption" tone="muted" truncate className="font-mono">
          {path}
        </Text>
      </OverflowTooltip>
    </div>
  );
}

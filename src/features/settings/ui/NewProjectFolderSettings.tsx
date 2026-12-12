import { useEffect, useRef, useState } from "react";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { FolderOpen } from "../../../shared/ui/icons";
import { homeDir, pickFolders } from "../../../platform/tauri/fs";
import { newProjectFolderSetting, newProjectParent } from "../../projects/public/newProjectFolder";
import { loadRecents } from "../../projects/public/recents";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { errorText } from "../../../shared/lib/errors";

/** Page-level "Restore defaults": bycoda chooses the folder again. */
export const restoreNewProjectFolderDefault = () => {
  newProjectFolderSetting.save(null);
  return newProjectFolderSetting.load() === null;
};

/** Where projects created by voice or the assistant ("create a snake game") are placed. */
export function NewProjectFolderGroup() {
  useLocale();
  const [chosen] = useStoredPreferenceState(
    newProjectFolderSetting.load,
    newProjectFolderSetting.subscribe,
  );
  const [home, setHome] = useState<string | null>(null);
  const [homeError, setHomeError] = useState<string | true | null>(null);
  const [homeAttempt, setHomeAttempt] = useState(0);
  const [error, setError] = useState<{ title: string; detail?: string; retry?: () => void } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resolves the native home directory for this mounted row and ignores completion after unmount.
  useEffect(() => {
    let current = true;
    setHomeError(null);
    homeDir().then(
      (value) => {
        if (current) {
          if (typeof value !== "string" || !value.trim()) {
            setHomeError(true);
            return;
          }
          setHome(value);
        }
      },
      (cause: unknown) => {
        if (current) {
          setHomeError(errorText(cause));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [homeAttempt]);

  const automatic =
    home === null
      ? ""
      : newProjectParent(
          null,
          loadRecents().map((item) => item.path),
          home,
        );

  const saveChosen = (path: string) => {
    setError(null);
    newProjectFolderSetting.save(path);
    if (newProjectFolderSetting.load() !== path) {
      setError({
        title: t("Could not save. Your previous choice was kept."),
        retry: () => saveChosen(path),
      });
    }
  };

  const resetChosen = () => {
    setError(null);
    if (!restoreNewProjectFolderDefault()) {
      setError({
        title: t("Could not save. Your previous choice was kept."),
        retry: resetChosen,
      });
    }
  };

  const choose = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    // The shared picker also grants file access, so creation needs no further prompt.
    try {
      const [path] = await pickFolders(t("Select folder for new projects"), false);
      if (path) saveChosen(path);
    } catch (cause) {
      setError({
        title: t("Could not choose the folder for new projects."),
        detail: errorText(cause),
        retry: () => void choose(),
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const displayPath = chosen || automatic;

  return (
    <Group title={null}>
      <Row
        id="new-project-folder"
        controlWidth="wide"
        label={t("Folder for new projects")}
        modified={Boolean(chosen) && !busy}
        resetLabel={t("Choose automatically")}
        onReset={resetChosen}
        feedback={
          error ? (
            <SettingsFeedback
              state="error"
              details={error.detail}
              action={error.retry ? { label: t("Retry"), onClick: error.retry } : undefined}
            >
              {error.title}
            </SettingsFeedback>
          ) : !chosen && homeError ? (
            <SettingsFeedback
              state="error"
              details={typeof homeError === "string" ? homeError : undefined}
              action={{
                label: t("Retry"),
                disabled: busy,
                onClick: () => setHomeAttempt((attempt) => attempt + 1),
              }}
            >
              {t("Could not read your home folder. Retry or choose a folder.")}
            </SettingsFeedback>
          ) : undefined
        }
      >
        {!chosen && home === null && !homeError ? (
          <Skeleton inline width="12rem" label={t("Loading…")} />
        ) : (
          <Button
            variant="secondary"
            size="sm"
            className="min-w-0 max-w-full"
            startIcon={<FolderOpen className="icon-xs shrink-0" aria-hidden />}
            loading={busy}
            disabled={busy}
            loadingLabel={t("Choosing folder…")}
            onClick={() => void choose()}
          >
            {displayPath ? (
              <MiddleTruncate size="secondary" tone="inherit">
                {displayPath}
              </MiddleTruncate>
            ) : (
              t("Choose folder…")
            )}
          </Button>
        )}
      </Row>
    </Group>
  );
}

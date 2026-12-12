import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { FolderOpen } from "../../../shared/ui/icons";
import { loadSessionFolder, saveSessionFolder, type SessionFolder } from "../model/sessionFolder";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { errorText } from "../../../shared/lib/errors";

/** Page-level "Restore defaults": sessions without a project go back to the home folder. */
const changes = new EventTarget();
export const restoreSessionFolderDefault = async () => {
  await saveSessionFolder(null);
  changes.dispatchEvent(new Event("change"));
};

/** Older projectless sessions use the selected folder, or home when unset. */
export function SessionFolderGroup() {
  useLocale();
  const [folder, setFolder] = useState<SessionFolder | null>(null);
  const [operation, setOperation] = useState<"read" | "choose" | "reset" | null>("read");
  const busy = operation !== null;
  const inFlight = useRef(false);
  const generation = useRef(0);
  const [error, setError] = useState<{
    title: string;
    detail: string;
    retry: () => void;
  } | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes the mounted row to successful resets and invalidates pending reads on unmount.
  useEffect(() => {
    const counter = generation;
    const load = async () => {
      const current = ++counter.current;
      setOperation("read");
      setError(null);
      try {
        const value = await loadSessionFolder();
        if (counter.current === current) setFolder(value);
      } catch (cause) {
        if (counter.current === current)
          setError({
            title: t("Could not read the session folder."),
            detail: errorText(cause),
            retry: () => void load(),
          });
      } finally {
        if (counter.current === current) setOperation(null);
      }
    };
    const changed = () => {
      void load();
    };
    changed();
    changes.addEventListener("change", changed);
    return () => {
      ++counter.current;
      changes.removeEventListener("change", changed);
    };
  }, []);

  const save = async (next: string | null) => {
    setError(null);
    const current = ++generation.current;
    try {
      await saveSessionFolder(next);
      const value = await loadSessionFolder();
      if (generation.current === current) setFolder(value);
    } catch (cause) {
      if (generation.current === current)
        setError({
          title: t("Could not save the session folder."),
          detail: errorText(cause),
          retry: () => {
            if (inFlight.current) return;
            inFlight.current = true;
            setOperation(next === null ? "reset" : "choose");
            void save(next).finally(() => {
              inFlight.current = false;
            });
          },
        });
    } finally {
      if (generation.current === current) setOperation(null);
    }
  };

  const choose = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setOperation("choose");
    try {
      const path = await open({
        directory: true,
        multiple: false,
        defaultPath: folder?.chosen ?? folder?.home ?? undefined,
        title: t("Session folder"),
      });
      if (typeof path === "string") await save(path);
    } catch (cause) {
      setError({
        title: t("Could not choose the session folder."),
        detail: errorText(cause),
        retry: () => void choose(),
      });
    } finally {
      inFlight.current = false;
      setOperation(null);
    }
  };

  const reset = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setOperation("reset");
    void save(null).finally(() => {
      inFlight.current = false;
    });
  };

  const displayPath = folder?.chosen ?? folder?.home;

  return (
    <Group title={null}>
      <Row
        id="session-folder"
        controlWidth="wide"
        label={t("Folder for sessions without a project")}
        modified={Boolean(folder?.chosen) && !busy}
        resetLabel={t("Use home folder")}
        onReset={reset}
        description={t(
          "Older projectless sessions use this folder. New sessions get their own folder.",
        )}
        feedback={
          error ? (
            <SettingsFeedback
              state="error"
              details={error.detail}
              action={{ label: t("Retry"), onClick: error.retry }}
            >
              {error.title}
            </SettingsFeedback>
          ) : undefined
        }
      >
        {operation === "read" && !folder ? (
          <Skeleton inline width="12rem" label={t("Loading…")} />
        ) : (
          <span className="inline-flex min-w-0 max-w-full items-center gap-2">
            {operation === "reset" ? (
              <LoadingText as="span" size="caption" tone="secondary">
                {t("Saving…")}
              </LoadingText>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              className="min-w-0 max-w-full"
              startIcon={<FolderOpen className="icon-xs shrink-0" aria-hidden />}
              onClick={() => void choose()}
              disabled={busy}
              loading={operation === "choose"}
              loadingLabel={t("Choosing folder…")}
            >
              {displayPath ? (
                <MiddleTruncate size="secondary" tone="inherit">
                  {displayPath}
                </MiddleTruncate>
              ) : (
                t("Choose folder…")
              )}
            </Button>
          </span>
        )}
      </Row>
    </Group>
  );
}

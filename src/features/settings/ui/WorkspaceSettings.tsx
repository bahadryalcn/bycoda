import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Skeleton } from "../../../shared/ui/Skeleton";
import {
  FILE_TAB_MODE_DEFAULT,
  LIVE_AGENTS_ENABLED_DEFAULT,
  SUBAGENT_VIEW_MODE_DEFAULT,
  loadFileTabMode,
  subscribeFileTabMode,
  loadLiveAgentsEnabled,
  subscribeLiveAgentsEnabled,
  loadSubagentViewMode,
  subscribeSubagentViewMode,
  saveFileTabMode,
  saveLiveAgentsEnabled,
  saveSubagentViewMode,
  type FileTabMode,
  type SubagentViewMode,
} from "../model/settings";
import {
  Group,
  Row,
  Segmented,
  SettingsFeedback,
  Toggle,
  useConfirmedPreferences,
} from "../../../shared/ui/settings";
import { WorkspaceFeatureSettings, WorkspaceToolsHelp } from "./WorkspaceFeatureSettings";
import {
  lastKnownExactGitRewind,
  loadExactGitRewind,
  saveExactGitRewind,
} from "../model/exactGitRewind";
import "./WorkspaceSettings.css";

export function ExactGitRewindSetting() {
  const [enabled, setEnabled] = useState(() => lastKnownExactGitRewind());
  const [loaded, setLoaded] = useState(() => lastKnownExactGitRewind() !== undefined);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [failedSave, setFailedSave] = useState<boolean | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const saving = useRef(false);
  const mounted = useRef(true);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Confirms the Host policy before enabling edits.
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    setPending(true);
    setError(null);
    setFailedSave(null);
    void loadExactGitRewind()
      .then((value) => {
        if (cancelled) return;
        setEnabled(value);
        setLoaded(true);
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          // A failed read must not keep showing the last value as if it were current.
          setEnabled(undefined);
          setLoaded(false);
          setError(errorText(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setPending(false);
      });
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, [readAttempt]);

  const save = async (next: boolean) => {
    if (saving.current || pending || !loaded) return;
    saving.current = true;
    setIsSaving(true);
    setPending(true);
    setError(null);
    setFailedSave(null);
    try {
      const saved = await saveExactGitRewind(next);
      if (mounted.current) setEnabled(saved);
    } catch (cause) {
      if (mounted.current) {
        setError(errorText(cause));
        setFailedSave(next);
      }
    } finally {
      saving.current = false;
      if (mounted.current) {
        setIsSaving(false);
        setPending(false);
      }
    }
  };

  return (
    <Row
      id="exact-git-rewind"
      label={t("Exact Git rewind")}
      description={t(
        "Off by default. Captures complete Git trees for exact rewind. Applies to new turns on this computer's Host.",
      )}
      modified={loaded && enabled}
      onReset={() => void save(false)}
      feedback={
        error ? (
          <SettingsFeedback
            state="error"
            details={error}
            action={{
              label: t("Retry"),
              onClick: () =>
                failedSave !== null ? void save(failedSave) : setReadAttempt((value) => value + 1),
            }}
          >
            {loaded ? t("Could not save Exact Git rewind.") : t("Could not load Exact Git rewind.")}
          </SettingsFeedback>
        ) : undefined
      }
    >
      {pending && enabled === undefined ? (
        <Skeleton inline width="2.25rem" label={t("Loading…")} />
      ) : enabled === undefined ? null : (
        <span className="inline-flex items-center gap-2">
          {pending && isSaving ? (
            <LoadingText as="span" size="caption" tone="secondary">
              {t("Saving…")}
            </LoadingText>
          ) : null}
          <Toggle
            label={t("Exact Git rewind")}
            on={enabled}
            disabled={pending || !loaded}
            onChange={save}
          />
        </span>
      )}
    </Row>
  );
}

export function WorkspacePage({ children }: { children?: ReactNode }) {
  useLocale();
  const [liveAgentsEnabled, setLiveAgentsEnabled] = useStoredPreferenceState(
    loadLiveAgentsEnabled,
    subscribeLiveAgentsEnabled,
  );
  const [fileTabMode, setFileTabMode] = useStoredPreferenceState(
    loadFileTabMode,
    subscribeFileTabMode,
  );
  const [subagentViewMode, setSubagentViewMode] = useStoredPreferenceState(
    loadSubagentViewMode,
    subscribeSubagentViewMode,
  );
  const { commit, pending, feedback } = useConfirmedPreferences();

  const onLiveAgentsEnabled = (next: boolean) => {
    commit("working-agents", {
      write: () => {
        saveLiveAgentsEnabled(next);
        setLiveAgentsEnabled(loadLiveAgentsEnabled());
      },
      verify: () => loadLiveAgentsEnabled() === next,
    });
  };
  const onFileTabMode = (next: FileTabMode) => {
    commit("file-tabs", {
      write: () => {
        saveFileTabMode(next);
        setFileTabMode(loadFileTabMode());
      },
      verify: () => loadFileTabMode() === next,
    });
  };
  const onSubagentViewMode = (next: SubagentViewMode) => {
    commit("subagent-view", {
      write: () => {
        saveSubagentViewMode(next);
        setSubagentViewMode(loadSubagentViewMode());
      },
      verify: () => loadSubagentViewMode() === next,
    });
  };

  return (
    <div className="workspace-settings settings-topics">
      <Group title={t("Files and navigation")}>
        <Row
          id="file-tabs"
          label={t("File tabs")}
          info={t("Choose where files open. Both layouts support split panes.")}
          modified={fileTabMode !== FILE_TAB_MODE_DEFAULT && !pending("file-tabs")}
          onReset={() => onFileTabMode(FILE_TAB_MODE_DEFAULT)}
          feedback={feedback("file-tabs")}
        >
          <Segmented
            label={t("File tabs")}
            value={fileTabMode}
            disabled={pending("file-tabs")}
            options={[
              {
                value: "pane",
                get label() {
                  return t("Beside chat");
                },
              },
              {
                value: "workspace",
                get label() {
                  return t("Top bar");
                },
              },
            ]}
            onChange={onFileTabMode}
          />
        </Row>
        <Row
          id="subagent-view"
          label={t("Subagent view")}
          info={t(
            "Choose how subagents open: as a tab beside chat, in the top bar, or in the classic slide-over sheet.",
          )}
          modified={subagentViewMode !== SUBAGENT_VIEW_MODE_DEFAULT && !pending("subagent-view")}
          onReset={() => onSubagentViewMode(SUBAGENT_VIEW_MODE_DEFAULT)}
          feedback={feedback("subagent-view")}
        >
          <Segmented
            label={t("Subagent view")}
            value={subagentViewMode}
            disabled={pending("subagent-view")}
            options={[
              {
                value: "pane",
                get label() {
                  return t("Beside chat");
                },
              },
              {
                value: "workspace",
                get label() {
                  return t("Top bar");
                },
              },
              {
                value: "sheet",
                get label() {
                  return t("Sheet");
                },
              },
            ]}
            onChange={onSubagentViewMode}
          />
        </Row>
      </Group>
      {/* File, explorer and editor behavior read as one task; tool visibility is its own group below. */}
      {children}
      <Group title={t("Workspace tools")} info={<WorkspaceToolsHelp />}>
        <WorkspaceFeatureSettings />
        <Row
          id="working-agents"
          label={t("Working agents")}
          description={t("Show running and recently finished chats in the project rail.")}
          modified={liveAgentsEnabled !== LIVE_AGENTS_ENABLED_DEFAULT && !pending("working-agents")}
          onReset={() => onLiveAgentsEnabled(LIVE_AGENTS_ENABLED_DEFAULT)}
          feedback={feedback("working-agents")}
        >
          <Toggle
            label={t("Working agents")}
            on={liveAgentsEnabled}
            disabled={pending("working-agents")}
            onChange={onLiveAgentsEnabled}
          />
        </Row>
      </Group>
    </div>
  );
}

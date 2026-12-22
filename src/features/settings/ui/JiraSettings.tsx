import { PasswordField } from "../../../shared/ui/PasswordField";
import { Text } from "../../../shared/ui/Text";
import { SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import { InboxScopeCollection } from "./InboxScopeCollection";
import { JiraDefaultProjectSettings } from "./JiraDefaultProjectSettings";
import { t, useLocale } from "../../../shared/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { openExternal } from "../../../platform/tauri/openExternal";
import { Row } from "../../../shared/ui/settings";
import { errorText } from "../../../shared/lib/errors";
import {
  InboxAccountActions,
  InboxAccountChecking,
  InboxConnectionStatus,
  InboxConnectionError,
  useConnectionVerification,
} from "./InboxConnectionStatus";
import { TextField } from "../../../shared/ui/TextField";
import { Button } from "../../../shared/ui/Button";
import { PrivateEmail } from "../../../shared/ui/PrivateEmail";
import { clearInboxCache } from "../../inbox/model/githubTasks";
import {
  disconnectJira,
  JIRA_CHANGE_EVENT,
  jiraConnected,
  jiraBackgroundSyncEnabled,
  saveJiraBackgroundSync,
  saveAllowedJiraBoardIds,
  listJiraProjects,
  notifyJiraChange,
  saveHiddenJiraProjectIds,
  saveJiraConfig,
  type JiraProject,
  type JiraStatus,
} from "../../inbox/model/jira";
import {
  jiraBoardsInVisibleProjects,
  listJiraBoardCatalog,
  type JiraBoard,
} from "../../inbox/model/jiraBoard";
import {
  isInboxScopeNumber,
  isInboxScopeString,
  useInboxScopePreference,
} from "./useInboxScopePreference";

function readBackgroundSync() {
  try {
    return { value: jiraBackgroundSyncEnabled(), available: true };
  } catch {
    return { value: false, available: false };
  }
}

export function JiraSettings({ active = true }: { active?: boolean } = {}) {
  useLocale();
  const verification = useConnectionVerification();
  const [status, setStatus] = useState<JiraStatus | null>(null);
  const [site, setSite] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(true);
  const [operation, setOperation] = useState<"save" | "disconnect" | null>(null);
  const busy = operation !== null;
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const mutation = useRef(false);
  const request = useRef(0);
  const projectRequest = useRef(0);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [boardsLoading, setBoardsLoading] = useState(false);
  const [boardsRevision, setBoardsRevision] = useState(0);
  const [projects, setProjects] = useState<JiraProject[]>([]);
  const scopeOwner = `${status?.site ?? ""}\0${status?.email ?? ""}`;
  const projectScope = useInboxScopePreference(
    "bycoda.jiraHiddenProjects",
    JIRA_CHANGE_EVENT,
    isInboxScopeString,
    saveHiddenJiraProjectIds,
    scopeOwner,
  );
  const boardScope = useInboxScopePreference(
    "bycoda.jiraAllowedBoards",
    JIRA_CHANGE_EVENT,
    isInboxScopeNumber,
    saveAllowedJiraBoardIds,
    scopeOwner,
  );
  const hiddenIds = projectScope.value;
  const allowedBoardIds = boardScope.value;
  const [backgroundState, setBackgroundState] = useState(readBackgroundSync);
  const setBackgroundSync = (next: boolean) => {
    try {
      saveJiraBackgroundSync(next);
      setBackgroundState(readBackgroundSync());
    } catch {
      setBackgroundState((previous) => ({ ...previous, available: false }));
    }
  };
  const projectOwner = useRef("");
  const [catalog, setCatalog] = useState<JiraBoard[]>([]);
  const [boardsError, setBoardsError] = useState<string | null>(null);
  const boardsOwner = useRef(scopeOwner);
  // Project checkboxes only narrow the cached catalog; they never start a board request.
  const boards = jiraBoardsInVisibleProjects(catalog, projects, hiddenIds);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads external Jira board catalog per connected account, tab visibility, or explicit refresh.
  useEffect(() => {
    if (busy || !active) return;
    if (!status?.connected) {
      setCatalog([]);
      setBoardsLoading(false);
      return;
    }
    let cancelled = false;
    if (boardsOwner.current !== scopeOwner) setCatalog([]);
    boardsOwner.current = scopeOwner;
    setBoardsError(null);
    setBoardsLoading(true);
    void listJiraBoardCatalog()
      .then((next) => {
        if (!cancelled) setCatalog(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) setBoardsError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setBoardsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [status?.connected, scopeOwner, busy, active, boardsRevision]);

  const loadProjects = useCallback(async () => {
    const generation = ++projectRequest.current;
    const account = request.current;
    setProjectsError(null);
    setProjectsLoading(true);
    try {
      const next = await listJiraProjects();
      if (generation === projectRequest.current && account === request.current) setProjects(next);
    } catch (err) {
      if (generation === projectRequest.current && account === request.current)
        setProjectsError(errorText(err));
    } finally {
      if (generation === projectRequest.current && account === request.current)
        setProjectsLoading(false);
    }
  }, []);

  const checkStatus = useCallback(async () => {
    const generation = ++request.current;
    setChecking(true);
    setStatusError(null);
    try {
      const next = await jiraConnected();
      if (generation !== request.current) return;
      const owner = `${next.site}\0${next.email}`;
      if (projectOwner.current !== owner) setProjects([]);
      projectOwner.current = owner;
      setStatus(next);
      if (next.connected) await loadProjects();
    } catch (err: unknown) {
      if (generation === request.current) setStatusError(errorText(err));
    } finally {
      if (generation === request.current) setChecking(false);
    }
  }, [loadProjects]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads Jira status on mount and subscribes to Jira change and cross-window storage events.
  useEffect(() => {
    void checkStatus();
    const onChange = () => {
      setBackgroundState(readBackgroundSync());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === "bycoda.jiraBackgroundSync") onChange();
    };
    window.addEventListener(JIRA_CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      request.current += 1;
      projectRequest.current += 1;
      window.removeEventListener(JIRA_CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [checkStatus]);

  const connect = async () => {
    if (busy || checking || mutation.current || !site.trim() || !email.trim() || !token.trim())
      return;
    mutation.current = true;
    request.current += 1;
    projectRequest.current += 1;
    setProjectsLoading(false);
    setBoardsLoading(false);
    setOperation("save");
    setError(null);
    try {
      const next = await saveJiraConfig({ site, email, token });
      if (!next.connected)
        throw new Error(t("Connection test failed. Check your credentials and retry."));
      const owner = `${next.site}\0${next.email}`;
      if (projectOwner.current !== owner) setProjects([]);
      projectOwner.current = owner;
      setStatus(next);
      setEditing(false);
      setStatusError(null);
      verification.markVerified();
      setToken("");
      clearInboxCache();
      // Reconnecting must preserve the owner's existing scope choices.
      notifyJiraChange();
      await loadProjects();
    } catch (err) {
      setError(errorText(err));
    } finally {
      mutation.current = false;
      setOperation(null);
    }
  };

  const disconnect = async () => {
    if (busy || checking || mutation.current) return;
    mutation.current = true;
    request.current += 1;
    projectRequest.current += 1;
    setProjectsLoading(false);
    setBoardsLoading(false);
    setOperation("disconnect");
    setError(null);
    try {
      setStatus(await disconnectJira());
      verification.clearVerified();
      setProjects([]);
      setToken("");
      clearInboxCache();
      notifyJiraChange();
    } catch (err) {
      setError(errorText(err));
    } finally {
      mutation.current = false;
      setOperation(null);
    }
  };

  const setVisibleProjects = (visible: string[]) => {
    const known = new Set(projects.map((project) => project.id));
    clearInboxCache();
    projectScope.update((current) => [
      ...current.filter((id) => !known.has(id)),
      ...projects.filter((project) => !visible.includes(project.id)).map((project) => project.id),
    ]);
  };
  const setAllowedBoards = (selected: string[]) => {
    const known = new Set(boards.map((board) => board.id));
    boardScope.update((current) => [
      ...current.filter((id) => !known.has(id)),
      ...boards.filter((board) => selected.includes(String(board.id))).map((board) => board.id),
    ]);
  };

  return (
    <>
      <InboxConnectionStatus
        checking={checking}
        busy={busy || Boolean(token)}
        configured={Boolean(status?.connected)}
        verifiedAt={verification.verifiedAt}
        error={statusError}
        onCheck={() => void checkStatus()}
      />
      <Row
        label={t("Account")}
        controlWidth="wide"
        stacked={!checking && !(status?.connected && !editing)}
        info={t(
          "Connect your Jira Cloud site using your Atlassian email and an API token without scopes. Disconnect deletes the saved credentials.",
        )}
      >
        <div
          className="inbox-credential w-full min-w-0"
          data-state={checking || (status?.connected && !editing) ? "summary" : "form"}
        >
          {checking ? (
            <InboxAccountChecking />
          ) : status?.connected && !editing ? (
            <div className="inbox-account-summary">
              <div className="flex min-w-0 flex-col">
                <Text as="span" size="caption" tone="muted" className="break-all">
                  {status.site}
                </Text>
                <Text as="span" size="caption" tone="muted" className="flex min-w-0">
                  <PrivateEmail key={status.email} email={status.email} />
                </Text>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  stableWidth
                  disabled={busy}
                  onClick={() => {
                    setSite(status.site);
                    setEmail(status.email);
                    setEditing(true);
                  }}
                >
                  {t("Edit")}
                </Button>
                <InboxAccountActions
                  onDisconnect={() => void disconnect()}
                  loading={operation === "disconnect"}
                  disabled={busy}
                />
              </div>
            </div>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void connect();
              }}
              className="flex flex-col gap-3"
            >
              <TextField
                label={t("Jira site")}
                placeholder="yourteam.atlassian.net"
                value={site}
                onChange={(event) => setSite(event.target.value)}
                disabled={busy}
                required
                autoComplete="off"
                spellCheck={false}
              />
              <TextField
                label={t("Atlassian email")}
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busy}
                required
                autoComplete="off"
                spellCheck={false}
              />
              <PasswordField
                label={t("Jira API token")}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                disabled={busy}
                required
                autoComplete="off"
                spellCheck={false}
              />
              <div className="flex flex-wrap items-center gap-3">
                {status?.connected ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    stableWidth
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setEditing(false);
                      setToken("");
                      setError(null);
                    }}
                  >
                    {t("Cancel")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  stableWidth
                  variant="primary"
                  className="shrink-0"
                  type="submit"
                  reserveLabels={[t("Retry save and test")]}
                  loading={operation === "save"}
                  loadingLabel={t("Saving and testing…")}
                  disabled={busy || !site.trim() || !email.trim() || !token.trim()}
                >
                  {error ? t("Retry save and test") : t("Save and test connection")}
                </Button>
                <Button
                  size="sm"
                  stableWidth
                  variant="link"
                  type="button"
                  onClick={() =>
                    void openExternal(
                      "https://id.atlassian.com/manage-profile/security/api-tokens",
                    ).catch((err: unknown) => setError(errorText(err)))
                  }
                >
                  {t("Create API token")}
                </Button>
              </div>
            </form>
          )}
        </div>
      </Row>
      <InboxConnectionError error={error} />
      {status?.connected ? (
        <>
          <JiraDefaultProjectSettings
            projects={projects}
            boards={boards}
            disabled={busy || checking}
          />
          <div className="jira-scope-columns">
            <Row
              stacked
              label={t("Projects")}
              info={t("Unchecked projects stay out of the inbox.")}
              persistence={{ mode: "automatic" }}
            >
              <div className="inbox-scope">
                <InboxConnectionError
                  error={projectsError}
                  onRetry={projects.length ? undefined : () => void loadProjects()}
                />
                {projectScope.error ? (
                  <SettingsFeedback
                    state="error"
                    action={{ label: t("Retry"), onClick: projectScope.retry }}
                  >
                    {t("Saved Inbox scope is unavailable. Retry before changing it.")}
                  </SettingsFeedback>
                ) : null}
                {/* A failed read is not an empty list; the error above owns the retry. */}
                {projectScope.available && !(projectsError && !projects.length) ? (
                  <InboxScopeCollection
                    label={t("Projects")}
                    searchLabel={t("Search projects")}
                    items={projects.map((project) => ({
                      id: project.id,
                      title: project.name,
                      meta: project.key,
                    }))}
                    selectedIds={projects
                      .filter((project) => !hiddenIds.includes(project.id))
                      .map((project) => project.id)}
                    onChange={setVisibleProjects}
                    disabled={busy || checking || projectsLoading || Boolean(projectsError)}
                    loading={projectsLoading}
                    summary={(count, total) =>
                      t("{p0} of {p1} projects selected", { p0: count, p1: total })
                    }
                    emptyLabel={t("No projects available. Refresh projects to try again.")}
                    noMatchLabel={t("No matching projects")}
                    actions={
                      <Button
                        stableWidth
                        className="shrink-0"
                        size="sm"
                        loading={projectsLoading && projects.length > 0}
                        loadingLabel={t("Refreshing…")}
                        disabled={busy || checking || projectsLoading}
                        disabledReason={t("Wait for the current operation to finish")}
                        onClick={() => void loadProjects()}
                      >
                        {t("Refresh projects")}
                      </Button>
                    }
                  />
                ) : null}
              </div>
            </Row>
            <Row
              stacked
              label={t("Boards")}
              info={t("Only checked boards from selected projects appear in the inbox.")}
              persistence={{ mode: "automatic" }}
            >
              <div className="inbox-scope">
                <InboxConnectionError
                  error={boardsError}
                  onRetry={
                    catalog.length ? undefined : () => setBoardsRevision((value) => value + 1)
                  }
                />
                {boardScope.error ? (
                  <SettingsFeedback
                    state="error"
                    action={{ label: t("Retry"), onClick: boardScope.retry }}
                  >
                    {t("Saved Inbox scope is unavailable. Retry before changing it.")}
                  </SettingsFeedback>
                ) : null}
                {boardScope.available && !(boardsError && !catalog.length) ? (
                  <InboxScopeCollection
                    label={t("Boards")}
                    searchLabel={t("Search boards")}
                    items={boards.map((board) => ({
                      id: String(board.id),
                      title: board.name,
                      meta: board.kind === "kanban" ? t("Kanban") : t("Scrum"),
                    }))}
                    selectedIds={boards
                      .filter((board) => allowedBoardIds.includes(board.id))
                      .map((board) => String(board.id))}
                    onChange={setAllowedBoards}
                    disabled={busy || checking || boardsLoading}
                    loading={boardsLoading}
                    summary={(count, total) =>
                      t("{p0} of {p1} boards selected", { p0: count, p1: total })
                    }
                    emptyLabel={t("No boards available. Select projects and refresh boards.")}
                    noMatchLabel={t("No matching boards")}
                    actions={
                      <Button
                        stableWidth
                        className="shrink-0"
                        size="sm"
                        loading={boardsLoading && boards.length > 0}
                        loadingLabel={t("Refreshing…")}
                        disabled={busy || checking || boardsLoading}
                        disabledReason={t("Wait for the current operation to finish")}
                        onClick={() => setBoardsRevision((value) => value + 1)}
                      >
                        {boardsError ? t("Retry") : t("Refresh boards")}
                      </Button>
                    }
                  />
                ) : null}
              </div>
            </Row>
          </div>
        </>
      ) : null}
      {status?.connected ? (
        <Row
          label={t("Automatically refresh Jira in the background")}
          modified={backgroundState.available && backgroundState.value}
          onReset={() => setBackgroundSync(false)}
          info={t(
            "Off by default. Jira loads when opened or refreshed manually. Background notifications and Jira triggers require this option.",
          )}
          persistence={{ mode: "automatic" }}
          feedback={
            !backgroundState.available ? (
              <SettingsFeedback
                state="error"
                action={{
                  label: t("Retry"),
                  onClick: () => setBackgroundState(readBackgroundSync()),
                }}
              >
                {t("The Jira background refresh setting is unavailable. Retry before changing it.")}
              </SettingsFeedback>
            ) : undefined
          }
        >
          <Toggle
            label={t("Automatically refresh Jira in the background")}
            on={backgroundState.value}
            disabled={busy || !backgroundState.available}
            onChange={setBackgroundSync}
          />
        </Row>
      ) : null}
    </>
  );
}

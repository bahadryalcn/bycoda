import type { ReactNode } from "react";
import { type Session, sessionNeedsInput } from "../../sessions/model/session";
import { sessionActivityAt } from "../../sessions/model/sessionActivity";
import { voiceWorkSessionTitle } from "../model/voiceWorkGroups";
import { parentPath, pathKey, projectKey, projectName } from "../../../shared/lib/paths";
import { Button } from "../../../shared/ui/Button";
import { SearchableSelect, type SearchableSelectOption } from "../../../shared/ui/SearchableSelect";
import { Text } from "../../../shared/ui/Text";
import { t, useLocale } from "../../../shared/i18n";
import { useVoiceProjectIdentity } from "./companion/useVoiceProjectIcon";

const FOLLOW = "__follow-active__";
const NEW_SESSION = "__new-session__:";

/** Working, waiting on the owner, or idle, read from the session model. */
function sessionStatus(session: Session) {
  if (sessionNeedsInput(session)) return t("Waiting on you");
  return session.busy ? t("Working") : t("Idle");
}

/**
 * The sessions and projects voice may reach: neither locked nor private, and, when the workspace
 * lists its visible projects, only those. Without a list only the lock decides.
 */
export function voiceReachableTargets<P extends { path: string }>({
  sessions,
  projects,
  locked,
}: {
  sessions: readonly Session[];
  projects?: readonly P[];
  locked: (path: string) => boolean;
}): { sessions: Session[]; projects?: P[] } {
  const visible = projects?.filter((project) => !locked(project.path));
  const listed = (path: string) =>
    !visible || visible.some((project) => pathKey(project.path) === pathKey(path));
  return {
    sessions: sessions.filter((session) => !locked(session.cwd) && listed(session.cwd)),
    ...(visible ? { projects: visible } : {}),
  };
}

type Identity = { icon: (path: string) => ReactNode; name: (path: string) => string };

/**
 * Follow-active first, then one group per project (the most recently used project first): a
 * new-session row, then its sessions newest first. `meta` carries each session's status.
 */
function targetOptions(
  targets: readonly Session[],
  visibleProjects: readonly { path: string }[],
  active: Session | undefined,
  identity: Identity,
  canCreate: boolean,
): SearchableSelectOption[] {
  const projects = new Map<string, { cwd: string; sessions: Session[]; at: number }>();
  // A visible project without sessions still offers its new-session row.
  for (const { path } of visibleProjects) {
    const key = projectKey(path);
    if (!projects.has(key)) projects.set(key, { cwd: path, sessions: [], at: 0 });
  }
  for (const session of targets) {
    const key = projectKey(session.cwd);
    const group = projects.get(key) ?? { cwd: session.cwd, sessions: [], at: 0 };
    group.sessions.push(session);
    group.at = Math.max(group.at, sessionActivityAt(session));
    projects.set(key, group);
  }
  const options: SearchableSelectOption[] = [
    {
      value: FOLLOW,
      label: t("Follow active session"),
      description: active
        ? t("{p0} · {p1}", {
            p0: identity.name(active.cwd),
            p1: voiceWorkSessionTitle(active.title).label || t("Untitled session"),
          })
        : undefined,
      icon: active ? identity.icon(active.cwd) : undefined,
    },
  ];
  const ordered = [...projects.values()].sort((a, b) => b.at - a.at);
  const names = ordered.map(({ cwd }) => identity.name(cwd));
  for (const [index, { cwd, sessions }] of ordered.entries()) {
    // Two projects with one display name get their parent folder, so headings never merge.
    const project =
      names.filter((name) => name === names[index]).length > 1
        ? `${names[index]} (${projectName(parentPath(cwd))})`
        : names[index];
    if (canCreate)
      options.push({
        value: `${NEW_SESSION}${cwd}`,
        label: t("New session in this project"),
        group: project,
        icon: identity.icon(cwd),
        keywords: `${project} ${cwd}`,
      });
    for (const session of [...sessions].sort((a, b) => sessionActivityAt(b) - sessionActivityAt(a)))
      options.push({
        value: session.id,
        label: voiceWorkSessionTitle(session.title).label || t("Untitled session"),
        group: project,
        icon: identity.icon(cwd),
        meta: sessionStatus(session),
        keywords: `${project} ${cwd} ${session.harness}`,
      });
  }
  return options;
}

/**
 * The session (and so the project) voice talks to, following the active one by default. Project
 * first: groups with icons, a new-session row per project and each session's status. The trigger
 * names the selected project and session. The shared select windows long lists itself.
 */
export function VoiceSessionPicker({
  sessions,
  activeId,
  pinned,
  onPin,
  onNewSession,
  projects = [],
}: {
  sessions: Session[];
  /** Reachable projects that get a group even without sessions (see `voiceReachableTargets`). */
  projects?: readonly { path: string }[];
  activeId?: string;
  pinned: string | null;
  onPin: (sessionId: string | null) => void;
  /** Starts an empty session in the project; without it the rows are not offered. */
  onNewSession?: (projectPath: string) => void;
}) {
  useLocale();
  const identity = useVoiceProjectIdentity();
  // Internal workers and temporary Inbox questions are not voice targets.
  const targets = sessions.filter((session) => !session.orchestrationLeadId && !session.inboxAsk);
  const active = targets.find((session) => session.id === activeId);
  const selected = pinned ? targets.find((session) => session.id === pinned) : active;
  return (
    <SearchableSelect
      hideLabel
      label={t("Voice session")}
      variant="transparent"
      value={pinned ?? FOLLOW}
      options={targetOptions(targets, projects, active, identity, Boolean(onNewSession))}
      searchPlaceholder={t("Search sessions or projects…")}
      emptyLabel={t("No matching sessions")}
      onChange={(value) => {
        if (value.startsWith(NEW_SESSION)) onNewSession?.(value.slice(NEW_SESSION.length));
        else onPin(value === FOLLOW ? null : value);
      }}
      renderTrigger={({ props, open, selectedLabel }) => (
        <Button
          {...props}
          variant="ghost"
          size="sm"
          expanded={open}
          startIcon={selected ? identity.icon(selected.cwd) : undefined}
        >
          {selected ? (
            <>
              <Text size="inherit" tone="primary" weight="medium" leading="inherit" truncate>
                {identity.name(selected.cwd)}
              </Text>
              <Text size="inherit" tone="secondary" leading="inherit" truncate>
                {voiceWorkSessionTitle(selected.title).label || t("Untitled session")}
              </Text>
            </>
          ) : (
            <Text size="inherit" tone="inherit" leading="inherit" truncate>
              {selectedLabel ?? t("Follow active session")}
            </Text>
          )}
        </Button>
      )}
    />
  );
}

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { getGroupLockView, subscribeGroupLock } from "../../../features/group-lock/model/groupLock";
import {
  delegationParentOf,
  isDelegatedChildOf,
} from "../../../features/sessions/model/delegatedAgents";
import { getSessions, setSessions } from "../../../features/sessions/model/sessionsStore";
import { getSession } from "../../../features/sessions/data/sessionStore";
import {
  assertReferenceProjectVisible,
  resolveLocalSessionReference,
  type ResolvedLocalSession,
} from "../../../features/sessions/model/localSessionNavigation";
import {
  hostSessionBinding,
  saveHostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import { patchLocalHostSession } from "../../../features/connections/model/localHostState";
import {
  loadRemoteBlock,
  rememberRemoteSession,
  remoteSessionFor,
  sessionAccessForMachine,
} from "../../../features/connections/model/connections";
import type { HostProject, RemoteMachine } from "../../../features/connections/model/protocol";
import { rememberRemoteProject } from "../../../features/connections/model/remoteProjects";
import { remoteExecutionEnvironment } from "../../../features/connections/model/sessionMachineTarget";
import { sessionExecutionClient } from "../../../features/connections/model/sessionExecutionClient";
import { isLocalSyncMachine } from "../../../features/connections/model/localSync";
import { newDefaultSession, type Session } from "../../../features/sessions/model/session";
import { requestTranscriptJump } from "../../../features/sessions/model/transcriptJump";
import { requestViewDelegated } from "../../../features/sessions/ui/delegatedFocus";
import type { LocalSessionReference } from "../../../features/sessions/model/localSessionReference";
import { catalogText } from "../../../features/sessions/model/catalogText";
import type { LocalSessionReferenceNavigation } from "../../../features/sessions/ui/LocalSessionReferenceContext";
import { t } from "../../../shared/i18n";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { useSessionLinkActivation } from "./useSessionLinkActivation";

type Deps = {
  ensureOpenSession: (id: string) => Promise<Session | null>;
  onSelectHistorySession: (id: string, options?: { isCurrent?: () => boolean }) => Promise<boolean>;
  onOpenSessionsSideBySide: (
    ids: string[],
    options?: { isCurrent?: () => boolean; requireAll?: boolean },
  ) => Promise<boolean>;
  onOpenWorkerDetails?: (session: Session, isCurrent: () => boolean) => Promise<boolean>;
  activeSessionId: () => string | undefined;
  showSessions: () => void;
  workspaceNavigation: { cancel: () => void; captureRequest?: () => () => boolean };
};

function withOpenDeadline(
  open: (
    reference: LocalSessionReference,
    options: { beside?: boolean } | undefined,
    isValid: () => boolean,
  ) => Promise<void>,
): LocalSessionReferenceNavigation["open"] {
  return (reference, options) => {
    let valid = true;
    return withTimeout(
      open(reference, options, () => valid),
      30_000,
      t("Open session"),
    ).catch((error: unknown) => {
      valid = false;
      throw error;
    });
  };
}

/** The open shell of a Host session: a local one by its owner, another computer's by its binding. */
function openShellOf(
  machine: RemoteMachine,
  projectId: string,
  sessionId: string,
): Session | undefined {
  const local = isLocalSyncMachine(machine);
  return getSessions().find((shell) => {
    if (!local)
      return (
        remoteExecutionEnvironment(shell) === machine.environmentId &&
        remoteSessionFor(shell.id) === sessionId
      );
    const binding = hostSessionBinding(shell);
    return (
      binding?.environmentId === machine.environmentId &&
      binding.machineId === machine.id &&
      binding.projectId === projectId &&
      binding.sessionId === sessionId
    );
  });
}

/** Another computer's folder is addressed here by its `remote://` key, never by its bare path. */
function remoteScope(
  machine: RemoteMachine,
  project: HostProject,
): Pick<Session, "cwd" | "remoteExecutionEnvironmentId"> {
  return project.cwd === "~"
    ? { cwd: "~", remoteExecutionEnvironmentId: machine.environmentId }
    : { cwd: rememberRemoteProject(machine.environmentId, project).key };
}

/** Ambient adapter shared by transcript, Notes and every document Markdown consumer. */
export function useLocalSessionReferences(deps: Deps) {
  const current = useRef(deps);
  current.current = deps;
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const privacy = useSyncExternalStore(subscribeGroupLock, getGroupLockView);
  const navigation = useMemo(
    () =>
      ({
        resolve: async (reference) => {
          const target = await resolveLocalSessionReference(reference);
          const session =
            target.host?.snapshot.session ??
            getSessions().find(
              (entry) => entry.id === target.locator.sessionId && !hostSessionBinding(entry),
            );
          const role = session && delegationParentOf(session)?.kind;
          return {
            title: target.title,
            project: target.cwd,
            archived: target.archived,
            agentRole:
              role === "subagent"
                ? t("Subagent")
                : role === "advisor"
                  ? t("Advisor")
                  : session?.orchestrationLeadId
                    ? t("Agent")
                    : undefined,
            origin: target.locator.kind === "host" ? t("Local Host") : t("Local Native"),
            status: target.status
              ? target.status === "idle"
                ? t("Idle")
                : target.status === "running"
                  ? t("Running")
                  : target.status === "interrupted"
                    ? t("Interrupted")
                    : catalogText(t, target.status)
              : t("Status unavailable"),
          };
        },
        open: withOpenDeadline(async (reference, options, isValid) => {
          const serial = ++request.current;
          const owner = current.current;
          owner.workspaceNavigation.cancel();
          const navigationCurrent = owner.workspaceNavigation.captureRequest?.() ?? (() => true);
          const referenceCurrent = () =>
            isValid() && serial === request.current && getGroupLockView() === privacy;
          const stillCurrent = () => referenceCurrent() && navigationCurrent();
          const target = await resolveLocalSessionReference(reference);
          if (!stillCurrent()) return;
          assertReferenceProjectVisible(target.cwd);
          let id = target.locator.sessionId;
          let hostSession: Session | undefined;
          let delegatedRootId: string | undefined;
          // The legacy UI namespace uses bare IDs. A persisted Host display shell at
          // this ID cannot stand in for a different Native conversation.
          if (!target.host && hostSessionBinding({ id }))
            throw new Error(t("This local conversation is unavailable or inaccessible."));
          if (target.host) {
            const { machine, snapshot } = target.host;
            if (reference.turnId) {
              // Validate the cited block without guessing a title or substituting another turn.
              const block = await loadRemoteBlock(
                machine.id,
                target.locator.sessionId,
                reference.turnId,
                snapshot.revision,
                sessionExecutionClient(
                  machine.environmentId,
                  sessionAccessForMachine(machine.id, false, true, machine.environmentId),
                ),
              ).catch(() => {
                throw new Error(
                  t(
                    "The cited turn is unavailable. Open the conversation without the turn reference.",
                  ),
                );
              });
              if (!stillCurrent()) return;
              if (!block || block.role !== "user" || block.internal || block.draft)
                throw new Error(
                  t(
                    "The cited turn is unavailable. Open the conversation without the turn reference.",
                  ),
                );
            }
            const visited = new Set<string>();
            const displayShell = async (resolved: ResolvedLocalSession): Promise<string | null> => {
              const host = resolved.host;
              if (!host || !stillCurrent()) return null;
              const canonicalId = resolved.locator.sessionId;
              if (visited.has(canonicalId) || visited.size >= 8)
                throw new Error(t("This local conversation is unavailable or inaccessible."));
              visited.add(canonicalId);
              let leadId: string | undefined;
              const canonicalLead = host.snapshot.session.orchestrationLeadId;
              if (canonicalLead && canonicalLead !== canonicalId) {
                const lead = await resolveLocalSessionReference({
                  locator: {
                    kind: "host",
                    environmentId: host.machine.environmentId,
                    sessionId: canonicalLead,
                  },
                });
                leadId = (await displayShell(lead)) ?? undefined;
                if (!stillCurrent()) return null;
              }
              // A delegated child's display shell keeps its lineage, so lists, tabs and
              // opening route it to the parent's panel instead of a conversation row.
              const lineage = host.snapshot.session.modelSettings?.[DELEGATION_PARENT_KEY];
              const withLineage = (shell: Session): Session =>
                lineage && shell.modelSettings?.[DELEGATION_PARENT_KEY] !== lineage
                  ? {
                      ...shell,
                      modelSettings: { ...shell.modelSettings, [DELEGATION_PARENT_KEY]: lineage },
                    }
                  : shell;
              const local = isLocalSyncMachine(host.machine);
              const existing = openShellOf(host.machine, host.project.id, canonicalId);
              if (existing) {
                if (local) patchLocalHostSession(existing.id, { archived: resolved.archived });
                const healed = withLineage(existing);
                if (existing.orchestrationLeadId !== leadId || healed !== existing) {
                  const relinked = { ...healed, orchestrationLeadId: leadId };
                  const next = local
                    ? saveHostSessionBinding(relinked, hostSessionBinding(existing)!)
                    : relinked;
                  setSessions((sessions) =>
                    sessions.map((entry) =>
                      entry.id === existing.id
                        ? {
                            ...entry,
                            orchestrationLeadId: next.orchestrationLeadId,
                            modelSettings: next.modelSettings,
                          }
                        : entry,
                    ),
                  );
                }
                return existing.id;
              }
              assertReferenceProjectVisible(resolved.cwd);
              if (!local) {
                const scope = remoteScope(host.machine, host.project);
                assertReferenceProjectVisible(scope.cwd);
                const blank = newDefaultSession(scope.cwd);
                // Subagent discovery adopts a child under the Host's own id. Any other tab keeps an
                // id of its own, because two computers can hold the same session id.
                const shell = withLineage({
                  ...blank,
                  ...scope,
                  id:
                    lineage && !getSessions().some((entry) => entry.id === canonicalId)
                      ? canonicalId
                      : blank.id,
                  title: resolved.title,
                  ...(leadId ? { orchestrationLeadId: leadId } : {}),
                });
                rememberRemoteSession(shell.id, canonicalId);
                setSessions((sessions) => [...sessions, shell]);
                return shell.id;
              }
              // A local session's shell carries the Host's own id.
              const shell = saveHostSessionBinding(
                withLineage({
                  ...newDefaultSession(host.project.cwd),
                  id: canonicalId,
                  title: resolved.title,
                  ...(leadId ? { orchestrationLeadId: leadId } : {}),
                }),
                {
                  kind: "local-host",
                  machineId: host.machine.id,
                  environmentId: host.machine.environmentId,
                  projectId: host.project.id,
                  sessionId: canonicalId,
                  authorityGeneration: host.snapshot.authorityGeneration ?? null,
                  created: true,
                },
              );
              patchLocalHostSession(shell.id, { archived: resolved.archived });
              setSessions((sessions) => [...sessions, shell]);
              return shell.id;
            };
            const shellId = await displayShell(target);
            if (!shellId || !stillCurrent()) return;
            id = shellId;
            let child = await owner.ensureOpenSession(id);
            if (!stillCurrent()) return;
            if (!child || child.inboxAsk)
              throw new Error(t("This local conversation is unavailable or inaccessible."));
            hostSession = child;
            // Delegation records contain Host IDs. Resolve missing ancestors on the same
            // authorized Host before handing their display ID to workspace navigation.
            for (let depth = 0; depth < 2; depth++) {
              const lineage = delegationParentOf(child);
              if (!lineage) break;
              const childProjectId = isLocalSyncMachine(machine)
                ? hostSessionBinding(child)?.projectId
                : snapshot.projectId;
              let parentId = openShellOf(machine, snapshot.projectId, lineage.parentSessionId)?.id;
              if (
                !parentId &&
                isLocalSyncMachine(machine) &&
                !hostSessionBinding({ id: lineage.parentSessionId })
              ) {
                const native = await owner.ensureOpenSession(lineage.parentSessionId);
                if (!stillCurrent()) return;
                if (native && !hostSessionBinding(native) && isDelegatedChildOf(child, native))
                  parentId = native.id;
              }
              if (!parentId) {
                const resolved = await resolveLocalSessionReference({
                  locator: {
                    kind: "host",
                    environmentId: machine.environmentId,
                    sessionId: lineage.parentSessionId,
                  },
                });
                if (!stillCurrent()) return;
                if (
                  resolved.locator.sessionId !== lineage.parentSessionId ||
                  resolved.host?.machine.environmentId !== machine.environmentId ||
                  resolved.host.machine.id !== machine.id ||
                  resolved.host?.project.id !== childProjectId
                )
                  throw new Error(t("This local conversation is unavailable or inaccessible."));
                parentId = (await displayShell(resolved)) ?? undefined;
              }
              if (!parentId || !stillCurrent()) return;
              const parent = await owner.ensureOpenSession(parentId);
              if (!stillCurrent()) return;
              if (!parent || parent.inboxAsk || !isDelegatedChildOf(child, parent))
                throw new Error(t("This local conversation is unavailable or inaccessible."));
              assertReferenceProjectVisible(parent.cwd);
              delegatedRootId = parent.id;
              child = parent;
            }
            if (delegationParentOf(child))
              throw new Error(t("This local conversation is unavailable or inaccessible."));
          } else if (reference.turnId) {
            const session = await getSession(id);
            if (!stillCurrent()) return;
            if (
              !session?.blocks.some(
                (block) =>
                  block.id === reference.turnId &&
                  block.role === "user" &&
                  !block.internal &&
                  !block.draft,
              )
            )
              throw new Error(
                t(
                  "The cited turn is unavailable. Open the conversation without the turn reference.",
                ),
              );
          }
          const session = hostSession ?? (await owner.ensureOpenSession(id));
          if (!stillCurrent()) return;
          if (!session || session.inboxAsk)
            throw new Error(t("This local conversation is unavailable or inaccessible."));
          if (!target.host && hostSessionBinding(session))
            throw new Error(t("This local conversation is unavailable or inaccessible."));
          assertReferenceProjectVisible(target.cwd);
          const delegated = !!delegationParentOf(session);
          const worker =
            !delegated && !!session.orchestrationLeadId && session.orchestrationLeadId !== id;
          if (worker && !owner.onOpenWorkerDetails)
            throw new Error(t("This local conversation is unavailable or inaccessible."));
          const source = owner.activeSessionId();
          owner.showSessions();
          const opening =
            options?.beside && !delegated && !worker && source && source !== id
              ? owner.onOpenSessionsSideBySide([source, id], {
                  isCurrent: referenceCurrent,
                  requireAll: true,
                })
              : owner.onSelectHistorySession(delegatedRootId ?? id, {
                  isCurrent: referenceCurrent,
                });
          const delegatedCurrent = owner.workspaceNavigation.captureRequest?.() ?? (() => true);
          const opened = await opening;
          const openingCurrent = () => referenceCurrent() && delegatedCurrent();
          if (!openingCurrent()) return;
          if (!opened)
            throw new Error(t("This local conversation is unavailable or inaccessible."));
          if (delegatedRootId) requestViewDelegated(delegatedRootId, id);
          if (delegated) return;
          if (worker && owner.onOpenWorkerDetails) {
            // History navigation focuses the lead. The existing worker owner opens
            // the read-only transcript tab and reuses it when already present.
            const workerOpened = await owner.onOpenWorkerDetails(session, openingCurrent);
            if (!openingCurrent()) return;
            if (!workerOpened)
              throw new Error(t("This local conversation is unavailable or inaccessible."));
          }
          if (reference.turnId && openingCurrent()) requestTranscriptJump(id, reference.turnId);
        }),
      }) satisfies LocalSessionReferenceNavigation,
    [privacy],
  );
  useSessionLinkActivation(navigation);
  return navigation;
}

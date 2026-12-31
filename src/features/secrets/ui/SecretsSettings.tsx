import { useEffect, useMemo, useState } from "react";
import { useT } from "../../../shared/i18n";
import { formatArchiveDate } from "../../../shared/i18n/format";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { RefreshCw, Trash2 } from "../../../shared/ui/icons";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { StatusText } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import {
  SettingsHostFailure,
  SettingsHostNotice,
  SettingsHostPicker,
  useSettingsHostScope,
  type SettingsHostScope,
} from "../../connections/public/settingsHosts";
import { remotePath } from "../../connections/public/remoteProjects";
import { isProjectLockedIn, type LockSnapshot } from "../../group-lock/public/lockState";
import { getGroupLockView } from "../../group-lock/public/projectLock";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { useOwnerSecrets } from "../hooks/useOwnerSecrets";
import { secretsClient, type OwnerSecret } from "../model/secretsClient";
import { filterSecretGroups, groupSecretsByProject } from "../model/secretsGroups";

/** Past this many projects the groups start collapsed and a collapse/expand-all toggle appears. */
const MANY_PROJECTS = 3;

/** Settings > Secrets: credentials agents asked for in chat, per project, removable here. */
export function SecretsSettings() {
  const t = useT();
  const scope = useSettingsHostScope();
  const hostId = scope.selected?.id;
  return (
    <div className="settings-topics">
      <SettingsHostPicker scope={scope} />
      {/* Only a connected machine reaches the inventory; any other state is reported instead. */}
      {hostId ? (
        <OwnerSecretsInventory key={hostId} hostId={hostId} scope={scope} />
      ) : (
        <SettingsHostNotice scope={scope} lead={t("Could not load saved secrets.")} />
      )}
    </div>
  );
}

function isSecretConcealed(
  snapshot: LockSnapshot,
  machine: SettingsHostScope["selected"],
  cwd: string | undefined,
): boolean {
  if (cwd) {
    const path = machine && !machine.localHost ? remotePath(machine.environmentId, cwd) : cwd;
    return isProjectLockedIn(snapshot, path);
  }
  // While any group is locked or hidden, unresolved projects cannot be proven visible.
  return snapshot.lockedGroupIds.size > 0;
}

/** Host identity owns both inventory and any open removal confirmation. */
function OwnerSecretsInventory({ hostId, scope }: { hostId: string; scope: SettingsHostScope }) {
  const t = useT();
  const client = useMemo(() => secretsClient(hostId), [hostId]);
  const { state, reloading, reload } = useOwnerSecrets(client);
  const [removedRefs, setRemovedRefs] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  /** Groups the owner opened or closed by hand; reset whenever the search changes. */
  const [openChoices, setOpenChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const lock = useLockSnapshot();
  const { confirm, dialog } = useConfirm();
  const machine = scope.selected;
  // A failed project read leaves some secrets unnamed; under a lock they stay concealed.
  const unresolvedProjects =
    state.status === "ready" &&
    state.projectsFailed &&
    state.secrets.some((secret) => !state.projectPaths.has(secret.projectId));
  const hiddenByUnresolvedProjects = unresolvedProjects && lock.lockedGroupIds.size > 0;
  const groups = useMemo(() => {
    if (state.status !== "ready") return [];
    const removed = new Set(removedRefs);
    const visible = state.secrets.filter(
      (secret) =>
        !removed.has(secret.secretRef) &&
        !isSecretConcealed(lock, machine, state.projectPaths.get(secret.projectId)),
    );
    return groupSecretsByProject(visible, state.projectNames);
  }, [state, lock, machine, removedRefs]);
  const [clock, setClock] = useState(Date.now);
  const now = state.status === "ready" ? Math.max(clock, state.loadedAt) : clock;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refresh expiry labels at the next deadline or after sleep, without rereading the Host.
  useEffect(() => {
    let next = Infinity;
    for (const group of groups) {
      for (const { expiresAt } of group.secrets) {
        if (expiresAt !== null && expiresAt > now) next = Math.min(next, expiresAt);
      }
    }
    if (!Number.isFinite(next)) return;
    const wake = () => setClock(Date.now());
    const timer = setTimeout(wake, Math.max(0, Math.min(next - Date.now(), 2147483647)));
    window.addEventListener("focus", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", wake);
    };
  }, [groups, now]);
  const searching = query.trim() !== "";
  const shown = useMemo(() => filterSecretGroups(groups, query), [groups, query]);
  const totalSecrets = groups.reduce((count, group) => count + group.secrets.length, 0);
  const searchable = groups.length > 1 || totalSecrets >= 4 || searching;
  const many = shown.length > MANY_PROJECTS;
  // A search opens every match; otherwise a short list is open and a long one starts collapsed.
  const isOpen = (projectId: string) => openChoices.get(projectId) ?? (searching || !many);
  const allOpen = shown.every((group) => isOpen(group.projectId));
  const changeQuery = (next: string) => {
    setQuery(next);
    setOpenChoices(new Map());
  };

  const remove = async (secret: OwnerSecret, project: string, projectCwd: string | undefined) => {
    if (isSecretConcealed(getGroupLockView().lock, machine, projectCwd)) return;
    const values = { p0: secret.name, p1: project };
    const removed = await confirm({
      title: t("Remove secret?"),
      message:
        machine && !machine.localHost
          ? t(
              "{p0} is deleted from {p2} and agents in {p1} can no longer use it. Agents can ask for it again.",
              { ...values, p2: machine.name },
            )
          : t(
              "{p0} is deleted from this device and agents in {p1} can no longer use it. Agents can ask for it again.",
              values,
            ),
      confirmLabel: t("Remove"),
      pendingLabel: t("Removing…"),
      onConfirm: async () => {
        if (isSecretConcealed(getGroupLockView().lock, machine, projectCwd)) {
          throw new Error(t("Could not remove the secret."));
        }
        try {
          await client.revoke(secret.secretRef);
        } catch {
          // The dialog stays open and shows this once; never render a credential RPC payload.
          throw new Error(t("Could not remove the secret."));
        }
      },
    });
    if (removed) {
      setRemovedRefs((current) => [...current, secret.secretRef]);
      reload();
    }
  };

  if (state.status === "loading")
    return <SettingsFeedback state="loading">{t("Loading…")}</SettingsFeedback>;
  if (state.status === "error")
    return (
      <SettingsHostFailure
        scope={scope}
        message={[t("Could not load saved secrets."), state.reason].filter(Boolean).join(" ")}
        revoked={state.revoked}
        onRetry={reload}
      />
    );
  return (
    <div className="settings-topics">
      {unresolvedProjects ? (
        <SettingsFeedback
          state="warning"
          action={{ label: t("Retry"), pending: reloading, onClick: reload }}
        >
          {hiddenByUnresolvedProjects
            ? t("Could not load project details, so some secrets are not shown.")
            : t("Could not load project details. Projects are listed by ID.")}
        </SettingsFeedback>
      ) : null}
      {groups.length === 0 ? (
        hiddenByUnresolvedProjects ? null : (
          <EmptyState
            context="panel"
            kind="empty"
            illustration="locked"
            title={t("No saved secrets")}
            description={t(
              "Agents ask for credentials in the chat. Secrets you save there appear here.",
            )}
          />
        )
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {searchable ? (
              <div className="min-w-0 flex-1 basis-56">
                <SearchInput
                  appearance="field"
                  aria-label={t("Search secrets or projects")}
                  placeholder={t("Search secrets or projects")}
                  value={query}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => changeQuery(event.target.value)}
                />
              </div>
            ) : null}
            {many ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setOpenChoices(new Map(shown.map((group) => [group.projectId, !allOpen])))
                }
              >
                {allOpen ? t("Collapse all") : t("Expand all")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Refresh")}
              tooltip={t("Refresh")}
              loading={reloading}
              onClick={reload}
            >
              <RefreshCw className="icon-sm" />
            </Button>
          </div>
          {shown.length === 0 ? (
            <EmptyState
              size="inline"
              kind="filtered"
              description={t("No results")}
              resetLabel={t("Clear search")}
              onReset={() => changeQuery("")}
            />
          ) : null}
          {shown.map((group) => (
            <Disclosure
              key={group.projectId}
              variant="plain"
              summary={group.title}
              textSize="body"
              tone="primary"
              weight="medium"
              count={group.secrets.length}
              countLabel={t("{p0} secrets", { p0: group.secrets.length })}
              open={isOpen(group.projectId)}
              onOpenChange={(open) =>
                setOpenChoices((current) => new Map(current).set(group.projectId, open))
              }
            >
              <Group title={null}>
                {group.secrets.map((secret) => {
                  const expired = secret.expiresAt !== null && secret.expiresAt <= now;
                  const note = [
                    secret.purpose,
                    secret.expiresAt === null || expired
                      ? ""
                      : t("Expires {p0}", { p0: formatArchiveDate(secret.expiresAt) }),
                  ]
                    .filter(Boolean)
                    .join(", ");
                  const saved = t("Saved {p0}", { p0: formatArchiveDate(secret.createdAt) });
                  return (
                    <Row
                      key={secret.secretRef}
                      label={
                        <span className="flex min-w-0 flex-col">
                          <span className="inline-flex min-w-0 items-center gap-2">
                            <Text size="secondary" weight="medium" tone="primary" truncate>
                              {secret.name}
                            </Text>
                            {expired ? (
                              <StatusText tone="needs-you">{t("Expired")}</StatusText>
                            ) : null}
                          </span>
                          {/* Agent-written purposes can be long (URLs, sentences): wrap, never clip. */}
                          {note ? (
                            <Text as="span" size="caption" tone="muted" leading="normal">
                              {note}
                            </Text>
                          ) : null}
                        </span>
                      }
                    >
                      <Tooltip label={saved}>
                        <Text size="caption" tone="muted" className="shrink-0 tabular-nums">
                          <span className="sr-only">{saved}</span>
                          <span aria-hidden="true">{formatArchiveDate(secret.createdAt)}</span>
                        </Text>
                      </Tooltip>
                      <Button
                        size="sm"
                        variant="ghost"
                        tone="danger"
                        iconOnly
                        label={t("Remove")}
                        tooltip={t("Remove")}
                        onClick={() =>
                          remove(
                            secret,
                            group.title,
                            state.projectPaths.get(secret.projectId),
                          ).catch(() => undefined)
                        }
                      >
                        <Trash2 className="icon-sm" strokeWidth={1.5} />
                      </Button>
                    </Row>
                  );
                })}
              </Group>
            </Disclosure>
          ))}
        </>
      )}
      {dialog}
    </div>
  );
}

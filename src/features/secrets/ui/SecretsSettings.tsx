import { useMemo, useState } from "react";
import { useT } from "../../../shared/i18n";
import { formatArchiveDate } from "../../../shared/i18n/format";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { RefreshCw } from "../../../shared/ui/icons";
import { StatusText } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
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
import { groupSecretsByProject } from "../model/secretsGroups";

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
  const lock = useLockSnapshot();
  const { confirm, dialog } = useConfirm();
  const machine = scope.selected;
  const hiddenByUnresolvedProjects =
    state.status === "ready" &&
    state.projectsFailed &&
    lock.lockedGroupIds.size > 0 &&
    state.secrets.some((secret) => !state.projectPaths.has(secret.projectId));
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

  const remove = async (secret: OwnerSecret, project: string, projectCwd: string | undefined) => {
    if (isSecretConcealed(getGroupLockView().lock, machine, projectCwd)) return;
    const removed = await confirm({
      title: t("Remove secret?"),
      message: t(
        "{p0} is deleted from this device and agents in {p1} can no longer use it. Agents can ask for it again.",
        { p0: secret.name, p1: project },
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
  const now = state.loadedAt;
  return (
    <div className="settings-topics">
      {hiddenByUnresolvedProjects ? (
        <SettingsFeedback
          state="warning"
          action={{ label: t("Retry"), pending: reloading, onClick: reload }}
        >
          {t("Could not load saved secrets.")}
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
        groups.map((group, index) => (
          <Group
            key={group.projectId}
            title={group.title}
            action={
              index === 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  label={t("Refresh")}
                  loading={reloading}
                  onClick={reload}
                >
                  <RefreshCw className="icon-sm" />
                </Button>
              ) : undefined
            }
          >
            {group.secrets.map((secret) => {
              const expired = secret.expiresAt !== null && secret.expiresAt <= now;
              return (
                <Row
                  key={secret.secretRef}
                  label={
                    <span className="inline-flex min-w-0 items-center gap-2">
                      {secret.name}
                      {expired ? <StatusText tone="needs-you">{t("Expired")}</StatusText> : null}
                    </span>
                  }
                  descriptionVisible
                  description={[
                    secret.purpose,
                    secret.expiresAt === null || expired
                      ? ""
                      : t("Expires {p0}", { p0: formatArchiveDate(secret.expiresAt) }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <Text size="caption" tone="muted">
                    {t("Saved {p0}", { p0: formatArchiveDate(secret.createdAt) })}
                  </Text>
                  <Button
                    size="sm"
                    variant="ghost"
                    tone="danger"
                    onClick={() =>
                      remove(secret, group.title, state.projectPaths.get(secret.projectId)).catch(
                        () => undefined,
                      )
                    }
                  >
                    {t("Remove")}
                  </Button>
                </Row>
              );
            })}
          </Group>
        ))
      )}
      {dialog}
    </div>
  );
}

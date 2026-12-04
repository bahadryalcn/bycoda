import { useMemo } from "react";
import { useT } from "../../../shared/i18n";
import { formatArchiveDate } from "../../../shared/i18n/format";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../shared/ui/EmptyState";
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
    <div className="flex flex-col gap-4">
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
  const { state, reload } = useOwnerSecrets(client);
  const lock = useLockSnapshot();
  const { confirm, dialog } = useConfirm();
  const machine = scope.selected;
  const groups = useMemo(() => {
    if (state.status !== "ready") return [];
    const visible = state.secrets.filter(
      (secret) => !isSecretConcealed(lock, machine, state.projectPaths.get(secret.projectId)),
    );
    return groupSecretsByProject(visible, state.projectNames);
  }, [state, lock, machine]);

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
    if (removed) reload();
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
  if (groups.length === 0)
    return (
      <EmptyState
        context="panel"
        kind="empty"
        illustration="locked"
        title={t("No saved secrets")}
        description={t(
          "Agents ask for credentials in the chat. Secrets you save there appear here.",
        )}
      />
    );
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <Group key={group.projectId} title={group.title}>
          {group.secrets.map((secret) => (
            <Row
              key={secret.secretRef}
              label={secret.name}
              descriptionVisible
              description={[
                secret.purpose,
                secret.expiresAt === null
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
          ))}
        </Group>
      ))}
      {dialog}
    </div>
  );
}

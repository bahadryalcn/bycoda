import { useQueryClient } from "@tanstack/react-query";
import { t } from "../../../../shared/i18n";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import { Group, Row } from "../../../../shared/ui/settings";
import { Text } from "../../../../shared/ui/Text";
import type { HostProject } from "../../../connections/public/protocol";
import { changePermissions } from "../../model/aiPermissions";
import type { SocialAccount, SocialPermission } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialContentSnapshotKey } from "../../model/socialQuery";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { permissionText } from "./aiPermissionModel";

type AssistantLevel = "none" | "read" | "draft";
const PERMISSIONS: SocialPermission[] = ["read", "draft", "publish", "reply", "message", "comment"];

export function permissionLabels(): { id: SocialPermission; label: string }[] {
  return PERMISSIONS.map((id) => ({ id, label: permissionText(id) }));
}

/**
 * Which projects and whether the assistant may use one account. This connects nothing and sends
 * nothing: how far AI goes is set by the levels above it.
 */
export function AccountAccess({
  client,
  account,
  projects,
  disabledReason,
  onChanged,
}: {
  client: SocialClient;
  account: SocialAccount;
  projects: readonly HostProject[];
  disabledReason?: string;
  /** Settles once the account is read again. */
  onChanged: () => Promise<void>;
}) {
  const cache = useQueryClient();
  const assistantWrite = useAccountWrite(
    t(
      "The assistant's access was not saved. It may have changed meanwhile; check it and try again.",
    ),
  );
  const projectWrite = useAccountWrite(t("The project's access was not saved. Try again."));
  const labels = permissionLabels();
  const assistant =
    account.assistantGrantPending?.permissions ?? account.assistantGrant?.permissions ?? [];
  const assistantLevel: AssistantLevel = assistant.includes("draft")
    ? "draft"
    : assistant.includes("read")
      ? "read"
      : "none";

  const saveAssistant = (level: AssistantLevel) =>
    void assistantWrite
      .write("assistant", () =>
        client.request<SocialAccount>("accounts.assistantGrant", {
          accountId: account.id,
          permissions: level === "draft" ? ["read", "draft"] : level === "read" ? ["read"] : [],
          // The Host refuses the save when the access changed since this version was read.
          expectedVersion: account.assistantGrant?.version ?? null,
        }),
      )
      // A refused save reads the current access again, so the next try starts from it.
      .then(onChanged)
      .catch(() => undefined);
  const saveProject = (projectId: string, permission: SocialPermission, on: boolean) =>
    void projectWrite
      .write(projectId, () =>
        changePermissions(client.request, account.id, projectId, {
          [on ? "add" : "remove"]: [permission],
        })
          // Saved or refused, the boxes show what the Host holds now.
          .finally(onChanged)
          .then(() => true),
      )
      .then((result) => {
        if (result === undefined) return;
        void cache
          .invalidateQueries({ queryKey: socialContentSnapshotKey(client, projectId), exact: true })
          .catch(() => undefined);
      })
      .catch(() => undefined);

  return (
    <Group
      title={t("Who can use this account")}
      feedback={
        projectWrite.failureTitle ? (
          <InlineError details={projectWrite.details}>{projectWrite.failureTitle}</InlineError>
        ) : null
      }
    >
      <Row
        label={t("The assistant")}
        feedback={
          assistantWrite.failureTitle ? (
            <InlineError details={assistantWrite.details}>
              {assistantWrite.failureTitle}
            </InlineError>
          ) : account.assistantGrantPending ? (
            <InlineError live="off">
              {t(
                "The assistant has no access until voice chat on the other device ends it. Open that device and choose the access again.",
              )}
            </InlineError>
          ) : null
        }
      >
        <Select
          label={t("The assistant")}
          hideLabel
          value={assistantLevel}
          disabled={!!disabledReason || assistantWrite.is("assistant")}
          options={[
            { value: "none", label: t("No access") },
            { value: "read", label: t("Reads") },
            { value: "draft", label: t("Reads and prepares drafts") },
          ]}
          onValueChange={(next) => saveAssistant(next as AssistantLevel)}
        />
      </Row>
      {projects.length ? (
        projects.map((project) => {
          const granted = account.grants[project.id] ?? [];
          const busy = projectWrite.is(project.id);
          return (
            <Disclosure
              key={project.id}
              variant="row"
              summary={
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-(--space-2)">
                  <span>{project.name}</span>
                  <Text as="span" size="caption" tone="muted">
                    {granted.length === labels.length
                      ? t("Everything")
                      : granted.length
                        ? labels
                            .filter(({ id }) => granted.includes(id))
                            .map(({ label }) => label)
                            .join(", ")
                        : t("No access")}
                  </Text>
                </span>
              }
            >
              <div className="px-(--ui-row-inset-inline) py-(--ui-row-inset-block)">
                <FieldGroup
                  legend={t("What {p0} may do with this account", { p0: project.name })}
                  layout="row"
                  disabled={!!disabledReason || busy}
                >
                  {labels.map(({ id, label }) => (
                    <Checkbox
                      key={id}
                      label={label}
                      size="secondary"
                      checked={granted.includes(id)}
                      disabled={!!disabledReason || busy}
                      disabledReason={disabledReason}
                      onChange={(event) => saveProject(project.id, id, event.target.checked)}
                    />
                  ))}
                </FieldGroup>
              </div>
            </Disclosure>
          );
        })
      ) : (
        <Row stacked label={null}>
          <EmptyState size="inline" description={t("There is no project on this computer yet.")} />
        </Row>
      )}
    </Group>
  );
}

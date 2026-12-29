import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Modal } from "../../../../shared/ui/Modal";
import { Select } from "../../../../shared/ui/Select";
import { TextField } from "../../../../shared/ui/TextField";
import type { HostProject } from "../../../connections/public/protocol";
import type { AudienceFilter, SocialList } from "../../model/audience";
import type { SocialAccount, SocialPlatform } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { isFilterEmpty } from "./audienceModel";
import { useFormFooter } from "../../../../shared/ui/FormFooter";
import { useTouched } from "./formFooter";
import { SegmentFilterFields } from "./SegmentFilterFields";
import { presentRemoteError } from "../../../connections/public/remoteFailure";

export type SegmentBuilderProps = {
  client: SocialClient;
  /** The smart list being edited. Omit to create a new one. */
  list?: SocialList;
  /** Optional starting conditions when saving active table filters as a smart list. */
  initialFilter?: AudienceFilter;
  /** Connected accounts, used to surface their platforms first in the platform picker. */
  accounts?: readonly SocialAccount[];
  /** Open project on the People screen; new smart lists belong to it automatically. */
  projectId?: string;
  /** Available projects when no project is open ("All projects"). */
  projects?: readonly HostProject[];
  onClose: () => void;
  onSaved: (list: SocialList) => void;
};

/**
 * Builds or edits a dynamic smart list: a name and at least one condition. The list keeps updating
 * as people change. Editing keeps the smart list's id and project scope; members are never stored.
 */
export function SegmentBuilder({
  client,
  list: existing,
  initialFilter,
  accounts = [],
  projectId,
  projects = [],
  onClose,
  onSaved,
}: SegmentBuilderProps) {
  const [name, setName] = useState(existing?.name ?? "");
  const [filter, setFilter] = useState<AudienceFilter>(() => ({
    ...(existing?.filter ?? initialFilter),
  }));
  const needsProjectField = !existing && !projectId && projects.length > 0;
  const [selectedProjectId, setSelectedProjectId] = useState(
    needsProjectField && projects.length === 1 ? projects[0]!.id : "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { touched, touch } = useTouched();

  const connectedPlatforms: SocialPlatform[] = [
    ...new Set(accounts.map((account) => account.platform)),
  ];
  const nameReason = name.trim() ? undefined : t("Enter a name for the smart list.");
  const projectReason =
    needsProjectField && !selectedProjectId ? t("Choose a project.") : undefined;
  const saveReason =
    nameReason ??
    projectReason ??
    (isFilterEmpty(filter) ? t("Add at least one condition.") : undefined);

  async function save() {
    if (saveReason) return;
    const projectIds = existing
      ? existing.projectIds
      : projectId
        ? [projectId]
        : selectedProjectId
          ? [selectedProjectId]
          : [];
    setSaving(true);
    setError(undefined);
    try {
      const list = await client.lists.save({
        ...(existing ? { id: existing.id } : {}),
        name: name.trim(),
        kind: "dynamic",
        filter,
        projectIds,
      });
      onSaved(list);
      onClose();
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
    } finally {
      setSaving(false);
    }
  }

  const footer = useFormFooter({
    saving,
    error,
    blockedReason: saveReason,
    saveLabel: t("Save smart list"),
    onSave: () => void save().catch(() => undefined),
    onCancel: onClose,
  });

  return (
    <Modal
      title={existing ? t("Edit smart list") : t("New smart list")}
      description={t(
        "A smart list shows everyone who matches these conditions, and updates by itself.",
      )}
      onClose={() => {
        if (!saving) onClose();
      }}
      size="lg"
      {...footer}
    >
      <div className="audience-stack">
        <TextField
          label={t("Smart list name")}
          value={name}
          disabled={saving}
          error={touched("name") ? nameReason : undefined}
          onBlur={() => touch("name")}
          onChange={(event) => setName(event.target.value)}
        />
        {needsProjectField ? (
          <Select
            label={t("Project")}
            value={selectedProjectId}
            disabled={saving}
            error={touched("project") ? projectReason : undefined}
            options={[
              { value: "", label: t("Choose a project") },
              ...projects.map((project) => ({
                value: project.id,
                label: project.name || project.id,
              })),
            ]}
            onOpen={() => touch("project")}
            onValueChange={(value) => {
              touch("project");
              setSelectedProjectId(value);
            }}
          />
        ) : null}
        <SegmentFilterFields
          value={filter}
          onChange={setFilter}
          connectedPlatforms={connectedPlatforms}
          disabled={saving}
        />
      </div>
    </Modal>
  );
}

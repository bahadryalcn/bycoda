import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Modal } from "../../../../shared/ui/Modal";
import { Select } from "../../../../shared/ui/Select";
import { TextField } from "../../../../shared/ui/TextField";
import type { HostProject } from "../../../connections/public/protocol";
import type { SocialList } from "../../model/audience";
import type { SocialClient } from "../../model/socialClient";
import { useFormFooter } from "../../../../shared/ui/FormFooter";
import { useTouched } from "./formFooter";
import { presentRemoteError } from "../../../connections/public/remoteFailure";

export type ListDialogProps = {
  client: SocialClient;
  /** The list being renamed. Omit to create a new one. */
  list?: SocialList;
  /** Open project on the People screen; new lists belong to it automatically. */
  projectId?: string;
  /** Available projects when no project is open ("All projects"). */
  projects?: readonly HostProject[];
  onClose: () => void;
  onSaved: (list: SocialList) => void;
};

/** A static list: people are added to it explicitly from the table or a rule. Renaming keeps its people. */
export function ListDialog({
  client,
  list: existing,
  projectId,
  projects = [],
  onClose,
  onSaved,
}: ListDialogProps) {
  const [name, setName] = useState(existing?.name ?? "");
  const needsProjectField = !existing && !projectId && projects.length > 0;
  const [selectedProjectId, setSelectedProjectId] = useState(
    needsProjectField && projects.length === 1 ? projects[0]!.id : "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { touched, touch } = useTouched();
  const nameReason = name.trim() ? undefined : t("Enter a name for the list.");
  const projectReason =
    needsProjectField && !selectedProjectId ? t("Choose a project.") : undefined;
  const blockedReason = nameReason ?? projectReason;

  async function save() {
    if (blockedReason) return;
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
        kind: "static",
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
    blockedReason,
    saveLabel: existing ? t("Save name") : t("Create list"),
    onSave: () => void save().catch(() => undefined),
    onCancel: onClose,
  });

  return (
    <Modal
      title={existing ? t("Rename list") : t("New list")}
      description={
        existing
          ? t("The people in this list stay in it.")
          : t("Add people to it from the table after you create it.")
      }
      onClose={() => {
        if (!saving) onClose();
      }}
      {...footer}
    >
      <div className="audience-stack">
        <TextField
          label={t("List name")}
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
      </div>
    </Modal>
  );
}

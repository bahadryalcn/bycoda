import { getLocale, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Pencil, Trash2 } from "../../../../shared/ui/icons";
import { ModalActions } from "../../../../shared/ui/Modal";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import type { HostProject } from "../../../connections/public/protocol";

/** The project a record belongs to. `anyLabel` adds the choice of no project. */
export function ProjectField({
  projects,
  value,
  anyLabel,
  disabled,
  onChange,
}: {
  projects: readonly HostProject[];
  value: string;
  anyLabel?: string;
  disabled: boolean;
  onChange: (projectId: string) => void;
}) {
  const known = !value || projects.some((project) => project.id === value);
  return (
    <SearchableSelect
      label={t("Project")}
      value={value}
      disabled={disabled}
      options={[
        ...(anyLabel ? [{ value: "", label: anyLabel }] : []),
        ...projects.map((project) => ({ value: project.id, label: project.name })),
        ...(known ? [] : [{ value, label: t("Unknown project") }]),
      ]}
      onChange={onChange}
      searchLocale={getLocale()}
    />
  );
}

/** The edit and delete actions at the end of a record's row. */
export function RecordActions({
  name,
  disabledReason,
  onEdit,
  onDelete,
}: {
  name: string;
  /** Why the record cannot be changed now; undefined while it can. */
  disabledReason?: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Edit {p0}", { p0: name })}
        disabled={!!disabledReason}
        disabledReason={disabledReason}
        onClick={onEdit}
      >
        <Pencil className="icon-sm" aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Delete {p0}", { p0: name })}
        disabled={!!disabledReason}
        disabledReason={disabledReason}
        onClick={onDelete}
      >
        <Trash2 className="icon-sm" aria-hidden />
      </Button>
    </>
  );
}

/** Cancel and Save of a record dialog. A failed save keeps the dialog open with its input. */
export function RecordDialogActions({
  failureTitle,
  details,
  blocked,
  saving,
  onCancel,
  onSave,
}: {
  /** The last save that failed. */
  failureTitle?: string;
  details?: string;
  /** What is still missing. */
  blocked?: string;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <ModalActions
      start={failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : undefined}
      reason={failureTitle ? undefined : blocked}
    >
      <Button variant="ghost" disabled={saving} onClick={onCancel}>
        {t("Cancel")}
      </Button>
      <Button
        variant="primary"
        loading={saving}
        disabled={!!blocked}
        disabledReason={failureTitle ? blocked : undefined}
        onClick={onSave}
      >
        {t("Save")}
      </Button>
    </ModalActions>
  );
}

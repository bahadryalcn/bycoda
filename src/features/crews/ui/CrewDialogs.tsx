import { t, useLocale } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import type { CrewDefinition } from "../model/crew";
import type { useProjectCrews } from "../model/crewClient";
import { saveCrewAppearance } from "../model/crewAppearance";

export { CrewEditDialog } from "./CrewEditor";

export { CrewTaskDialog as StartCrewDialog } from "./CrewTaskDialog";

export function CrewDeleteDialog({
  state,
  crew,
  activeWork,
  changed,
  onClose,
}: {
  state: ReturnType<typeof useProjectCrews>;
  crew: CrewDefinition;
  activeWork: number;
  changed?: boolean;
  onClose: () => void;
}) {
  useLocale();
  return (
    <ConfirmDialog
      request={{
        title: t("Delete {p0}?", { p0: crew.name }),
        message: t("The crew definition is removed. Library members are kept."),
        confirmLabel: t("Delete crew"),
        confirmDisabled: changed || activeWork > 0,
        body: changed ? (
          <Alert tone="warning">
            {t("This crew changed or was removed. Close and review it again.")}
          </Alert>
        ) : activeWork > 0 ? (
          <Alert tone="warning">{t("Stop this crew's running work before deleting it.")}</Alert>
        ) : undefined,
        onConfirm: async () => {
          if (changed || activeWork > 0) return;
          await state.call("crews.delete", {
            definitionId: crew.id,
            expectedUpdatedAt: crew.updatedAt,
          });
          saveCrewAppearance(crew.id, { icon: undefined, color: undefined });
        },
      }}
      onSettle={onClose}
    />
  );
}

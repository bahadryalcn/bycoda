import { useId, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import type { HostProject } from "../../../connections/public/protocol";
import { permissionText, type AccessGrant, type AccessOffer } from "./aiPermissionModel";

/**
 * Asks which projects get new access when an account is used by more than one of them. It names the
 * account, the project and what is added, and saves nothing itself. An account with one possible
 * project starts chosen; between several nothing is chosen for the owner.
 */
export function AccessDialog({
  title,
  offers,
  projects,
  onSave,
  onClose,
}: {
  title: string;
  offers: readonly AccessOffer[];
  projects: readonly HostProject[];
  onSave: (grants: AccessGrant[]) => void;
  onClose: () => void;
}) {
  const reasonId = useId();
  const [chosen, setChosen] = useState<readonly AccessGrant[]>(() =>
    offers.flatMap(({ options }) => (options.length === 1 ? options : [])),
  );
  const reason = chosen.length ? undefined : t("Choose at least one project.");
  return (
    <Modal
      size="sm"
      title={title}
      onClose={onClose}
      footer={
        <ModalActions reason={reason} reasonId={reasonId}>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!!reason}
            aria-describedby={reason ? reasonId : undefined}
            onClick={() => onSave([...chosen])}
          >
            {t("Save")}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-(--space-4)">
        {offers.map((offer) => (
          <FieldGroup
            key={offer.id}
            legend={t("Which projects may do this on {p0}?", { p0: offer.name })}
          >
            {offer.options.map((option) => (
              <Checkbox
                key={option.projectId}
                label={
                  projects.find((project) => project.id === option.projectId)?.name ??
                  option.projectId
                }
                description={t("Adds: {p0}", { p0: option.add.map(permissionText).join(", ") })}
                checked={chosen.includes(option)}
                onChange={(event) =>
                  setChosen(
                    event.target.checked
                      ? [...chosen, option]
                      : chosen.filter((item) => item !== option),
                  )
                }
              />
            ))}
          </FieldGroup>
        ))}
      </div>
    </Modal>
  );
}

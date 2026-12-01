import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { openAiStudio } from "../../../model/aiStudio";
import type { DesignKind } from "../../../model/designs";

/** Opens the AI studio at one kind, from Appearance or a project's background. */
export function DesignStudioButton({
  kind = "scene",
  project,
  label,
  onApplied,
}: {
  kind?: DesignKind;
  project?: string;
  label?: string;
  onApplied?: () => void;
}) {
  return (
    <Button
      size="sm"
      aria-haspopup="dialog"
      onClick={() => openAiStudio({ kind, project, onApplied })}
    >
      {label ?? t("Create")}
    </Button>
  );
}

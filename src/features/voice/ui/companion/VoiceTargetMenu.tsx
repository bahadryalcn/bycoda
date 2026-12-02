import { useState, type ReactNode } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Popover } from "../../../../shared/ui/Popover";
import { VoiceTargetChip } from "./VoiceTargetChip";
import parts from "./VoiceCompanionParts.module.css";

/** Where voice acts, always visible in the header. It opens the scope and session choices. */
export function VoiceTargetMenu({
  projectPath,
  sessionTitle,
  allProjects,
  children,
}: {
  projectPath?: string;
  sessionTitle?: string;
  allProjects: boolean;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        padding={{ start: "none" }}
        expanded={Boolean(anchor)}
        touchTarget="control"
        aria-haspopup="dialog"
        className={parts.targetTrigger}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        {projectPath || allProjects ? (
          <VoiceTargetChip
            projectPath={projectPath}
            sessionTitle={sessionTitle}
            allProjects={allProjects}
          />
        ) : (
          t("Voice target")
        )}
      </Button>
      {anchor && (
        <Popover
          anchor={anchor}
          kind="dialog"
          aria-label={t("Voice target")}
          variant="panel"
          size="md"
          onDismiss={() => setAnchor(null)}
        >
          <div className={parts.targetChoices}>{children}</div>
        </Popover>
      )}
    </>
  );
}

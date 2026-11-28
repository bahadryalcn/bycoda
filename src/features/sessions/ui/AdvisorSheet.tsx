import { useT } from "../../../shared/i18n";
import { Sheet } from "../../../shared/ui/Sheet";
import { Text } from "../../../shared/ui/Text";
import { advisorPhase } from "../model/activityDock";
import type { Block } from "../model/session";
import { AdvisorStatus } from "./AdvisorRow";
import { AgentMarkdown } from "./AgentMarkdown";

const ADVISOR_PANEL_RESIZE = { min: 360, max: 1200, defaultSize: 544 };

/**
 * The built-in advisor's answer in the session's side panel. The advisor runs inside the main
 * agent's API call, so there is no trail or session behind it: only its state and its text.
 */
export function AdvisorSheet({
  block,
  model,
  busy,
  visible,
  cwd,
  onClose,
  onOpenFile,
}: {
  block: Block;
  model?: string;
  busy: boolean;
  visible: boolean;
  cwd?: string;
  onClose: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const t = useT();
  return (
    <Sheet
      modal={false}
      anchor="container"
      side="end"
      surface="chat"
      resizable={ADVISOR_PANEL_RESIZE}
      open={visible}
      title={model ? t("Advisor: {p0}", { p0: model }) : t("Advisor")}
      closeLabel={t("Close agent panel")}
      escapeScope="[data-session-drop]"
      bodyClassName="font-sans"
      bodyText={{ size: "body" }}
      onClose={onClose}
      headerBelow={<AdvisorStatus status={advisorPhase(block, busy)} />}
    >
      <Text
        as="div"
        size="body"
        tone="inherit"
        className="text-(--transcript-ink-body)"
        data-advisor-sheet
      >
        <AgentMarkdown
          text={block.tool?.detail?.trim() ?? ""}
          revealOnMount={false}
          cwd={cwd}
          onOpenFile={onOpenFile}
        />
      </Text>
    </Sheet>
  );
}

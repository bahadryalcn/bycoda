import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { MessageSquarePlus, PanelRight } from "../../../shared/ui/icons";
import { Sheet } from "../../../shared/ui/Sheet";
import { Text } from "../../../shared/ui/Text";
import { advisorPhase } from "../model/activityDock";
import { requestAddToChat } from "../model/quoteDraft";
import type { Block } from "../model/session";
import { AdvisorStatus } from "./AdvisorRow";
import { AgentMarkdown } from "./AgentMarkdown";
import { SurfaceSelection } from "./SurfaceSelection";

const ADVISOR_PANEL_RESIZE = { min: 360, max: 1200, defaultSize: 544 };

export function AdvisorBody({
  block,
  visible,
  cwd,
  onOpenFile,
}: {
  block: Block;
  visible: boolean;
  cwd?: string;
  onOpenFile?: (path: string) => void;
}) {
  return (
    <SurfaceSelection active={visible} context={block.id} cwd={cwd} className="min-h-0 flex-1">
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
    </SurfaceSelection>
  );
}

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
  onOpenAsTab,
  onOpenFile,
}: {
  block: Block;
  model?: string;
  busy: boolean;
  visible: boolean;
  cwd?: string;
  onClose: () => void;
  onOpenAsTab?: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const t = useT();
  const detail = block.tool?.detail?.trim() ?? "";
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
      headerActions={
        <>
          {onOpenAsTab ? (
            <Button
              iconOnly
              size="sm"
              variant="ghost"
              label={t("Open as tab")}
              tooltip={t("Open this advisor in a workspace tab")}
              onClick={onOpenAsTab}
            >
              <PanelRight className="icon-sm" aria-hidden />
            </Button>
          ) : null}
          {detail ? (
            <Button
              iconOnly
              size="sm"
              variant="ghost"
              label={t("Add to chat")}
              tooltip={t("Quote into chat")}
              onClick={() => requestAddToChat(detail, "quote")}
            >
              <MessageSquarePlus className="icon-sm" aria-hidden />
            </Button>
          ) : null}
        </>
      }
      headerBelow={<AdvisorStatus status={advisorPhase(block, busy)} />}
    >
      <AdvisorBody block={block} visible={visible} cwd={cwd} onOpenFile={onOpenFile} />
    </Sheet>
  );
}

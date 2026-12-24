import type { ReactNode, Ref } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { X } from "../../../../shared/ui/icons";
import type { VoiceToolActivityEntry } from "../../model/voiceToolActivity";
import { VoiceToolActivityList } from "../VoiceToolActivityPanel";
import { VoiceChatTranscript } from "./VoiceChatTranscript";
import type { VoiceChatTurn } from "./voiceCompanionTypes";
import parts from "./VoiceCompanionParts.module.css";

export type VoiceDetailsTab = "conversation" | "actions";

/**
 * What the call screen leaves out, opened on request: the conversation, and what voice started and
 * did. The host places it beside the small companion or at the left of the full screen.
 */
export function VoiceDetailsPanel({
  ref,
  tab,
  turns,
  work,
  hasWork,
  activities,
  onTabChange,
  onStopWaiting,
  onClose,
}: {
  ref?: Ref<HTMLDivElement>;
  tab: VoiceDetailsTab;
  turns: readonly VoiceChatTurn[];
  /** Work voice started; renders nothing while there is none. */
  work?: ReactNode;
  hasWork: boolean;
  activities: readonly VoiceToolActivityEntry[];
  onTabChange: (tab: VoiceDetailsTab) => void;
  onStopWaiting: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div ref={ref} className={parts.details} data-voice-details="">
      <Tabs value={tab} onValueChange={onTabChange} panels="shared">
        <div className={parts.detailsHeader}>
          <TabList
            label={t("Voice details")}
            items={[
              { value: "conversation", label: t("Conversation") },
              { value: "actions", label: t("Actions") },
            ]}
          />
          <Button
            touchTarget="control"
            iconOnly
            shape="pill"
            variant="ghost"
            label={t("Close")}
            onClick={onClose}
          >
            <X className="icon-sm" />
          </Button>
        </div>
        <TabPanel className={parts.detailsBody} data-voice-details-tab={tab}>
          {tab === "conversation" ? (
            turns.length ? (
              <VoiceChatTranscript turns={turns} />
            ) : (
              <EmptyState
                title={t("No messages yet")}
                description={t("Start talking and the transcript appears here.")}
                illustration="chat-empty"
                context="panel"
              />
            )
          ) : hasWork || activities.length ? (
            <div className={parts.detailsActions}>
              {work}
              <VoiceToolActivityList
                touchTarget="control"
                entries={activities}
                onStopWaiting={onStopWaiting}
              />
            </div>
          ) : (
            <EmptyState title={t("No actions yet")} context="panel" />
          )}
        </TabPanel>
      </Tabs>
    </div>
  );
}

import { useState } from "react";
import { AssistantHistory, type HistoryCategory } from "../AssistantHistory";
import { AssistantNotificationRecovery } from "../AssistantNotificationRecovery";
import type { AssistantSnapshot } from "../../../../shared/model/host-contracts/assistant";
import { matches } from "./assistantRoomHelpers";
import { useAssistantRoom } from "./assistantRoomContext";

export function HistoryTab({ snapshot }: { snapshot: AssistantSnapshot }) {
  const room = useAssistantRoom();
  const {
    environmentId,
    assistantRequest,
    projects,
    privacy,
    view,
    query,
    setQuery,
    filter,
    setFilter,
    setDetail,
    onOpenSession,
  } = room;
  const [category, setCategory] = useState<HistoryCategory>("all");

  return (
    <>
      {view === "History" && (
        <>
          <AssistantHistory
            filtered={Boolean(query.trim() || filter)}
            entries={snapshot.activity.filter(
              (item) =>
                matches(query, item.summary, item.kind) && (!filter || item.kind === filter),
            )}
            trendEntries={snapshot.activity}
            showCategories
            category={category}
            onCategoryChange={setCategory}
            onReset={() => {
              setQuery("");
              setFilter("");
              setCategory("all");
            }}
            onOpenSession={onOpenSession}
            onJob={setDetail}
          />
          {environmentId && (
            <AssistantNotificationRecovery
              key={privacy.key}
              projects={projects}
              environmentId={environmentId}
              request={assistantRequest}
            />
          )}
        </>
      )}
    </>
  );
}

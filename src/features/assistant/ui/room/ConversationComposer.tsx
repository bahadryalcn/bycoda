import { t } from "../../../../shared/i18n";
import { AssistantChatComposer } from "./AssistantChat";
import styles from "./Conversation.module.css";
import type { ConversationContext } from "./ConversationTypes";

export function ConversationComposer({
  c,
  onFailure,
}: {
  c: ConversationContext;
  onFailure: (cause: unknown) => void;
}) {
  const { snapshot, threadId, drafts, setDrafts, draftsRef, clearing, pending, supported, send } =
    c;
  const name = snapshot.profile.name;
  return (
    <div className={styles.composer}>
      <AssistantChatComposer
        label={t("Message {p0}", { p0: name })}
        value={threadId ? (drafts[threadId] ?? "") : ""}
        disabled={!threadId}
        pending={pending}
        sendDisabled={clearing || !supported}
        onSend={() => void send().catch(onFailure)}
        onValueChange={(value) => {
          draftsRef.current = { ...draftsRef.current, [threadId]: value };
          setDrafts((current) => ({ ...current, [threadId]: value }));
        }}
      />
    </div>
  );
}

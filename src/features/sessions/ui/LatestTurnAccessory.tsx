import type { ComponentProps } from "react";
import type { Session } from "../model/session";
import { RetryFailedTurn } from "./RetryFailedTurn";
import { SessionReview } from "./SessionReview";

export function LatestTurnAccessory({
  session,
  blocked,
  agentTextSupported,
  onSubmit,
  showReview,
  ...review
}: {
  session: Session;
  blocked: boolean;
  agentTextSupported?: boolean;
  onSubmit: ComponentProps<typeof RetryFailedTurn>["onSubmit"];
  showReview: boolean;
} & ComponentProps<typeof SessionReview>) {
  return (
    <>
      <RetryFailedTurn
        session={session}
        blocked={blocked}
        agentTextSupported={agentTextSupported}
        onSubmit={onSubmit}
      />
      {showReview ? <SessionReview {...review} /> : null}
    </>
  );
}

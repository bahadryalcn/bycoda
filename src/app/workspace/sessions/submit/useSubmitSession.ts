import { useCallback } from "react";
import { waitForRemoteSessionActions } from "../../../../features/connections/public/remoteSessionActions";
import type { Attachment } from "../../../../features/sessions/model/session";
import type { SubmissionAcceptance } from "../../../model/submissionAcceptance";
import type { Submit, SubmitOptions } from "../../helpers/types";
import { routeSubmitSession } from "./submitRouting";
import { showSubmitNotice } from "./submitNotice";
import type { SubmitDeps, SubmitInput } from "./submitTypes";
import { t } from "../../../../shared/i18n";

/**
 * `submitSession` and `onSubmit` for the workspace composer. Sending is the Host's job: the
 * message goes to the open session pane's Host actions (see `submitRouting`).
 */
export function useSubmitSession(deps: SubmitDeps) {
  const {
    refs,
    workspaceNavigation: { isSwitching },
  } = deps;

  const submitSession = useCallback(
    (
      sessionId: string,
      text: string,
      attachments: Attachment[] = [],
      options?: SubmitOptions,
    ): SubmissionAcceptance => {
      const input: SubmitInput = { sessionId, text, attachments, options };
      return routeSubmitSession({ refs }, input);
    },
    [refs],
  );

  // For callers that open the conversation themselves and wait for the result: the pane that
  // sends may still be opening. Never for a composer, which would clear its draft too early.
  const submitWhenOpen = useCallback(
    async (...args: Parameters<Submit>): Promise<boolean> => {
      await waitForRemoteSessionActions(args[0]);
      return submitSession(...args);
    },
    [submitSession],
  );

  // Interactive callers use the immediate result to clear their composer. The
  // queued-launch receiver uses submitSession to await the actual acceptance.
  const onSubmit = useCallback(
    (...args: Parameters<Submit>): boolean => {
      // Reject before async preparation can make the composer clear its draft.
      if (isSwitching(args[0])) {
        showSubmitNotice(args[0], t("The workspace is switching. Send again in a moment."));
        return false;
      }
      const result = submitSession(...args);
      if (typeof result === "boolean") return result;
      // Deferred errors have already been displayed by the Host path.
      void result.catch((error) => {
        console.warn("App operation failed", error);
      });
      return true;
    },
    [submitSession, isSwitching],
  );

  return { submitSession, submitWhenOpen, onSubmit };
}

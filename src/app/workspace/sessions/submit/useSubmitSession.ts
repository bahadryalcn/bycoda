import { useCallback } from "react";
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

  return { submitSession, onSubmit };
}

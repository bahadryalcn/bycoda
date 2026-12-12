import { createContext } from "react";
import { openExternal } from "../../../platform/tauri/openExternal";
import { t } from "../../../shared/i18n/git";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { setGitFeedback } from "../model/gitPanelState";

/**
 * Opens a branch's pull request (its URL) in the app's pull request panel. The shell provides it
 * around Source Control and returns false when no session can show the review.
 */
type OpenPanel = (url: string) => false | void;
export const PullRequestOpenContext = createContext<OpenPanel | null>(null);

/** Keep external link failures visible in the repository that initiated the action. */
export function openPullRequestLink(cwd: string, url: string, openPanel?: OpenPanel | null) {
  if (openPanel && openPanel(url) !== false) return;
  void openExternal(url).catch((error) =>
    setGitFeedback(cwd, {
      kind: "error",
      get title() {
        return t("Could not open the link");
      },
      detail: presentRemoteError(error, { explicit: true }),
    }),
  );
}

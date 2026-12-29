import type { t as appT } from "../../../shared/i18n";

/**
 * Button labels of owner prompts come from the native side as English text. The fixed set the
 * app sends is translated here; any other text passes through unchanged.
 */
export function ownerPromptLabel(t: typeof appT, label: string): string {
  switch (label) {
    case "Allow":
      return t("Allow");
    case "Allow this read":
      return t("Allow this read");
    case "Allow this application":
      return t("Allow this application");
    case "Approve exact delegation":
      return t("Approve exact delegation");
    case "Approve exact operation":
      return t("Approve exact operation");
    case "Approve this exact operation":
      return t("Approve this exact operation");
    case "Approve this exact action":
      return t("Approve this exact action");
    case "Approve this operation":
      return t("Approve this operation");
    case "Approve this tool":
      return t("Approve this tool");
    case "Cancel":
      return t("Cancel");
    case "Rebuild protection":
      return t("Rebuild protection");
    case "Run this exact command":
      return t("Run this exact command");
    case "Save secret":
      return t("Save secret");
    default:
      return label;
  }
}

/**
 * The consequence notice of an application operation approval comes from the native side as a
 * fixed English sentence. The set the app sends is translated here; any other text passes through.
 */
export function ownerApprovalNotice(t: typeof appT, notice: string): string {
  switch (notice) {
    case "This runs the listed Social operations as you, in order. They can let AI publish or reply without asking again, change which projects use an account, publish content, or delete data. Check every account, permission and text above.":
      return t(
        "This runs the listed Social operations as you, in order. They can let AI publish or reply without asking again, change which projects use an account, publish content, or delete data. Check every account, permission and text above.",
      );
    case "Share visible text and link labels from the single open Chrome tab at this origin with the agent once. The tab keeps its focus and position.\nAccess to an existing Chrome tab requires remote debugging at chrome://inspect/#remote-debugging. A connected debugger can access signed-in pages. Allow only trusted connections and turn debugging off when finished. Bycoda Browser works separately without this setting.":
      return t(
        "Share visible text and link labels from the single open Chrome tab at this origin with the agent once. The tab keeps its focus and position.\nAccess to an existing Chrome tab requires remote debugging at chrome://inspect/#remote-debugging. A connected debugger can access signed-in pages. Allow only trusted connections and turn debugging off when finished. Bycoda Browser works separately without this setting.",
      );
    case "Fetch one document link from the approved Chrome origin using your signed-in session and save it in the listed folder. The file is untrusted.\nAccess to an existing Chrome tab requires remote debugging at chrome://inspect/#remote-debugging. A connected debugger can access signed-in pages. Allow only trusted connections and turn debugging off when finished. Bycoda Browser works separately without this setting.":
      return t(
        "Fetch one document link from the approved Chrome origin using your signed-in session and save it in the listed folder. The file is untrusted.\nAccess to an existing Chrome tab requires remote debugging at chrome://inspect/#remote-debugging. A connected debugger can access signed-in pages. Allow only trusted connections and turn debugging off when finished. Bycoda Browser works separately without this setting.",
      );

    case "This publishes the listed local commits to the listed remote branch. It never forces, deletes or rewrites remote history; an uncertain result is never retried.":
      return t(
        "This publishes the listed local commits to the listed remote branch. It never forces, deletes or rewrites remote history; an uncertain result is never retried.",
      );
    case "This merges the listed source branch into the current branch (fast-forward or merge commit only). A conflict aborts the merge and restores the checkout.":
      return t(
        "This merges the listed source branch into the current branch (fast-forward or merge commit only). A conflict aborts the merge and restores the checkout.",
      );
    case "This sends the exact reviewed draft to an external recipient. Review the account, recipient, complete message and media above. Approval applies only to this operation; a queued job is not proof of delivery.":
      return t(
        "This sends the exact reviewed draft to an external recipient. Review the account, recipient, complete message and media above. Approval applies only to this operation; a queued job is not proof of delivery.",
      );
    case "This starts broadcasting the active OBS scene to the destination configured in OBS. It can disclose video and audio outside bycoda.":
      return t(
        "This starts broadcasting the active OBS scene to the destination configured in OBS. It can disclose video and audio outside bycoda.",
      );
    case "This starts a public broadcast of the listed OBS scene to every listed Social account at once. It can disclose video and audio outside bycoda. Approval applies to this operation only.":
      return t(
        "This starts a public broadcast of the listed OBS scene to every listed Social account at once. It can disclose video and audio outside bycoda. Approval applies to this operation only.",
      );
    case "This controls a Host pipe shell. Its launch directory is not a sandbox; accepted input may continue running after Room closes. Command completion is not observed.":
      return t(
        "This controls a Host pipe shell. Its launch directory is not a sandbox; accepted input may continue running after Room closes. Command completion is not observed.",
      );
    case "This sends the reviewed message, with the listed recipients and attachments, from your own mail account. It cannot be recalled; an uncertain result is never retried.":
      return t(
        "This sends the reviewed message, with the listed recipients and attachments, from your own mail account. It cannot be recalled; an uncertain result is never retried.",
      );
    case "This opens or sends the addresses above, which neither you nor a search named. An address itself can carry private information, such as text from your mail, to that site. Approve it only if you recognize it.":
      return t(
        "This opens or sends the addresses above, which neither you nor a search named. An address itself can carry private information, such as text from your mail, to that site. Approve it only if you recognize it.",
      );
    case "This changes a real device in your home. Check the device name and the effect above.":
      return t(
        "This changes a real device in your home. Check the device name and the effect above.",
      );
    case "Read the text of everything visible on the monitor?":
      return t("Read the text of everything visible on the monitor?");
    case "Text from every app, notification and private detail visible there will be read and passed to the agent. Approval applies to this request only.":
      return t(
        "Text from every app, notification and private detail visible there will be read and passed to the agent. Approval applies to this request only.",
      );
    default:
      return notice;
  }
}

/**
 * Titles of owner prompts come from the native side as "bycoda — <what is asked>". The source
 * prefix is dropped (the row names the conversation or Room instead) and the fixed set the app
 * sends is translated; any other text passes through unchanged.
 */
export function ownerPromptTitle(t: typeof appT, title: string): string {
  const asked = title.replace(/^bycoda — /, "");
  switch (asked) {
    case "Application operation approval":
      return t("Application operation approval");
    case "Delegated operation":
      return t("Delegated operation");
    case "Desktop action approval":
      return t("Desktop action approval");
    case "Inbox operation approval":
      return t("Inbox operation approval");
    case "Jira read approval":
      return t("Jira read approval");
    case "MCP tool approval":
      return t("MCP tool approval");
    case "Rebuild Room privacy":
      return t("Rebuild Room privacy");
    case "Room delegation":
      return t("Room delegation");
    case "Secret request":
      return t("Secret request");
    case "Task operation approval":
      return t("Task operation approval");
    default:
      return asked;
  }
}

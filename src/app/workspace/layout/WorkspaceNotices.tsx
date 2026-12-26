import { AnnouncementNotices, FeedbackDialog, StatsConsentNotice } from "../../../features/account";
import { CrashReportNotice } from "../../../features/diagnostics";
import { DataSharingNotices } from "../../../features/data-sharing";
import { PhoneAccountConnect } from "../../../features/connections/ui/PhoneAccountConnect";
import { NearbyConnectRequests } from "../../../features/connections/ui/NearbyConnectRequests";
import { ContributePrompt } from "../../../features/projects/ui/ContributePrompt";
import { HarnessUpdateNotice } from "../../../features/providers/ui/HarnessUpdateNotice";
import { ReminderNotices } from "../../../features/sessions/ui/ReminderNotices";
import type { useSessionReminders } from "../../../features/notifications/hooks/useSessionReminders";
import { AppearanceStudioHost } from "../../../features/settings/public/DesignStudio";
import { McpConsentNotice } from "../../../features/settings/ui/McpConsentNotice";
import { McpSignInRequests } from "../../../features/settings/ui/McpSignInRequests";
import { PolicyUpdateNotice } from "../../../features/settings/ui/PolicyUpdateNotice";
import { ToastRegion } from "../../../shared/ui/ToastRegion";
import { logToastAnnouncement } from "../../../features/notifications/model/notificationLog";
import { WindowTransferNotice } from "../windows/WindowTransferNotice";

export interface WorkspaceNoticesProps {
  sessionReminders: ReturnType<typeof useSessionReminders>;
}

export function WorkspaceNotices({ sessionReminders }: WorkspaceNoticesProps) {
  return (
    <>
      <HarnessUpdateNotice />
      <ReminderNotices
        reminders={sessionReminders.due}
        error={sessionReminders.error}
        onOpen={sessionReminders.open}
        onSnooze={sessionReminders.schedule}
        onDismiss={sessionReminders.cancel}
        onDismissError={sessionReminders.dismissError}
        onRetry={sessionReminders.refresh}
      />
      <McpSignInRequests />
      <McpConsentNotice />
      <StatsConsentNotice />
      <CrashReportNotice />
      <DataSharingNotices />
      <AnnouncementNotices />
      <PolicyUpdateNotice />
      <FeedbackDialog />
      <PhoneAccountConnect />
      <NearbyConnectRequests />
      <ContributePrompt />
      <WindowTransferNotice />
      <AppearanceStudioHost />
      <ToastRegion onRecord={logToastAnnouncement} insets={{ "top-center": 48, "top-end": 48 }} />
    </>
  );
}

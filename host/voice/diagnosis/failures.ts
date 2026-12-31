// Pure data shared by the Host and the voice client. Never speak a provider's raw error.
type Step = "retry_now" | "repair_available" | "owner_action" | "not_supported";
const owner = (cause: string, fix: string) => ({ cause, next: "owner_action", fix }) as const;
const retry = (cause: string, fix: string) => ({ cause, next: "retry_now", fix }) as const;
const unsupported = (cause: string, fix: string) =>
  ({ cause, next: "not_supported", fix }) as const;
const repair = (cause: string, fix: string) => ({ cause, next: "repair_available", fix }) as const;
const computer = "Review Assistant > Settings > Access > Computer use.";
const verify = "Re-resolve and verify the bundled helper.";
const accounts =
  "Connect AI providers in Settings > Accounts and defaults > Providers. Connect mail, calendar and home in Assistant > Settings > Access > Connections.";
const connections = "in Assistant > Settings > Access > Connections.";

export const failures = {
  DESKTOP_HELPER_MISSING: repair("The configured desktop helper file is missing.", verify),
  DESKTOP_HELPER_CHANGED: repair("The desktop helper changed or is no longer verified.", verify),
  DESKTOP_HELPER_CHECKSUM: repair("The desktop helper checksum does not match.", verify),
  DESKTOP_HELPER_DEAD: repair("The desktop helper exited.", "Restart the verified helper."),
  DESKTOP_RELAY_OFFLINE: repair("The desktop relay is offline.", "Restart the desktop relay."),
  DESKTOP_DISABLED: owner(
    "Computer use is off.",
    "Enable Assistant > Settings > Access > Computer use if intended.",
  ),
  DESKTOP_STOPPED: owner(
    "Computer use was stopped.",
    "Resume it in Assistant > Settings > Access > Computer use.",
  ),
  DESKTOP_INACTIVE: owner("Computer use is stopped or disabled.", computer),
  OWNER_CANCELLED: owner(
    "The owner stopped this desktop action.",
    "Do not continue it. Wait for the owner's next request.",
  ),
  OWNER_TAKEOVER: owner(
    "The owner is using the mouse or keyboard.",
    "Ask before continuing the desktop action.",
  ),
  ACCESSIBILITY_DENIED: owner(
    "macOS denied Accessibility.",
    "Check System Settings > Privacy & Security > Accessibility.",
  ),
  SCREEN_RECORDING_DENIED: owner(
    "macOS denied Screen Recording.",
    "Check System Settings > Privacy & Security > Screen & System Audio Recording.",
  ),
  SCREEN_LOCKED: owner("The screen is locked.", "Unlock the computer locally."),
  PRESENCE_UNKNOWN: owner(
    "An unlocked desktop could not be confirmed.",
    "Check the local lock screen and desktop session.",
  ),
  CAPTURE_UNAVAILABLE: owner("Screen capture is unavailable.", computer),
  APP_NOT_APPROVED: owner(
    "The app is not approved.",
    "Review allowed apps in Assistant > Settings > Access > Computer use.",
  ),
  APP_NOT_FOUND: retry(
    "No installed app matches that name.",
    "List installed apps with desktop.apps.list and use the exact application name.",
  ),
  APP_NOT_RUNNING: retry("The app is not running.", "Launch it, then observe its window."),
  WINDOW_GONE: retry(
    "The selected window disappeared or changed.",
    "List windows again and verify the target.",
  ),
  DESKTOP_RELAY_TIMEOUT: retry("Desktop relay timed out.", "Retry once when the desktop responds."),
  DESKTOP_RELAY_BUSY: retry("The desktop relay is busy.", "Retry once when it is free."),
  HOST_BUSY: retry("The Host is busy.", "Retry once when it is free."),
  HOST_RPC_DEADLINE: retry("The Host timed out.", "Retry once when it responds."),
  CONNECTION_LOST: repair("The Host connection was lost.", "Refresh the existing connection."),
  STATUS_STALE: repair("The reported status is stale.", "Refresh status."),
  PROVIDER_SIGN_IN_EXPIRED: owner("Provider sign-in expired.", accounts),
  ACCOUNT_MISSING: owner("No account is connected.", accounts),
  PROVIDER_SIGN_IN_NEEDED: owner(
    "This account must sign in with its provider.",
    "Sign in " + connections,
  ),
  CREDENTIALS_REJECTED: owner(
    "The account's server did not accept the saved password.",
    "Enter the current password, or an app password if the provider needs one, " + connections,
  ),
  ACCESS_NOT_GRANTED: owner(
    "The account did not allow this mail or calendar access.",
    "Sign in again and allow every requested permission " + connections,
  ),
  ADMIN_APPROVAL_NEEDED: owner(
    "The account's organization has not approved this access.",
    "Ask the organization's administrator to approve it, then sign in again " + connections,
  ),
  DIFFERENT_ACCOUNT: owner(
    "The sign-in used a different account.",
    "Sign in with the same account as before " + connections,
  ),
  IMAP_DISABLED: owner(
    "IMAP is turned off for this mailbox.",
    "Turn it on in the mailbox provider's own settings.",
  ),
  CALENDAR_NOT_FOUND: owner(
    "No calendar was found for this account.",
    "Check the calendar address " + connections,
  ),
  HOME_CONNECTION_DAMAGED: owner(
    "Saved Home Assistant data on this Host is damaged.",
    "Remove the Home Assistant connection and add it again " + connections,
  ),
  HOME_TOKEN_UNREADABLE: owner(
    "The saved Home Assistant access token could not be read.",
    "Enter the token again " + connections,
  ),
  HOME_ADDRESS_WRONG: owner(
    "The saved Home Assistant address leads somewhere else.",
    "Check the address " + connections,
  ),
  NO_QUOTA: owner("Provider quota is exhausted.", "Check Settings > Usage & limits."),
  FOLDERS_MISSING: owner(
    "No Assistant folders are available.",
    "Review Assistant > Settings > Access > Folders and commands.",
  ),
  TOKEN_BUDGET_EXHAUSTED: owner(
    "The Assistant token budget is exhausted.",
    "Check Assistant > Settings > Work > Cost and context.",
  ),
  WAKE_CAP_LOW: owner(
    "The per-wake cap cannot cover the estimated work.",
    "Review Assistant > Settings > Work > Cost and context > Reserve per review.",
  ),
  PROJECT_REQUIRED: retry(
    "This tool requires an explicit visible projectPath.",
    "Choose the matching visible project from workspace.projects.list.",
  ),
  PROJECT_NOT_VISIBLE: retry(
    "The project is not in the desktop's visible project list.",
    "It may be removed, archived or in a locked group, or the desktop is offline. Choose one from workspace.projects.list.",
  ),
  VOICE_TOOL_UNKNOWN: retry(
    "Unknown voice tool.",
    "Refresh app_tools_list and choose a listed action.",
  ),
  VOICE_WINDOW_CLOSED: unsupported(
    "The voice window is not open on the owner's computer.",
    "Finish the work without it, or tell the owner that it needs the voice window.",
  ),
  VOICE_TOOL_INVALID_PARAMS: retry(
    "The voice tool input is invalid.",
    "Check the input against the discovered schema.",
  ),
  EPIC_MISSING: retry("That epic no longer exists.", "Refresh the epic list."),
  INTENT_REFUSED: owner(
    "The owner did not approve the request, so nothing was changed.",
    "Do not repeat it unless the owner asks for it again.",
  ),
  APPROVAL_UNAVAILABLE: owner(
    "The approval could not be shown to the owner.",
    "Open the desktop app connected to this Host, then ask again.",
  ),
  APPROVAL_EXPIRED: owner(
    "The approval was not answered in time, so nothing was changed.",
    "Ask the owner whether to try again.",
  ),
  REVIEW_TOO_LARGE: retry(
    "The request is too long for the owner to review at once.",
    "Shorten or split it and use a new requestId.",
  ),
  REQUEST_ID_CONFLICT: retry(
    "This requestId was already used for a different request.",
    "Use a new requestId for a different request.",
  ),
  REQUEST_ID_MISMATCH: retry(
    "The call and its input name different requestIds.",
    "Send the same requestId in both places.",
  ),
  REQUEST_REJECTED: retry(
    "The request was refused before anything was changed.",
    "Check the input against the discovered schema.",
  ),
  TARGET_CHANGED: retry(
    "The item or its connection changed after it was read.",
    "Read it again, then repeat the request with a new requestId.",
  ),
  SOURCE_ACCOUNT_CHANGED: retry(
    "The connected account behind this item changed or is unavailable.",
    "Refresh the list, then read the item again.",
  ),
  ACCOUNT_DATA_NOT_BY_VOICE: unsupported(
    "Data of this connected account cannot be read aloud in this conversation.",
    "Tell the owner to open it in the app.",
  ),
  TARGET_READ_ONLY: unsupported(
    "This item or account is read-only.",
    "Choose one that allows changes.",
  ),
  SERVICE_BUSY: retry("The connected service is busy.", "Retry once after a short wait."),
  SERVICE_TIMEOUT: retry(
    "The connected service or web page did not answer in time.",
    "Retry once later.",
  ),
  SERVICE_UNAVAILABLE: retry(
    "The connected service or web page is unavailable.",
    "Retry once later.",
  ),
  CONTENT_UNREADABLE: unsupported(
    "The content could not be read safely.",
    "Tell the owner to open it directly.",
  ),
  CONTENT_TOO_LARGE: unsupported(
    "The content is too large to read.",
    "Choose a smaller item or narrower range.",
  ),
  PAGE_NOT_FOUND: retry(
    "The web page was not found.",
    "Check the address or use web.search to find another page.",
  ),
  PAGE_ACCESS_REFUSED: unsupported("The website refused access to the page.", "Use another page."),
  PAGE_ADDRESS_BLOCKED: unsupported(
    "Private and local addresses cannot be read.",
    "Use a public web page.",
  ),
  FILE_MISSING: owner("A required file is missing.", "Check the selected file."),
  FILE_UNAVAILABLE: owner(
    "A required file could not be read.",
    "Check the selected file and its access.",
  ),
  NOT_SUPPORTED: unsupported(
    "This operation is unsupported here.",
    "Check app_tools_list for available actions.",
  ),
  AUTHORITY_REVOKED: owner("Authority revoked.", "Check the current device and project access."),
  TARGET_UNAVAILABLE: owner(
    "Captured remote Host is unavailable.",
    "Check the selected Host in Settings > Devices & sharing.",
  ),
  UNVERIFIED_RESULT: unsupported(
    "The voice tool result could not be verified.",
    "Check the original operation.",
  ),
  REQUEST_CANCELLED: unsupported("The request was cancelled.", "Wait for a new request."),
  VOICE_TOOL_FAILED: unsupported(
    "The tool failed without a recognized cause.",
    "Check tools.diagnose and the Host activity log.",
  ),
} satisfies Record<string, { cause: string; next: Step; fix: string }>;

export type FailureCode = keyof typeof failures;

/** Codes of the mail, calendar, home and web tools. They are short words, so only those tools' errors use them. */
const serviceCodes = new Map<string, FailureCode>([
  ["declined", "INTENT_REFUSED"],
  ["approval_denied", "INTENT_REFUSED"],
  ["approval_unavailable", "APPROVAL_UNAVAILABLE"],
  ["approval_required", "TARGET_CHANGED"],
  ["account_missing", "ACCOUNT_MISSING"],
  ["not_configured", "ACCOUNT_MISSING"],
  ["not_signed_in", "ACCOUNT_MISSING"],
  ["sign_in_needed", "PROVIDER_SIGN_IN_EXPIRED"],
  ["sign_in_expired", "PROVIDER_SIGN_IN_EXPIRED"],
  ["sign_in_refused", "PROVIDER_SIGN_IN_EXPIRED"],
  ["unauthorized", "PROVIDER_SIGN_IN_EXPIRED"],
  ["oauth_required", "PROVIDER_SIGN_IN_NEEDED"],
  ["wrong_credentials", "CREDENTIALS_REJECTED"],
  ["app_password_required", "CREDENTIALS_REJECTED"],
  ["consent_missing", "ACCESS_NOT_GRANTED"],
  ["admin_consent_required", "ADMIN_APPROVAL_NEEDED"],
  ["different_account", "DIFFERENT_ACCOUNT"],
  ["imap_disabled", "IMAP_DISABLED"],
  ["discovery_failed", "CALENDAR_NOT_FOUND"],
  ["receipts_damaged", "HOME_CONNECTION_DAMAGED"],
  ["settings_damaged", "HOME_CONNECTION_DAMAGED"],
  ["credentials_unavailable", "HOME_TOKEN_UNREADABLE"],
  ["not_found", "HOME_ADDRESS_WRONG"],
  ["redirect_rejected", "HOME_ADDRESS_WRONG"],
  ["smart_home_failed", "VOICE_TOOL_FAILED"],
  ["access_expired", "AUTHORITY_REVOKED"],
  ["authority_revoked", "AUTHORITY_REVOKED"],
  ["aborted", "REQUEST_CANCELLED"],
  ["unknown_tool", "VOICE_TOOL_UNKNOWN"],
  ["invalid_input", "VOICE_TOOL_INVALID_PARAMS"],
  ["invalid_arguments", "VOICE_TOOL_INVALID_PARAMS"],
  ["invalid_entity", "VOICE_TOOL_INVALID_PARAMS"],
  ["invalid_action_or_range", "VOICE_TOOL_INVALID_PARAMS"],
  ["domain_mismatch", "VOICE_TOOL_INVALID_PARAMS"],
  ["unsupported_domain", "NOT_SUPPORTED"],
  ["not_supported", "NOT_SUPPORTED"],
  ["request_id_conflict", "REQUEST_ID_CONFLICT"],
  ["review_too_large", "REVIEW_TOO_LARGE"],
  ["refused", "REQUEST_REJECTED"],
  ["conflict", "TARGET_CHANGED"],
  ["state_changed", "TARGET_CHANGED"],
  ["connection_changed", "TARGET_CHANGED"],
  ["read_only", "TARGET_READ_ONLY"],
  ["busy", "SERVICE_BUSY"],
  ["timeout", "SERVICE_TIMEOUT"],
  ["offline", "SERVICE_UNAVAILABLE"],
  ["unavailable", "SERVICE_UNAVAILABLE"],
  ["http_error", "SERVICE_UNAVAILABLE"],
  ["provider_unavailable", "SERVICE_UNAVAILABLE"],
  ["page_unavailable", "SERVICE_UNAVAILABLE"],
  ["unreadable", "CONTENT_UNREADABLE"],
  ["invalid_response", "CONTENT_UNREADABLE"],
  ["unsupported_content", "CONTENT_UNREADABLE"],
  ["too_large", "CONTENT_TOO_LARGE"],
  ["page_not_found", "PAGE_NOT_FOUND"],
  ["access_refused", "PAGE_ACCESS_REFUSED"],
  ["blocked_address", "PAGE_ADDRESS_BLOCKED"],
]);

export const serviceFailureCode = (code: unknown, action: string): FailureCode | undefined =>
  typeof code === "string" && /^(?:mail|calendar|home|web)\./.test(action)
    ? serviceCodes.get(code.toLowerCase())
    : undefined;

const patterns: [RegExp, FailureCode][] = [
  [/^Account-scoped voice disclosure is unavailable/i, "ACCOUNT_DATA_NOT_BY_VOICE"],
  [/project is not in the desktop's visible project list/i, "PROJECT_NOT_VISIBLE"],
  [/authority (?:was )?(?:revoked|changed|unavailable)/i, "AUTHORITY_REVOKED"],
  [/reused with changed input/i, "REQUEST_ID_CONFLICT"],
  [
    /account(?: source)? (?:changed|is unavailable|could not be verified)|original provider (?:discovery|list)/i,
    "SOURCE_ACCOUNT_CHANGED",
  ],
  [/\b(?:identity|source|scope|project|project path|visibility) changed\b/i, "TARGET_CHANGED"],
  [/Captured remote Host is unavailable/i, "TARGET_UNAVAILABLE"],
  [/voice tool result could not be verified/i, "UNVERIFIED_RESULT"],
  [/helper.*(?:checksum|digest|sha256)|checksum mismatch/i, "DESKTOP_HELPER_CHECKSUM"],
  [/helper.*(?:changed|not configured|not a supported|unverified)/i, "DESKTOP_HELPER_CHANGED"],
  [/helper.*(?:missing|not found)/i, "DESKTOP_HELPER_MISSING"],
  [/helper.*(?:exited|crashed|not running)/i, "DESKTOP_HELPER_DEAD"],
  [/desktop relay (?:is )?(?:offline|unavailable|disconnected)/i, "DESKTOP_RELAY_OFFLINE"],
  [/desktop relay (?:is )?busy/i, "DESKTOP_RELAY_BUSY"],
  [/desktop relay timed out/i, "DESKTOP_RELAY_TIMEOUT"],
  [/stopped or disabled/i, "DESKTOP_INACTIVE"],
  [/(?:computer use|desktop control) (?:is |was )?(?:off|disabled)/i, "DESKTOP_DISABLED"],
  [
    /(?:computer use|desktop control) (?:is |was )?stopped|newer Stop cancelled/i,
    "DESKTOP_STOPPED",
  ],
  [/locked or unknown/i, "PRESENCE_UNKNOWN"],
  [/(?:screen|desktop presence) (?:is )?locked/i, "SCREEN_LOCKED"],
  [/accessibility(?: permission| access)? (?:is )?(?:denied|not granted)/i, "ACCESSIBILITY_DENIED"],
  [
    /screen recording(?: permission| access)? (?:is )?(?:denied|not granted)/i,
    "SCREEN_RECORDING_DENIED",
  ],
  [/not approved this app|app (?:is )?not approved/i, "APP_NOT_APPROVED"],
  [
    /window (?:is )?(?:unavailable or changed|no longer exists|not found)|window_not_found/i,
    "WINDOW_GONE",
  ],
  [/host (?:is )?busy/i, "HOST_BUSY"],
  [/timed? out|timeout/i, "HOST_RPC_DEADLINE"],
  [
    /connection (?:was )?(?:lost|closed|reset)|disconnected|^offline$|failed to fetch/i,
    "CONNECTION_LOST",
  ],
  [
    /(?:sign.in|authentication|access token|authorization|credentials?) (?:has |is )?expired|invalid_grant/i,
    "PROVIDER_SIGN_IN_EXPIRED",
  ],
  [/quota (?:is )?(?:exhausted|exceeded)|insufficient_quota/i, "NO_QUOTA"],
  [
    /explicit (?:visible )?project|project scope (?:is )?required|requires its exact project target|open a session on this host/i,
    "PROJECT_REQUIRED",
  ],
  [/unknown (?:voice )?tool/i, "VOICE_TOOL_UNKNOWN"],
  [
    /invalid (?:input|parameters|arguments)|voice tool (?:request|session) is invalid|thread identity is invalid/i,
    "VOICE_TOOL_INVALID_PARAMS",
  ],
  [/unsupported (?:tool|action|operation)|not supported/i, "NOT_SUPPORTED"],
];

export function failureCode(code: string, text: string, action = ""): FailureCode {
  if (code === "ENOENT" || /\bENOENT\b/.test(text))
    return /agent-desktop|bypilot|desktop.helper/i.test(text) ||
      ((action === "desktop.windows.list" || action === "desktop.status") && /\bstat\b/.test(text))
      ? "DESKTOP_HELPER_MISSING"
      : "FILE_MISSING";
  if (/\b(?:EACCES|EPERM|EISDIR|ENOTDIR|EIO)\b/.test(code + " " + text)) return "FILE_UNAVAILABLE";
  if (Object.prototype.hasOwnProperty.call(failures, code)) return code as FailureCode;
  if (/^(ECONNRESET|ECONNREFUSED|EPIPE|ENETUNREACH|RPC_WS_RETRYABLE)$/.test(code))
    return "CONNECTION_LOST";
  if (code === "ETIMEDOUT") return "HOST_RPC_DEADLINE";
  if (code === "ASSISTANT_TEXT_PREFLIGHT_TOO_LARGE") return "WAKE_CAP_LOW";
  if (code === "OWNER_CANCELLED") return "REQUEST_CANCELLED";
  if (code === "WINDOW_NOT_FOUND") return "WINDOW_GONE";
  if (code === "INSUFFICIENT_QUOTA") return "NO_QUOTA";
  return patterns.find(([pattern]) => pattern.test(text))?.[1] ?? "VOICE_TOOL_FAILED";
}

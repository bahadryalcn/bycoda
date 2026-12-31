/**
 * Actions that cannot return data of a bycoda project: no project file, session, note or log. Only
 * their results count as proof that an answer is about no project, so an answer about the computer
 * can be told while another project is hidden or locked. An action is listed for what it can
 * return, not for its family. What is missing here stays unproven, also when only in doubt.
 */
const GLOBAL = new Set([
  // Connected accounts, the home and public pages.
  ...["accounts", "list", "search", "read", "draft", "archive", "markRead"].map(
    (action) => `mail.${action}`,
  ),
  ...["list", "events", "free", "create", "update", "delete"].map((action) => `calendar.${action}`),
  ...["status", "devices", "state", "scenes", "control"].map((action) => `home.${action}`),
  "web.search",
  "web.read",
  // The assistant's own tools and this Host's state, without any project's.
  ...["list", "search", "describe", "status", "selfCheck", "diagnose", "repair"].map(
    (action) => `tools.${action}`,
  ),
  "voice.window.tools",
  "environment.describe",
  "environment.persistence.status",
  "sync.status",
  "host.limits.status",
  "shell.profiles",
  // Saved server entries. What a command on a server prints is not covered.
  "servers.list",
  "servers.get",
  // Only whether an earlier call was delivered, not what it answered.
  "remote.result",
  // The screen and the applications, as the owner sees them.
  ...[
    "workflow",
    "status",
    "launch",
    "windows.list",
    "window",
    "pointer",
    "ocr",
    "apps.list",
    "monitors.list",
    "system",
    "waitFor",
    "find",
    "screenshot",
    "wait",
    "click",
    "setValue",
    "press",
    "snapshot",
    "act",
  ].map((action) => `desktop.${action}`),
]);
/** Window calls that only answer whether they happened. Any other may show what a project holds. */
const WINDOW_RECEIPTS = new Set([
  "workspace.voice.end_call",
  "memory_save",
  "memory_forget",
  "screen_guide",
]);
/** A web address or an app link. A path, a file link or a bare name may open a project's file. */
const LINK = /^(?!file:)[a-z][a-z0-9+.-]+:/i;

/** Whether this very call cannot have returned project data. */
export function provesNoProject(action: string, input: Record<string, unknown>): boolean {
  if (GLOBAL.has(action)) return true;
  switch (action) {
    case "mail.send":
    case "mail.reply":
      return !Array.isArray(input.attachments) || !input.attachments.length;
    case "desktop.open":
      return typeof input.target === "string" && LINK.test(input.target.trim());
    case "desktop.clipboard":
      return input.action !== "get";
    case "voice.window.call":
    case "voice.window.read":
      return typeof input.name === "string" && WINDOW_RECEIPTS.has(input.name);
    default:
      return false;
  }
}

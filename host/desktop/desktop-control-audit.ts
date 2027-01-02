import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DESKTOP_PERMISSION_MODES,
  DesktopControlOperationSchema,
} from "../../src/shared/model/host-contracts/desktop-control";

export const DesktopOperationAuditSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  at: z.number().int().nonnegative(),
  principal: z.strictObject({
    kind: z.enum(["owner", "assistant", "chief"]),
    id: z.string().min(1).max(200),
  }),
  app: z.string().min(1).max(200),
  action: z.enum([
    "click",
    "set-value",
    "clear",
    "type",
    "select",
    "check",
    "uncheck",
    "toggle",
    "expand",
    "collapse",
    "scroll-to",
    "focus",
    "double-click",
    "right-click",
    "press",
    "scroll",
    "hover",
    "drag",
    "focus-window",
    "minimize-window",
    "maximize-window",
    "restore-window",
    "close-window",
    "move-window",
    "resize-window",
    "snap-window",
    "move-to-monitor-window",
    "middle-click",
    "move",
    "paste",
    "open",
    "file-read",
    "file-create",
    "file-mkdir",
    "file-copy",
    "file-move",
    "file-rename",
    "file-archive",
    "file-spreadsheet",
    "set-volume",
    "set-mute",
    "set-brightness",
    "set-wifi",
    "set-bluetooth",
    "lock",
    "sleep",
    "sign-out",
    "restart",
    "shut-down",
    "write",
    "launch",
    "clipboard-get",
    "clipboard-set",
    "clipboard-clear",
    "clipboard-set-files",
    "clipboard-set-image",
  ]),
  headed: z.boolean(),
  /**
   * Owner-set mode in force for this effect; absent on events recorded before modes existed.
   * "auto" was a mode until 2026-11 and stays readable in recorded history.
   */
  permissionMode: z.enum([...DESKTOP_PERMISSION_MODES, "auto"]).optional(),
  operation: DesktopControlOperationSchema.omit({ errorCode: true }),
});
export type DesktopOperationAudit = z.infer<typeof DesktopOperationAuditSchema>;
export function desktopOperationAuditId(
  principal: DesktopOperationAudit["principal"],
  requestId: string,
  state: string,
) {
  return createHash("sha256")
    .update(JSON.stringify([principal.kind, principal.id, requestId, state]))
    .digest("hex");
}

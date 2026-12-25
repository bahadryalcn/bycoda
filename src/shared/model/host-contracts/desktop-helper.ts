import { z } from "zod";
import { DESKTOP_DRIVERS } from "./desktop-control";

/** `driver` selects which helper to read or prepare; omitted means agent-desktop. */
const driver = z.enum(DESKTOP_DRIVERS).optional();
export const DesktopHelperRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("status"), driver }),
  z.strictObject({ op: z.literal("prepare"), driver }),
  z.strictObject({ op: z.literal("cancel"), driver }),
]);
export const DesktopHelperResponseSchema = z.strictObject({
  phase: z.enum(["missing", "preparing", "ready", "failed", "interrupted"]),
  stage: z.enum(["acquiring", "building", "verifying", "ready"]).optional(),
  error: z.string().optional(),
  helper: z
    .strictObject({
      binaryPath: z.string(),
      binarySha256: z.string(),
      sourceRef: z.string(),
      protocol: z.string(),
      version: z.string(),
      manifestPath: z.string(),
    })
    .optional(),
});

/**
 * True when `selected` is the same bundled helper inside an earlier versioned runtime folder
 * (`…/runtime/<version>…/…`). An update removes that folder, so the old path no longer exists.
 * A folder there that is not named after a release holds a helper the owner chose.
 */
export function isEarlierBundledHelper(selected: string, verified: string) {
  const parts = (path: string) => path.replace(/\\/g, "/").toLowerCase().split("/");
  const a = parts(selected),
    b = parts(verified);
  const runtime = b.lastIndexOf("runtime");
  if (runtime < 0 || a.length !== b.length || a[runtime + 1] === b[runtime + 1]) return false;
  if (
    ![a, b].every((path) => /^\d+\.\d+\.\d+-(?:win32|darwin|linux)-/.test(path[runtime + 1] ?? ""))
  )
    return false;
  return a.every((part, index) => index === runtime + 1 || part === b[index]);
}
export type DesktopHelperRequest = z.infer<typeof DesktopHelperRequestSchema>;
export type DesktopHelperResponse = z.infer<typeof DesktopHelperResponseSchema>;

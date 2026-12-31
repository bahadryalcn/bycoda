import type { WorkflowCall, WorkflowStep } from "../bypilot-workflow";
import { z } from "zod";
import { VoiceToolInputError } from "../../voice/voice-tool-error";

export const writeModes = ["insert-at-caret", "append", "replace-all"] as const;
export const documentText = z
  .string()
  .min(1)
  .max(10000)
  .refine((value) => !value.includes("\0"));
const writeInput = z.object({
  action: z.literal("write"),
  target: z.literal("window"),
  app: z.string().min(1).max(200),
  windowId: z.string().min(1).max(200),
  pid: z.number().int().positive().max(0x7fffffff),
  expectedTitle: z.string().min(1).max(2048),
  writeMode: z.enum(writeModes),
  text: documentText,
  x: z.never().optional(),
  y: z.never().optional(),
  monitor: z.never().optional(),
});

export function assertWriteInput(input: unknown) {
  const parsed = writeInput.safeParse(input);
  if (!parsed.success)
    throw VoiceToolInputError.fromIssue(
      parsed.error.issues[0],
      "Invalid document write target or text. ",
    );
}
type Step = Extract<WorkflowStep, { kind: "write" }>;
type Window = { id: string; pid: number; app: string; title: string; foreground?: boolean };
type Delivery = "not_delivered" | "delivered_unverified" | "delivered_verified";

function receipt(delivery: Delivery, evidence: string, message?: string) {
  return {
    verified: delivery === "delivered_verified",
    delivery,
    evidence,
    ...(message ? { message } : {}),
  };
}

/** Sent by both engines when an append was typed but the editor did not report its caret. */
export const APPEND_POSITION_UNCONFIRMED = {
  code: "append_position_unconfirmed",
  message:
    "The text was sent after moving to the end, but this editor does not report the cursor. Tell the owner that you could not confirm where the text went, and do not send it again.",
} as const;

// Both observations bracket a single journalled native operation. No fallback
// input, even if the provider disconnects before acknowledging dispatch.
export async function writeDocument(
  step: Step,
  requestId: string,
  call: WorkflowCall,
  platform: NodeJS.Platform,
  resolve: () => Promise<Window>,
  observe: (predicate: () => Promise<boolean>, timeout?: number) => Promise<boolean>,
) {
  let dispatched = false;
  try {
    if (platform !== "win32" && platform !== "darwin")
      return receipt("not_delivered", "unsupported-platform");
    const win = await resolve();
    if (!win.title.trim() || win.title.length > 2048)
      return receipt("not_delivered", "missing-document-identity");
    const target = { app: win.app, windowId: win.id };
    const focused = async () => {
      const now = await resolve();
      if (
        now.id !== win.id ||
        now.pid !== win.pid ||
        now.app !== win.app ||
        now.title !== win.title
      )
        throw new Error("Document changed.");
      return now.foreground === true;
    };
    if (!(await focused())) {
      const { operation } = await call("desktop.window", {
        ...target,
        action: "focus",
        requestId: requestId + "-focus",
      });
      if (!operation?.ok || operation.state !== "settled" || !(await observe(focused)))
        return receipt("not_delivered", "focus-unconfirmed");
    }
    const mode = step.mode ?? "insert-at-caret";
    if (!(await focused())) return receipt("not_delivered", "lost-focus");
    dispatched = true;
    const { operation } = await call("desktop.pointer", {
      ...target,
      target: "window",
      action: "write",
      requestId,
      pid: win.pid,
      expectedTitle: win.title,
      writeMode: mode,
      text: step.text,
    });
    if (operation?.state !== "settled") return receipt("delivered_unverified", "unknown");
    if (operation.errorCode === "clipboard_restore_failed")
      return receipt(
        operation.delivery === "not_delivered" ? "not_delivered" : "delivered_unverified",
        "clipboard-restore-failed",
      );
    if (operation.delivery === "not_delivered")
      return receipt(
        "not_delivered",
        operation.errorCode === "clipboard_preserved"
          ? "clipboard-preserved"
          : "native-write-refused",
      );
    if (!operation.ok || !(await focused())) return receipt("delivered_unverified", "unknown");
    // Only the engine, which reads the document itself, can verify a write. The same text on
    // screen may belong to a toolbar or to another place in the document.
    if (operation.delivery === "delivered_verified")
      return receipt("delivered_verified", "accessibility-text");
    if (operation.errorCode === APPEND_POSITION_UNCONFIRMED.code)
      return receipt(
        "delivered_unverified",
        "append-position-unconfirmed",
        APPEND_POSITION_UNCONFIRMED.message,
      );
    return receipt("delivered_unverified", "no-readback");
  } catch {
    return dispatched
      ? receipt("delivered_unverified", "unknown")
      : receipt("not_delivered", "target-unconfirmed");
  }
}

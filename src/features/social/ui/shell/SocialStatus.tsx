import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Popover } from "../../../../shared/ui/Popover";
import { Row } from "../../../../shared/ui/settings";
import { StatusDot, type StatusDotProps } from "../../../../shared/ui/StatusDot";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";
import type { SocialShellState } from "./screens";

export type SocialStatusProps = {
  client: SocialClient | null;
  shell: SocialShellState;
  loading: boolean;
  setSending: (on: boolean) => Promise<void>;
  onAiStateChange: (stopped: boolean) => void;
  /** Opens Rules > What AI may do. */
  onOpenAiRules: () => void;
};

/** One word for the whole workspace, worst state first. */
export function socialStatus(
  shell: SocialShellState,
  loading: boolean,
  unsaved = false,
): { label: string; tone: StatusDotProps["tone"] } {
  if (unsaved) return { label: t("Not saved"), tone: "danger" };
  if (loading) return { label: t("Checking…"), tone: "neutral" };
  if (!shell.hostOnline) return { label: t("Offline"), tone: "danger" };
  if (shell.sendingOn === false) return { label: t("Sending off"), tone: "warning" };
  if (shell.aiStopped) return { label: t("AI stopped"), tone: "warning" };
  return { label: t("Running"), tone: "success" };
}

/**
 * The one place that shows and changes whether anything leaves this computer and whether AI acts.
 * Both switches act at once: the owner's own click is the permission, and both can be undone here.
 * Each has its own pending state, so a stop never waits for the other switch. A change that failed
 * after the panel was closed shows on the control until the panel is opened and closed again.
 */
export function SocialStatus({
  client,
  shell,
  loading,
  setSending,
  onAiStateChange,
  onOpenAiRules,
}: SocialStatusProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const sending = useAccountWrite(t("Sending could not be changed. Try again."));
  const ai = useAccountWrite(t("AI could not be changed. Try again."));
  const { label, tone } = socialStatus(
    shell,
    loading,
    !open && !!(sending.failureTitle || ai.failureTitle),
  );
  const offline = !client || !shell.hostOnline;
  const close = () => {
    setOpen(false);
    sending.setError("");
    ai.setError("");
  };
  const change = (control: typeof sending, work: () => Promise<void>) =>
    void control
      .write("change", async () => {
        await work();
        // Screens read these switches from their own snapshots.
        void queryClient.invalidateQueries({ queryKey: ["social"] }).catch(() => undefined);
      })
      .catch(() => undefined);
  const checking = (
    <Text as="span" size="secondary" tone="secondary">
      {t("Checking…")}
    </Text>
  );
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        startIcon={<StatusDot tone={tone} />}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-social-status=""
        onClick={() => (open ? close() : setOpen(true))}
      >
        {label}
      </Button>
      {open ? (
        <Popover
          anchor={trigger}
          kind="dialog"
          variant="panel"
          size="md"
          align="end"
          flow="scroll"
          aria-label={t("Sending and AI")}
          onDismiss={close}
        >
          <div className="flex min-w-0 flex-col gap-(--space-2)">
            {offline && !loading ? (
              <Text as="p" size="secondary" tone="secondary">
                {t("Could not reach this computer.")}
              </Text>
            ) : null}
            <Row
              label={t("All sending")}
              description={t("Posts, replies and messages can leave this computer.")}
            >
              {loading ? (
                checking
              ) : (
                <Switch
                  aria-label={t("All sending")}
                  compact
                  checked={shell.sendingOn === true}
                  disabled={offline || sending.is("change")}
                  onCheckedChange={(on) => change(sending, () => setSending(on))}
                />
              )}
            </Row>
            <Row label={t("AI (name)")} description={t("AI works by itself where you allowed it.")}>
              {loading ? (
                checking
              ) : (
                <Switch
                  aria-label={t("AI (name)")}
                  compact
                  checked={!shell.aiStopped}
                  disabled={offline || ai.is("change")}
                  onCheckedChange={(on) =>
                    change(ai, async () => {
                      const result = await (on ? client!.ai.resume() : client!.ai.stop());
                      onAiStateChange(result.aiStopped);
                    })
                  }
                />
              )}
            </Row>
            {[sending, ai].map(({ failureTitle, details }, index) =>
              failureTitle ? (
                <InlineError key={index} details={details}>
                  {failureTitle}
                </InlineError>
              ) : null,
            )}
            <Button
              variant="link"
              size="sm"
              className="ms-(--space-3) self-start"
              onClick={() => {
                close();
                onOpenAiRules();
              }}
            >
              {t("What AI may do")}
            </Button>
          </div>
        </Popover>
      ) : null}
    </>
  );
}

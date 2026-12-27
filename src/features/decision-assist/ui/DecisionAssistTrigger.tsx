import { useFormat, useT } from "../../../shared/i18n";
import type { PopoverSide } from "../../../shared/lib/popover";
import { Badge } from "../../../shared/ui/Badge";
import { Button, type ButtonSize, type ButtonVariant } from "../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { AiIdea, EyeOff, RotateCcw } from "../../../shared/ui/icons";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Text } from "../../../shared/ui/Text";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { useDecisionAssist } from "../hooks/useDecisionAssist";
import { useDecisionAssistAvailable } from "../hooks/useDecisionAssistAvailable";
import {
  DECISION_ASSIST_MAX_STATE_BYTES,
  type DecisionAssistDraft,
  type DecisionAssistKind,
} from "../model/decisionAssistTypes";
import type { requestDecisionAssist } from "../model/decisionAssistClient";

function kindTitle(kind: DecisionAssistKind, t: ReturnType<typeof useT>): string {
  switch (kind) {
    case "model":
      return t("Model");
    case "session":
      return t("Session");
    case "error":
      return t("Error");
    case "loop":
      return t("Agent activity");
    case "completion":
      return t("Task");
    case "context":
      return t("Context");
    case "mcp":
      return t("MCP servers");
    case "notification":
      return t("Notifications");
    case "git":
      return t("Changes");
    case "visual":
      return t("Visual review");
  }
}

export type DecisionAssistTriggerProps<T = unknown> = {
  kind: DecisionAssistKind;
  label?: string;
  iconOnly?: boolean;
  size?: ButtonSize;
  variant?: ButtonVariant;
  tone?: "accent" | "warning" | "danger" | "neutral";
  disabled?: boolean;
  disabledReason?: string;
  tooltipSide?: PopoverSide;
  cwd?: string;
  machineId?: string;
  /** Changing this key closes open suggestions and discards in-flight responses for the old target. */
  scopeKey?: string | number;
  className?: string;
  buildDraft: () => DecisionAssistDraft<T>;
  /** Optional live check before enabling Apply for the returned choice (return false or a reason string to disable). */
  canApply?: (choiceId: string, snapshot?: T) => boolean | string;
  onApply: (choiceId: string, snapshot?: T) => void | Promise<void>;
  sendRequest?: typeof requestDecisionAssist;
  "data-testid"?: string;
};

/**
 * Shared modal UI for a `useDecisionAssist` controller. Exported so surfaces hosted inside transient
 * hover cards or popovers can keep the dialog mounted outside the ephemeral trigger surface.
 */
export function DecisionAssistModal<T = unknown>({
  kind,
  assist,
  canApply,
}: {
  kind: DecisionAssistKind;
  assist: ReturnType<typeof useDecisionAssist<T>>;
  canApply?: (choiceId: string, snapshot?: T) => boolean | string;
}) {
  const t = useT();
  const format = useFormat();
  if (assist.phase === "idle" || !assist.draft) return null;

  const contextLabel = kindTitle(kind, t);
  const chosenId = assist.response?.choice ?? null;
  const chosenMeta = chosenId ? assist.draft.choiceMeta?.[chosenId] : undefined;
  const chosenLabel =
    chosenMeta?.label ?? (chosenId ? (assist.draft.choices[chosenId] ?? chosenId) : "");
  const confidencePercent = assist.response
    ? `${format.formatNumber(Math.round(assist.response.confidence * 100))}%`
    : undefined;
  const applyGate =
    chosenId && assist.response?.status === "ok" && canApply
      ? canApply(chosenId, assist.draft.snapshot)
      : true;
  const applyDisabled = applyGate !== true;
  const applyDisabledReason = typeof applyGate === "string" ? applyGate : t("Action unavailable.");

  return (
    <Modal
      title={t("Decision suggestion")}
      context={contextLabel}
      description={
        assist.phase === "preview" || assist.phase === "sending"
          ? t("Review and redact what will go to the hosted service before sending.")
          : undefined
      }
      size="md"
      fitViewport
      closeDisabled={assist.applying}
      onClose={assist.close}
      footer={
        <ModalActions
          start={
            assist.phase === "preview" || assist.phase === "sending" ? (
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={assist.phase === "sending"}
                  disabledReason={t("Sending request…")}
                  startIcon={<EyeOff className="icon-xs" strokeWidth={1.5} />}
                  onClick={assist.maskPathsAndEmailsInDraft}
                >
                  {t("Redact paths")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={assist.phase === "sending"}
                  disabledReason={t("Sending request…")}
                  startIcon={<RotateCcw className="icon-xs" strokeWidth={1.5} />}
                  onClick={assist.resetDraftState}
                >
                  {t("Reset")}
                </Button>
              </div>
            ) : assist.phase === "error" && assist.canRetry ? (
              <Button type="button" variant="ghost" size="sm" onClick={assist.backToPreview}>
                {t("Back")}
              </Button>
            ) : undefined
          }
        >
          <Button
            type="button"
            variant="ghost"
            disabled={assist.applying}
            disabledReason={t("Wait for the current action to finish.")}
            onClick={assist.close}
          >
            {assist.phase === "result" ? t("Close") : t("Cancel")}
          </Button>
          {assist.phase === "preview" || assist.phase === "sending" ? (
            <Button
              type="button"
              variant="primary"
              disabled={!assist.editedState.trim()}
              disabledReason={t("Context to send cannot be empty.")}
              loading={assist.phase === "sending"}
              loadingLabel={t("Sending…")}
              onClick={() => void assist.send()}
            >
              {t("Send")}
            </Button>
          ) : null}
          {assist.phase === "result" &&
          assist.response?.status === "ok" &&
          assist.response.choice ? (
            <Button
              type="button"
              variant="primary"
              disabled={applyDisabled}
              disabledReason={applyDisabled ? applyDisabledReason : undefined}
              loading={assist.applying}
              loadingLabel={t("Applying…")}
              onClick={() => void assist.apply()}
            >
              {t("Apply")}
            </Button>
          ) : null}
          {assist.phase === "error" && assist.canRetry ? (
            <Button type="button" variant="primary" onClick={() => void assist.send()}>
              {t("Retry")}
            </Button>
          ) : null}
        </ModalActions>
      }
    >
      <div className="grid gap-3" data-decision-assist-dialog={kind}>
        {assist.phase === "preview" || assist.phase === "sending" ? (
          <>
            {assist.redactedCount > 0 ? (
              <InlineMessage tone="info">
                {t("Auth tokens and credentials were redacted from the preview.")}
              </InlineMessage>
            ) : null}
            <TextareaField
              label={t("Context to send")}
              value={assist.editedState}
              disabled={assist.phase === "sending"}
              minRows={5}
              maxRows={10}
              autosize
              monospace
              textSize="caption"
              onChange={(event) => assist.setEditedState(event.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="caption" tone={assist.stateTruncated ? "warning" : "secondary"}>
                {t("{p0} / {p1} bytes", {
                  p0: format.formatNumber(assist.stateBytes),
                  p1: format.formatNumber(DECISION_ASSIST_MAX_STATE_BYTES),
                })}
              </Text>
              <Badge size="xs" tone="neutral">
                {t("{p0} choices", {
                  p0: format.formatNumber(Object.keys(assist.draft.choices).length),
                })}
              </Badge>
            </div>
            <Disclosure variant="row" summary={t("Candidate choices")}>
              <DescriptionList size="sm">
                {Object.entries(assist.draft.choices).map(([id, description]) => (
                  <DescriptionItem key={id} term={assist.draft?.choiceMeta?.[id]?.label ?? id}>
                    {description}
                  </DescriptionItem>
                ))}
              </DescriptionList>
            </Disclosure>
          </>
        ) : null}

        {assist.phase === "result" && assist.response ? (
          assist.response.status === "ok" && chosenId ? (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Text size="body" weight="medium">
                  {chosenLabel}
                </Text>
                {confidencePercent ? (
                  <Badge size="xs" tone="accent">
                    {confidencePercent}
                  </Badge>
                ) : null}
              </div>
              {chosenMeta?.detail ? (
                <Text as="p" size="caption" tone="secondary">
                  {chosenMeta.detail}
                </Text>
              ) : null}
              {assist.error ? (
                <ErrorNotice
                  variant="card"
                  tone="danger"
                  message={t("Could not apply “{p0}”.", { p0: chosenLabel })}
                  detail={assist.error}
                />
              ) : null}
            </div>
          ) : assist.response.status === "below_threshold" ? (
            <InlineMessage tone="warning">
              {t("No confident suggestion was found for this context.")}
            </InlineMessage>
          ) : (
            <InlineMessage tone="warning">
              {t("Suggestion service is currently unavailable.")}
            </InlineMessage>
          )
        ) : null}

        {assist.phase === "error" && assist.error ? (
          <ErrorNotice
            variant="card"
            tone="danger"
            message={t("Could not get a suggestion.")}
            detail={assist.error}
          />
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * Compact user-initiated trigger for contextual `decision.assist` suggestions.
 * Always shows the outbound payload for inspection and redaction before calling the hosted RPC,
 * and never applies a returned choice automatically.
 */
export function DecisionAssistTrigger<T = unknown>({
  kind,
  label,
  iconOnly = false,
  size = "xs",
  variant = "ghost",
  tone,
  disabled = false,
  disabledReason,
  tooltipSide,
  cwd,
  machineId,
  scopeKey,
  className,
  buildDraft,
  canApply,
  onApply,
  sendRequest,
  "data-testid": testId,
}: DecisionAssistTriggerProps<T>) {
  const t = useT();
  const available = useDecisionAssistAvailable({
    cwd,
    machineId,
    bypass: Boolean(sendRequest),
  });
  const assist = useDecisionAssist<T>({ cwd, machineId, scopeKey, onApply, sendRequest });
  if (!available) return null;
  const buttonLabel = label ?? t("Suggest");

  const open = () => {
    if (disabled) return;
    assist.openPreview(buildDraft());
  };

  return (
    <>
      {iconOnly ? (
        <Button
          type="button"
          variant={variant}
          tone={tone}
          size={size}
          iconOnly
          label={buttonLabel}
          tooltipSide={tooltipSide}
          disabled={disabled}
          disabledReason={disabled ? (disabledReason ?? t("Action unavailable.")) : undefined}
          onClick={open}
          className={className}
          data-decision-assist-trigger={kind}
          data-testid={testId}
        >
          <AiIdea className="icon-sm" strokeWidth={1.5} aria-hidden />
        </Button>
      ) : (
        <Button
          type="button"
          variant={variant}
          tone={tone}
          size={size}
          disabled={disabled}
          disabledReason={disabled ? (disabledReason ?? t("Action unavailable.")) : undefined}
          startIcon={<AiIdea className="icon-xs" strokeWidth={1.5} />}
          onClick={open}
          className={className}
          data-decision-assist-trigger={kind}
          data-testid={testId}
        >
          {buttonLabel}
        </Button>
      )}
      <DecisionAssistModal kind={kind} assist={assist} canApply={canApply} />
    </>
  );
}

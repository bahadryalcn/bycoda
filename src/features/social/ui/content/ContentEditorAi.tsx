import { useId, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Popover, type PopoverAnchor } from "../../../../shared/ui/Popover";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { SocialClient } from "../../model/socialClient";
import { askAiForPost, type AiPostDraft } from "./contentAi";

export type ContentEditorAiProps = {
  client: SocialClient;
  projectId?: string;
  anchor: PopoverAnchor;
  /** The request and its answer stay while the popover is closed. */
  open: boolean;
  onClose: () => void;
  /** Why AI cannot write now, for example because it is stopped. */
  blocked?: string;
  /** The AI draft is only offered here; the owner decides whether it replaces the text. */
  onUse: (draft: AiPostDraft) => void;
};

/** Asks AI for one post. The result is a suggestion the owner accepts or discards; nothing is saved. */
export function ContentEditorAi({
  client,
  projectId,
  anchor,
  open,
  onClose,
  blocked,
  onUse,
}: ContentEditorAiProps) {
  const [instruction, setInstruction] = useState("");
  const [suggestion, setSuggestion] = useState<AiPostDraft>();
  const [problem, setProblem] = useState<{ title: string; details?: string }>();
  const pending = useSocialPending();
  const reasonId = useId();
  const ask = () =>
    void pending
      .run("content.ai", async () => {
        setProblem(undefined);
        setSuggestion(undefined);
        const result = await askAiForPost(client, {
          instruction: instruction.trim(),
          projectId: projectId!,
        });
        if (result) setSuggestion(result);
        else setProblem({ title: t("AI did not return a post. Write it yourself or try again.") });
      })
      .catch((caught: unknown) =>
        setProblem({
          title: t("AI could not write the post."),
          details:
            caught instanceof Error ? presentRemoteError(caught, { explicit: true }) : undefined,
        }),
      );
  if (!open) return null;
  return (
    <Popover
      anchor={anchor}
      kind="dialog"
      variant="panel"
      size="lg"
      align="start"
      flow="scroll"
      aria-label={t("Write with AI")}
      onDismiss={onClose}
    >
      <form
        className="content-popover-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && instruction.trim()) ask();
        }}
      >
        <TextareaField
          label={t("What should the post say?")}
          minRows={2}
          maxRows={6}
          autosize
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
        />
        <Button
          type="submit"
          variant={suggestion ? "secondary" : "primary"}
          size="sm"
          loading={pending.is("content.ai")}
          disabled={!!blocked || !instruction.trim()}
          aria-describedby={blocked ? reasonId : undefined}
        >
          {t("Write with AI")}
        </Button>
        {blocked ? (
          <InlineMessage tone="neutral" live="off">
            <span id={reasonId}>{blocked}</span>
          </InlineMessage>
        ) : null}
        {problem ? <InlineError details={problem.details}>{problem.title}</InlineError> : null}
        {suggestion ? (
          <Surface variant="card" padding="sm" className="content-suggestion">
            <Text as="p" size="body" className="content-preview-text">
              {suggestion.text}
            </Text>
            <span className="content-suggestion-actions">
              <Button
                variant="primary"
                size="sm"
                disabled={!!blocked}
                aria-describedby={blocked ? reasonId : undefined}
                onClick={() => {
                  onUse(suggestion);
                  setSuggestion(undefined);
                  setInstruction("");
                  onClose();
                }}
              >
                {t("Use this text")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setSuggestion(undefined)}>
                {t("Discard")}
              </Button>
            </span>
          </Surface>
        ) : null}
      </form>
    </Popover>
  );
}

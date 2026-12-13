import { useContext, useId, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { TextareaField } from "../../../shared/ui/TextareaField";
import {
  CUSTOM_OPTION_ID,
  inlineAnswerText,
  type InlineQuestionSet,
} from "../model/inlineChoiceOptions";
import { TranscriptChoiceContext } from "./TranscriptChoiceContext";

export function InlineQuestions({ questions }: { questions: InlineQuestionSet }) {
  const t = useT();
  const id = useId();
  const append = useContext(TranscriptChoiceContext);
  const [picks, setPicks] = useState<string[]>([]);
  const [custom, setCustom] = useState<string[]>([]);
  const answer = inlineAnswerText(questions, picks, custom);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {questions.groups.map(({ prompt, options }, i) => (
        <div key={i} className="flex flex-col gap-2">
          <RadioGroup
            name={`${id}-${i}`}
            label={prompt}
            value={picks[i] ?? ""}
            options={[
              ...options.map((option) => ({
                value: option.index,
                label: option.recommended ? (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {option.title}
                    <Badge tone="accent" size="xs">
                      {t("Recommended")}
                    </Badge>
                  </span>
                ) : (
                  option.title
                ),
                description: option.description,
              })),
              { value: CUSTOM_OPTION_ID, label: t("Other") },
            ]}
            onValueChange={(value) => {
              const next = picks.slice();
              next[i] = value;
              setPicks(next);
            }}
          />
          {picks[i] === CUSTOM_OPTION_ID ? (
            <TextareaField
              hideLabel
              label={t("Type your answer")}
              placeholder={t("Type your answer")}
              rows={2}
              value={custom[i] ?? ""}
              onChange={(event) => {
                const next = custom.slice();
                next[i] = event.currentTarget.value;
                setCustom(next);
              }}
            />
          ) : null}
        </div>
      ))}
      {append && answer ? (
        <Button type="button" className="self-start" onClick={() => append(answer)}>
          {t("Add to chat")}
        </Button>
      ) : null}
    </div>
  );
}

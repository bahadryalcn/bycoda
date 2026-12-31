import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { Plus, X } from "../../../shared/ui/icons";
import type { GroupingSkill } from "../index";
import type { ProposalReview } from "../model/skillGroupReview";

/**
 * One suggested group: take it or not, rename a new one, and take single skills out. A skill
 * taken out keeps its place, so one more click puts it back.
 */
export function SkillGroupProposalItem({
  review,
  skills,
  onChange,
}: {
  review: ProposalReview;
  skills: readonly GroupingSkill[];
  onChange: (review: ProposalReview) => void;
}) {
  useLocale();
  const { proposal, name, included, skipped } = review;
  return (
    <li className="grid gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Checkbox
          aria-label={t("Include {p0}", { p0: name.trim() || proposal.name })}
          checked={included}
          onChange={(event) => onChange({ ...review, included: event.currentTarget.checked })}
        />
        {proposal.groupId === undefined ? (
          <div className="min-w-0 flex-1">
            <TextField
              label={t("Group name")}
              hideLabel
              fieldSize="sm"
              value={name}
              disabled={!included}
              onChange={(event) => onChange({ ...review, name: event.currentTarget.value })}
            />
          </div>
        ) : (
          <>
            <Text size="secondary" weight="medium" truncate>
              {proposal.name}
            </Text>
            <Text size="caption" tone="secondary" className="flex-none">
              {t("Adds to your group")}
            </Text>
          </>
        )}
      </div>
      {included ? (
        <div className="flex min-w-0 flex-wrap gap-1 ps-6">
          {proposal.skillNames.map((skill) => {
            const out = skipped.includes(skill);
            const Icon = out ? Plus : X;
            return (
              <Button
                key={skill}
                size="sm"
                variant={out ? "ghost" : "secondary"}
                motion="none"
                aria-label={
                  out ? t("Add back {p0}", { p0: skill }) : t("Leave out {p0}", { p0: skill })
                }
                tooltip={skills.find((entry) => entry.name === skill)?.description || undefined}
                endIcon={<Icon className="icon-xs" strokeWidth={1.5} aria-hidden="true" />}
                onClick={() =>
                  onChange({
                    ...review,
                    skipped: out ? skipped.filter((entry) => entry !== skill) : [...skipped, skill],
                  })
                }
              >
                {skill}
              </Button>
            );
          })}
        </div>
      ) : null}
    </li>
  );
}

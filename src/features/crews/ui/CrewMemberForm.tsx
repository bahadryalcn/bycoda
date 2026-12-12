import { truncateCodeUnits } from "../../../shared/lib/text/truncate";
import { useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { TagInput } from "../../../shared/ui/TagInput";
import { TextField } from "../../../shared/ui/TextField";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { WorkflowPrompt } from "../../tasks/public/WorkflowPrompt";
import type { CrewAgent, CrewRole } from "../model/crew";
import { CREW_ROLES } from "../model/crewRoster";
import type { MemberAvatarTraits } from "../model/memberAvatarTraits";
import { memberTraits } from "../model/memberAvatars";
import { MemberAppearancePicker } from "./MemberAppearancePicker";
import { MemberAvatar } from "./MemberAvatar";
import { MemberHandleField } from "./MemberHandleField";
import { MemberModelSection } from "./MemberModelSection";
import { MemberToolsPicker } from "./MemberToolsPicker";

export function roleLabel(role: CrewRole) {
  return role === "coordinator"
    ? t("Coordinator")
    : role === "reviewer"
      ? t("Reviewer")
      : role === "advisor"
        ? t("Advisor")
        : t("Specialist");
}

/** Common role names; the owner can type any other. */
export function roleSuggestions(role: CrewRole): string[] {
  return role === "coordinator"
    ? [t("Project lead"), t("Tech lead"), t("Product manager")]
    : role === "reviewer"
      ? [t("Code reviewer"), t("QA reviewer"), t("Security reviewer")]
      : role === "advisor"
        ? [t("Architect"), t("Domain expert"), t("Security advisor")]
        : [
            t("Frontend developer"),
            t("Backend developer"),
            t("Mobile developer"),
            t("UI designer"),
            t("Test engineer"),
            t("Technical writer"),
          ];
}

/**
 * One member: name, role, model and instructions up front. Handle, groups, tools, look and
 * reviews are rare and sit under one More options. The avatar is drawn from the member's seed;
 * the owner only changes it there.
 */
export function CrewMemberForm({
  cwd,
  agent,
  onChange,
  groups,
  identity,
  tools,
  handleError,
  traits,
  nameError,
  modelError,
  reviews,
  onMoreOpen,
  autoFocus,
  machineId,
  projectId,
  modelPoolsSupported = false,
}: {
  cwd: string;
  agent: CrewAgent;
  onChange: (patch: Partial<CrewAgent>) => void;
  /** Shown when the host keeps specialty groups. */
  groups?: boolean;
  /** Shown when the host keeps member handles and avatar choices. */
  identity?: boolean;
  /** Shown when the host enforces member tool profiles. */
  tools?: boolean;
  /** A Host refusal about the handle, shown under its field. */
  handleError?: string;
  /** The look to preview when it depends on the roster (see `teamTraits`); defaults to the member alone. */
  traits?: MemberAvatarTraits;
  nameError?: string;
  /** Shown under the model choice when no model is selected (save was attempted). */
  modelError?: string;
  /** The member's reviews section, for a member of a stored crew. */
  reviews?: ReactNode;
  /** Called when More options open, so the reviews load only for a member the owner looks into. */
  onMoreOpen?: () => void;
  autoFocus?: boolean;
  /** The machine whose Host keeps model pools (`data.machine.id`); without it automatic members list their own models. */
  machineId?: string;
  /** The Host's project (`data.project.id`); with `machineId` it lists the Host tools a member can be limited to. */
  projectId?: string;
  /** `data.modelPoolsSupported`. */
  modelPoolsSupported?: boolean;
}) {
  useLocale();
  const [more, setMore] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const look = traits ?? memberTraits(agent);
  const hasMore = !!identity || !!groups || !!tools || !!reviews;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <WorkflowPrompt
        label={t("Instructions")}
        placeholder={t("e.g. Build accessible screens and follow the design system.")}
        value={agent.instructions}
        onChange={(instructions) => onChange({ instructions })}
        cwd={cwd}
        harness={agent.candidates[0]?.harness}
        header={
          <div className="flex min-w-0 flex-wrap items-start gap-1">
            <div className="flex min-w-0 flex-1 basis-40 items-start ps-1">
              <MemberAvatar traits={look} size={24} className="mt-1 shrink-0" />
              <TextField
                label={t("Member name")}
                hideLabel
                appearance="quiet"
                weight="medium"
                fieldClassName="min-w-0 flex-1"
                placeholder={t("Member name")}
                value={agent.name}
                autoFocus={autoFocus}
                error={nameError}
                maxLength={200}
                onChange={(event) => onChange({ name: event.target.value })}
              />
            </div>
            <Button
              ref={trigger}
              variant="chip"
              expanded={suggesting}
              aria-haspopup="menu"
              onClick={() => setSuggesting(!suggesting)}
            >
              {t("Suggested roles")}
            </Button>
            {suggesting ? (
              <DropdownMenu
                anchor={trigger}
                label={t("Suggested roles")}
                items={roleSuggestions(agent.role).map((name) => ({
                  kind: "item",
                  id: name,
                  label: name,
                }))}
                onPick={(name) => onChange({ name })}
                onClose={() => setSuggesting(false)}
              />
            ) : null}
          </div>
        }
        toolbar={
          <div className="@container flex min-w-0 w-full flex-wrap items-center justify-between gap-2">
            <RadioGroup
              className="max-w-60 @sm:max-w-full"
              variant="inline"
              label={t("Role")}
              value={agent.role}
              options={CREW_ROLES.map((role) => ({
                value: role,
                label: roleLabel(role),
              }))}
              onValueChange={(role) => onChange({ role: role as CrewRole })}
            />
            <MemberModelSection
              cwd={cwd}
              agent={agent}
              onChange={onChange}
              machineId={machineId}
              modelPoolsSupported={modelPoolsSupported}
              modelError={modelError}
            />
          </div>
        }
      />
      {hasMore ? (
        <Disclosure
          variant="compact"
          summary={t("More options")}
          open={more}
          onOpenChange={(open) => {
            setMore(open);
            if (open) onMoreOpen?.();
          }}
        >
          <div className="flex min-w-0 flex-col gap-4 pt-1">
            {identity ? (
              <MemberHandleField
                value={agent.handle}
                hostError={handleError}
                onChange={(handle) => onChange({ handle })}
              />
            ) : null}
            {groups ? (
              <TagInput
                label={t("Groups")}
                placeholder={t("UI, Mobile, Backend…")}
                value={agent.groups ?? []}
                normalize={(values) => [
                  ...new Set(
                    values.map((value) => truncateCodeUnits(value.trim(), 40)).filter(Boolean),
                  ),
                ]}
                maxTags={12}
                onValueChange={(next) => onChange({ groups: next.length ? next : undefined })}
              />
            ) : null}
            {tools ? (
              <MemberToolsPicker
                value={agent.tools}
                onChange={(next) => onChange({ tools: next })}
                cwd={cwd}
                machineId={machineId}
                projectId={projectId}
              />
            ) : null}
            {identity ? (
              <section
                aria-label={t("Appearance")}
                className="flex min-w-0 flex-wrap items-start gap-3"
              >
                <MemberAvatar traits={look} size={56} label={t("Member appearance preview")} />
                <div className="min-w-0 flex-1 basis-64">
                  <MemberAppearancePicker
                    traits={look}
                    chosen={!!agent.avatar}
                    onChange={(avatar) => onChange({ avatar })}
                  />
                </div>
              </section>
            ) : null}
            {reviews}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

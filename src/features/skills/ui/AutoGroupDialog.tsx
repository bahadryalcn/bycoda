import { errorText } from "../../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Text } from "../../../shared/ui/Text";
import { Settings, WandSparkles } from "../../../shared/ui/icons";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
import {
  addProposedSkillGroups,
  autoGroupSkills,
  replaceAllSkillGroups,
  useSkillGroups,
  withUniqueSkillGroupInvocations,
  type GroupingSkill,
} from "../index";
import {
  acceptedProposals,
  reviewProposals,
  skillsLeftUngrouped,
  type ProposalReview,
} from "../model/skillGroupReview";
import { SkillGroupProposalItem } from "./SkillGroupProposalItem";

/** `ungrouped` adds to the owner's groups; `all` plans every group again and replaces them. */
type Scope = "ungrouped" | "all";

/**
 * "Group with AI": asks for a plan, then lets the owner rename groups, leave groups or single
 * skills out, and save. Nothing is written before that.
 */
export function AutoGroupDialog({ cwd, skills }: { cwd: string; skills: GroupingSkill[] }) {
  useLocale();
  const { confirm, dialog } = useConfirm();
  const groups = useSkillGroups();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>("all");
  const [running, setRunning] = useState(false);
  const [review, setReview] = useState<ProposalReview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep isolated grouping request lifetime in sync with its mounted page.
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  const catalog = [...new Map(skills.map((skill) => [skill.name, skill])).values()];
  const grouped = new Set(groups.flatMap((group) => group.skillNames));
  const ungrouped = catalog.filter((skill) => !grouped.has(skill.name));
  const candidates = scope === "ungrouped" ? ungrouped : catalog;
  const replaces = scope === "all" && groups.length > 0;

  const run = async (target: Scope) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setScope(target);
    setReview(null);
    setRunning(true);
    setError(null);
    try {
      const result = await autoGroupSkills({
        cwd,
        skills: target === "ungrouped" ? ungrouped : catalog,
        existing: target === "ungrouped" ? groups : [],
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setReview(reviewProposals(result));
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRunning(false);
      }
    }
  };
  const close = () => {
    request.current?.abort();
    request.current = null;
    setRunning(false);
    setReview(null);
    setError(null);
    setOpen(false);
  };
  const accepted = acceptedProposals(review ?? []);
  const unnamed = accepted.some((group) => !group.name);
  const save = async () => {
    // Replacing deletes the owner's groups and their ids, so it runs only after an explicit danger confirm.
    if (
      replaces &&
      !(await confirm({
        title: t("Replace skill groups?"),
        message: t(
          "These groups will be deleted and cannot be restored. Installed skills stay unchanged.",
        ),
        consequences: groups.map((group) => ({ content: group.name, tone: "danger" })),
        confirmLabel: t("Replace groups"),
        danger: true,
      }))
    )
      return;
    try {
      if (replaces) replaceAllSkillGroups(withUniqueSkillGroupInvocations(accepted, []));
      else {
        const created = accepted.filter((group) => group.groupId === undefined);
        addProposedSkillGroups([
          ...accepted.filter((group) => group.groupId !== undefined),
          ...withUniqueSkillGroupInvocations(created, groups),
        ]);
      }
      close();
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  const leftOut = review ? skillsLeftUngrouped(candidates, review) : [];
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        startIcon={<WandSparkles className="icon-sm" strokeWidth={1.5} />}
        disabled={!skills.length}
        disabledReason={t("Install a skill first.")}
        onClick={() => {
          setOpen(true);
          void run(groups.length && ungrouped.length ? "ungrouped" : "all");
        }}
      >
        {t("Group with AI")}
      </Button>
      {open ? (
        <Modal
          title={t("Group with AI")}
          onClose={close}
          size="md"
          footer={
            <ModalActions>
              <Button variant="ghost" size="sm" onClick={close}>
                {t("Cancel")}
              </Button>
              {running ? null : (
                <Button variant="ghost" size="sm" onClick={() => void run(scope)}>
                  {t("Try again")}
                </Button>
              )}
              {review?.length ? (
                <Button
                  variant="primary"
                  size="sm"
                  tone={replaces ? "danger" : undefined}
                  disabled={!accepted.length || unnamed}
                  disabledReason={unnamed ? t("Enter a name.") : t("Choose at least one group.")}
                  onClick={() => void save()}
                >
                  {replaces ? t("Replace my groups") : t("Save groups")}
                </Button>
              ) : null}
            </ModalActions>
          }
        >
          <div className="grid gap-4">
            <div className="flex items-center gap-2">
              {groups.length && ungrouped.length ? (
                <SegmentedControl
                  label={t("Skills to group")}
                  size="sm"
                  value={scope}
                  onValueChange={(value) => void run(value as Scope)}
                  options={[
                    { value: "ungrouped", label: t("Ungrouped"), count: ungrouped.length },
                    { value: "all", label: t("All skills"), count: catalog.length },
                  ]}
                />
              ) : null}
              <span className="ms-auto">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={t("Manage models")}
                  onClick={() => {
                    close();
                    openModelsSettings("roles");
                  }}
                >
                  <Settings className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                </Button>
              </span>
            </div>
            {error ? (
              <ErrorNotice
                variant="banner"
                title={t("Could not group the skills.")}
                detail={error}
              />
            ) : null}
            {running ? (
              <LoadingText layout="fill" delay={false}>
                {t("Grouping {p0} skills…", { p0: candidates.length })}
              </LoadingText>
            ) : null}
            {review?.length === 0 ? (
              <EmptyState
                context="list"
                icon={null}
                description={t("No groups fit these skills.")}
              />
            ) : null}
            {review?.length ? (
              <ul aria-label={t("Suggested groups")} className="m-0 grid list-none gap-4 p-0">
                {review.map((group, index) => (
                  <SkillGroupProposalItem
                    key={index}
                    review={group}
                    skills={catalog}
                    onChange={(next) =>
                      setReview(review.map((entry, at) => (at === index ? next : entry)))
                    }
                  />
                ))}
              </ul>
            ) : null}
            {review?.length && leftOut.length ? (
              <Text as="p" size="caption" tone="secondary" leading="normal">
                {t("Stay ungrouped: {p0}", { p0: leftOut.join(", ") })}
              </Text>
            ) : null}
          </div>
        </Modal>
      ) : null}
      {dialog}
    </>
  );
}

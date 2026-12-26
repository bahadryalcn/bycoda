import { errorText } from "../../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Text } from "../../../shared/ui/Text";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Settings, WandSparkles } from "../../../shared/ui/icons";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
import {
  autoGroupSkills,
  listSkillGroups,
  replaceAllSkillGroups,
  appendSkillGroups,
  withUniqueSkillGroupInvocations,
  type GroupingSkill,
  type SkillGroupInput,
} from "../index";
export function AutoGroupDialog({ cwd, skills }: { cwd: string; skills: GroupingSkill[] }) {
  useLocale();
  const { confirm, dialog } = useConfirm();
  const [running, setRunning] = useState(false);
  const [proposal, setProposal] = useState<SkillGroupInput[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep isolated grouping request lifetime in sync with its mounted page.
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  const run = async () => {
    const controller = new AbortController();
    request.current = controller;
    setRunning(true);
    setError(null);
    try {
      const result = await autoGroupSkills({
        cwd,
        skills,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setProposal(result);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRunning(false);
      }
    }
  };
  const apply = (merge: boolean) => {
    if (!proposal) return;
    try {
      if (merge) appendSkillGroups(withUniqueSkillGroupInvocations(proposal, listSkillGroups()));
      else replaceAllSkillGroups(withUniqueSkillGroupInvocations(proposal, []));
      setProposal(null);
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  // Replacing deletes the owner's groups and their ids, so it runs only after an explicit danger confirm.
  const replace = async () => {
    const approved = await confirm({
      title: t("Replace skill groups?"),
      message: t(
        "These groups will be deleted and cannot be restored. Installed skills stay unchanged.",
      ),
      consequences: listSkillGroups().map((group) => ({ content: group.name, tone: "danger" })),
      confirmLabel: t("Replace groups"),
      danger: true,
    });
    if (approved) apply(false);
  };
  return (
    <>
      <Button
        size="sm"
        startIcon={<WandSparkles className="icon-sm" strokeWidth={1.5} />}
        disabled={running || !skills.length}
        disabledReason={skills.length ? undefined : t("Install a skill first.")}
        loading={running}
        onClick={() => {
          void run();
        }}
      >
        {t("Group with AI")}
      </Button>
      {running ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            request.current?.abort();
            request.current = null;
            setRunning(false);
          }}
        >
          {t("Cancel")}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Manage models")}
        onClick={() => openModelsSettings("roles")}
      >
        <Settings className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
      </Button>
      {error && !proposal ? (
        <div className="basis-full">
          <ErrorNotice variant="banner" title={t("Could not group the skills.")} detail={error} />
        </div>
      ) : null}
      {proposal ? (
        <Modal
          title={t("Review skill groups")}
          onClose={() => setProposal(null)}
          size="md"
          footer={
            <ModalActions>
              <Button variant="ghost" size="sm" onClick={() => setProposal(null)}>
                {t("Cancel")}
              </Button>
              {/* Replacing deletes existing groups, so it is offered only when there are some. */}
              {listSkillGroups().length ? (
                <Button variant="ghost" size="sm" tone="danger" onClick={() => void replace()}>
                  {t("Replace my groups")}
                </Button>
              ) : null}
              <Button variant="primary" size="sm" onClick={() => apply(true)}>
                {t("Add as new groups")}
              </Button>
            </ModalActions>
          }
        >
          <div className="grid gap-3">
            {error ? (
              <ErrorNotice
                variant="banner"
                title={t("Could not group the skills.")}
                detail={error}
              />
            ) : null}
            {proposal.map((group, index) => (
              <section key={index}>
                <SectionLabel count={group.skillNames.length}>{group.name}</SectionLabel>
                <Text as="p" size="secondary" tone="secondary" leading="normal">
                  {group.skillNames.join(", ")}
                </Text>
              </section>
            ))}
          </div>
        </Modal>
      ) : null}
      {dialog}
    </>
  );
}

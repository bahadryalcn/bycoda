import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { projectName } from "../../../shared/lib/paths";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import type { ReviewGuideSettings } from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { Row, SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import { SearchableProjectPicker } from "../../projects/public/SearchableProjectPicker";
import { looksLikeProject, useRecents } from "../../projects/public/recents";
import { modelsFor } from "../../sessions/public/models";
import { useReviewGuideSettings, useSaveReviewGuideSettings } from "../hooks/useReviewGuide";
import { pullRequestErrorMessage } from "../model/prErrors";

/** The harnesses a guide run supports on the Host. */
const GUIDE_HARNESSES = [
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Codex" },
] as const;
const INSTRUCTIONS_LIMIT = 4_000;

type GuideModel = ReviewGuideSettings["model"];

function modelValue(model: GuideModel): string {
  return model ? `${model.harness}\n${model.model}` : "";
}

function modelFromValue(value: string): GuideModel {
  const [harness, model] = value.split("\n");
  return harness && model ? { harness, model } : undefined;
}

/** Settings without the optional keys a cleared control leaves undefined. */
function withChange(
  settings: ReviewGuideSettings,
  change: Partial<ReviewGuideSettings>,
): ReviewGuideSettings {
  const next = { ...settings, ...change };
  return {
    enabled: next.enabled,
    ...(next.model ? { model: next.model } : {}),
    ...(next.instructions?.trim() ? { instructions: next.instructions } : {}),
  };
}

function GuideModelSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: GuideModel;
  disabled?: boolean;
  onChange: (model: GuideModel) => void;
}) {
  const t = useT();
  const current = modelValue(value);
  const options = GUIDE_HARNESSES.flatMap((harness) =>
    modelsFor(harness.id).map((model) => ({
      value: modelValue({ harness: harness.id, model: model.id }),
      label: model.name,
      group: harness.name,
    })),
  );
  // A saved model the catalog no longer lists keeps its value and shows its id.
  const missing =
    value && !options.some((option) => option.value === current)
      ? [{ value: current, label: value.model, group: value.harness }]
      : [];
  return (
    <SearchableSelect
      hideLabel
      label={label}
      value={current}
      disabled={disabled}
      options={[{ value: "", label: t("Automatic") }, ...missing, ...options]}
      onChange={(next) => onChange(modelFromValue(next))}
    />
  );
}

/**
 * Review guide settings of the Host behind a chosen project: whether guides can be written and
 * with which model for every project, and a project's own settings with its instructions.
 */
export function PrGuideSettings() {
  const t = useT();
  const recents = useRecents().filter((project) => looksLikeProject(project.path));
  const [picked, setPicked] = useState<string | undefined>();
  const cwd =
    picked && recents.some((project) => project.path === picked) ? picked : recents[0]?.path;
  const query = useReviewGuideSettings(cwd);
  const save = useSaveReviewGuideSettings(cwd);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const saveError = save.error ? pullRequestErrorMessage(save.error, t) : null;

  const projectRow = (
    <Row
      label={t("Review guide project")}
      description={t("Guide settings are kept by the Host of this project.")}
      controlWidth="wide"
    >
      <SearchableProjectPicker
        cwd={cwd ?? "~"}
        recents={recents}
        disabled={!recents.length}
        appearance="filled"
        chooseLabel={t("Review guide project")}
        actionLabel={t("Review guide project")}
        className="w-fit max-w-full min-w-0"
        buttonClassName="max-w-full"
        onSelectProject={setPicked}
      />
    </Row>
  );
  if (!cwd)
    return (
      <Row label={t("Review guides")}>
        <SettingsFeedback state="info">
          {t("Open a project to set up review guides.")}
        </SettingsFeedback>
      </Row>
    );
  const data = query.data;
  if (!data || !data.supported)
    return (
      <>
        {projectRow}
        <Row label={t("Review guides")}>
          {query.isPending ? (
            <SettingsFeedback state="loading">
              {t("Loading review guide settings…")}
            </SettingsFeedback>
          ) : query.isError ? (
            <SettingsFeedback
              state="error"
              retry={{ onRetry: () => void query.refetch(), pending: query.isFetching }}
              details={pullRequestErrorMessage(query.error, t)}
            >
              {t("Could not read the review guide settings.")}
            </SettingsFeedback>
          ) : (
            <SettingsFeedback state="info">
              {t("Update {p0} Host on this project's machine to write review guides.", {
                p0: PRODUCT_IDENTITY.displayName,
              })}
            </SettingsFeedback>
          )}
        </Row>
      </>
    );

  const { global, project } = data;
  const own = project !== null;
  const write = (scope: "global" | "project", settings: ReviewGuideSettings | null) =>
    save.mutate({ cwd, scope, settings });
  const draft = drafts[cwd] ?? project?.instructions ?? "";
  const draftDirty = own && draft !== (project?.instructions ?? "");
  return (
    <>
      {projectRow}
      <Row
        label={t("Review guides")}
        description={t(
          "An agent on the Host reads a pull request and writes a tour of it when you ask in the Guide tab.",
        )}
        scope={t("Every project on this Host")}
      >
        <Toggle
          label={t("Review guides")}
          on={global.enabled}
          onChange={(enabled) => write("global", withChange(global, { enabled }))}
        />
      </Row>
      <Row label={t("Guide model")} dependsOn={global.enabled} controlWidth="wide">
        <GuideModelSelect
          label={t("Guide model")}
          value={global.model}
          onChange={(model) => write("global", withChange(global, { model }))}
        />
      </Row>
      <Row
        label={t("Own settings for {p0}", { p0: projectName(cwd) })}
        description={t("Off: this project follows the settings above.")}
      >
        <Toggle
          label={t("Own settings for {p0}", { p0: projectName(cwd) })}
          on={own}
          onChange={(next) => write("project", next ? withChange(global, {}) : null)}
        />
      </Row>
      {own ? (
        <>
          <Row label={t("Review guides in this project")} dependsOn>
            <Toggle
              label={t("Review guides in this project")}
              on={project.enabled}
              onChange={(enabled) => write("project", withChange(project, { enabled }))}
            />
          </Row>
          <Row label={t("Guide model in this project")} dependsOn controlWidth="wide">
            <GuideModelSelect
              label={t("Guide model in this project")}
              value={project.model}
              onChange={(model) => write("project", withChange(project, { model }))}
            />
          </Row>
          <Row
            label={t("Project instructions")}
            description={t(
              "What the agent should know about this project when it writes a guide, such as areas that need a careful look.",
            )}
            dependsOn
            stacked
          >
            <div className="flex min-w-0 flex-col gap-2">
              <TextareaField
                hideLabel
                label={t("Project instructions")}
                value={draft}
                maxLength={INSTRUCTIONS_LIMIT}
                minRows={3}
                maxRows={10}
                autosize
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, [cwd]: event.target.value }))
                }
              />
              <div className="flex justify-end">
                <Button
                  disabled={!draftDirty}
                  disabledReason={t("Change the instructions first.")}
                  loading={save.isPending && save.variables?.scope === "project"}
                  loadingLabel={t("Saving…")}
                  onClick={() =>
                    save.mutate(
                      {
                        cwd,
                        scope: "project",
                        settings: withChange(project, { instructions: draft }),
                      },
                      {
                        // Text typed while the save ran stays a draft.
                        onSuccess: () =>
                          setDrafts((current) => {
                            if (current[cwd] !== draft) return current;
                            const { [cwd]: _saved, ...rest } = current;
                            return rest;
                          }),
                      },
                    )
                  }
                >
                  {t("Save instructions")}
                </Button>
              </div>
            </div>
          </Row>
        </>
      ) : null}
      {saveError ? (
        <Row label={t("Review guides")}>
          <SettingsFeedback
            state="error"
            extra={
              <ErrorDetails
                title={t("Could not save the review guide settings.")}
                detail={saveError}
              />
            }
          >
            {t("Could not save the review guide settings.")}
          </SettingsFeedback>
        </Row>
      ) : null}
    </>
  );
}

import { MetaLine } from "../../../shared/ui/MetaLine";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { ClampText } from "../../../shared/ui/ClampText";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Heading } from "../../../shared/ui/Heading";
import { InlineError } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { Badge } from "../../../shared/ui/Badge";
import { Tabs, TabList, Tab } from "../../../shared/ui/Tabs";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { ArrowLeft, X } from "../../../shared/ui/icons";
import { Spinner } from "../../../shared/ui/Spinner";
import { SkillDocumentPreview } from "./SkillDocumentPreview";
import { canDeleteSkill } from "../model/deleteSkill";
import { useRef, type ReactNode, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import type { DiscoveredSkill } from "../../../platform/tauri/fs";
import type { RemoteErrorView } from "../../connections/public/remoteFailure";
import type { SkillMachine } from "../model/skillLibrary";
import { t } from "../../../shared/i18n";
import { Sheet } from "../../../shared/ui/Sheet";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Segmented, Toggle } from "../../../shared/ui/settings";
import styles from "./SkillsPage.module.css";
import { skillSourceLabel } from "./skillSourceLabel";
import { SkillReachDetails } from "./SkillReach";
import type { SkillReach } from "../model/skillReachState";
export function SkillInspector({
  previewId,
  previewSkill,
  previewMachine,
  cwd,
  closePreview,
  policyTarget,
  policyKnown,
  policyInMachines,
  off,
  reach,
  policySaving,
  onToggle,
  saving,
  onClose,
  hasMachines,
  detailTab,
  setDetailTab,
  showMachines,
  machinesPanel,
  editingSource,
  editable,
  split,
  setEditing,
  setSplit,
  previewMode,
  setPreviewMode,
  draft,
  dirty,
  hasDraft,
  savedDocument,
  previewText,
  previewError,
  onRetry,
  onSave,
  onChange,
  onDiscard,
  renderEditor,
  renderSource,
}: {
  previewId: string;
  previewSkill: DiscoveredSkill;
  previewMachine: SkillMachine | null;
  cwd: string;
  closePreview: RefObject<HTMLButtonElement | null>;
  policyTarget: string | null;
  policyKnown: boolean;
  policyInMachines: boolean;
  off: boolean | null;
  /** How each agent gets the skill on the previewed machine; absent while unknown. */
  reach?: SkillReach;
  policySaving: boolean;
  onToggle: (enabled: boolean) => void;
  saving: boolean;
  onClose: () => void;
  hasMachines: boolean;
  detailTab: "document" | "machines";
  setDetailTab: (tab: "document" | "machines") => void;
  showMachines: boolean;
  machinesPanel: ReactNode;
  editingSource: boolean;
  editable: boolean;
  split: boolean;
  setEditing: (value: boolean) => void;
  setSplit: (value: boolean) => void;
  previewMode: "preview" | "source";
  setPreviewMode: (mode: "preview" | "source") => void;
  draft: string | null;
  dirty: boolean;
  hasDraft: boolean;
  savedDocument: { path: string; content: string } | null;
  previewText: string | null;
  previewError: RemoteErrorView | null;
  onRetry: () => void;
  onSave: () => Promise<void>;
  onChange: (text: string) => void;
  onDiscard: () => void;
  renderEditor?: (opts: {
    value: string;
    viewRef: RefObject<EditorView | null>;
    label: string;
    onChange: (text: string) => void;
    onSave: () => void;
  }) => ReactNode;
  renderSource?: (text: string) => ReactNode;
}) {
  const shownOn = previewMachine?.environmentId ?? "local";
  const savingHere =
    !policyInMachines && policyTarget === JSON.stringify([shownOn, previewSkill.path]);
  const editorView = useRef<EditorView | null>(null);
  return (
    <div className={styles.detail} id={previewId}>
      <Sheet
        modal={false}
        role="complementary"
        anchor="container"
        side="end"
        title={t("Skill preview")}
        expanded
        surface="canvas"
        dismissOnOutside={false}
        padding="none"
        scroll="none"
        initialFocus={false}
        onClose={onClose}
        header={
          <header className={styles.detailHeader}>
            <div className={styles.headingRow} aria-busy={savingHere}>
              {/* Beside the list the pane closes; where it replaces the list it goes back. */}
              <span className={styles.detailBack}>
                <Button
                  data-skill-back=""
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={t("Back")}
                  tooltip={t("Close preview (Escape)")}
                  disabled={saving}
                  onClick={() => onClose()}
                >
                  <ArrowLeft className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                </Button>
              </span>
              <Heading size="page" level={2}>
                {previewSkill.name}
              </Heading>
              {savingHere ? <Spinner size="xs" delay label={t("Saving…")} /> : null}
              {policyKnown && !policyInMachines ? (
                <Toggle
                  label={t("Enable {p0} in {p1}", {
                    p0: previewSkill.name,
                    p1: PRODUCT_IDENTITY.displayName,
                  })}
                  on={off === false}
                  disabled={policySaving}
                  onChange={onToggle}
                />
              ) : null}
              <span className={styles.detailClose}>
                <Button
                  ref={closePreview}
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={t("Close skill preview")}
                  tooltip={t("Close preview (Escape)")}
                  disabled={saving}
                  onClick={() => onClose()}
                >
                  <X className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                </Button>
              </span>
            </div>
            {previewSkill.description ? (
              <ClampText
                as="p"
                lines={2}
                size="secondary"
                leading="relaxed"
                className={styles.description}
              >
                {previewSkill.description}
              </ClampText>
            ) : null}
            <div className={styles.meta}>
              <DescriptionList size="sm" columns={2} className="w-full min-w-0">
                <DescriptionItem term={t("Source")} truncate>
                  <MetaLine
                    items={[
                      skillSourceLabel(previewSkill.source),
                      previewSkill.scope === "user"
                        ? t("All projects")
                        : previewSkill.scope === "builtin"
                          ? PRODUCT_IDENTITY.displayName
                          : t("Project"),
                    ]}
                  />
                </DescriptionItem>
                {previewMachine && (
                  <DescriptionItem term={t("Machine")} truncate>
                    {previewMachine.name}
                  </DescriptionItem>
                )}
              </DescriptionList>
              <div className="flex w-full min-w-0 items-center gap-2">
                <Text size="caption" tone="secondary" truncate>
                  {previewSkill.path}
                </Text>
                <CopyButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  label={t("Copy path")}
                  text={previewSkill.path}
                  resetKeys={[previewSkill.path]}
                />
              </div>
              {off === null && !policyInMachines ? (
                <Badge size="sm">{t("Policy unknown")}</Badge>
              ) : null}
              {off === false ? (
                <SkillReachDetails
                  reach={reach}
                  name={previewSkill.name}
                  scope={previewSkill.scope}
                  source={previewSkill.source}
                />
              ) : null}
              {previewSkill.modelInvocable === false || previewSkill.userInvocable === false ? (
                <Badge size="sm">
                  {previewSkill.modelInvocable === false
                    ? previewSkill.userInvocable === false
                      ? t("Invocation disabled")
                      : t("Manual only")
                    : t("Automatic only")}
                </Badge>
              ) : null}
              {!canDeleteSkill(previewSkill) || previewMachine ? (
                <Badge size="sm">
                  {!canDeleteSkill(previewSkill) ? t("Managed skill") : t("Read-only copy")}
                </Badge>
              ) : null}
            </div>
            <div className={styles.toolbar}>
              {hasMachines ? (
                <Tabs value={detailTab} onValueChange={setDetailTab} panels="none">
                  <TabList label={t("Skill details")}>
                    <Tab value="document">SKILL.md</Tab>
                    <Tab value="machines">{t("Machines")}</Tab>
                  </TabList>
                </Tabs>
              ) : null}
              {showMachines ? null : (
                <>
                  <Segmented
                    label={t("Markdown view")}
                    value={split ? "split" : editingSource ? "edit" : previewMode}
                    options={[
                      { value: "preview", label: t("Preview") },
                      {
                        value: editable ? "edit" : "source",
                        label: editable ? t("Edit") : t("Source"),
                      },
                      { value: "split", label: t("Split") },
                    ]}
                    onChange={(mode) => {
                      setEditing(mode === "edit");
                      setSplit(mode === "split");
                      if (mode === "preview" || mode === "source" || mode === "edit")
                        setPreviewMode(mode === "edit" ? "preview" : mode);
                    }}
                  />
                  {editable &&
                  (hasDraft ||
                    dirty ||
                    saving ||
                    (savedDocument?.path === previewSkill.path &&
                      savedDocument.content === draft)) ? (
                    <div className="ms-auto flex items-center gap-1.5">
                      {hasDraft ? (
                        <Button variant="ghost" size="sm" disabled={saving} onClick={onDiscard}>
                          {t("Discard changes")}
                        </Button>
                      ) : null}
                      {dirty ||
                      saving ||
                      (savedDocument?.path === previewSkill.path &&
                        savedDocument.content === draft) ? (
                        <Button
                          variant="primary"
                          size="sm"
                          loading={saving}
                          loadingLabel={t("Saving…")}
                          success={
                            !dirty &&
                            savedDocument?.path === previewSkill.path &&
                            savedDocument.content === draft
                          }
                          successLabel={t("Saved")}
                          tooltip={t("Save (Ctrl/Cmd+S)")}
                          disabled={!dirty || previewText === null}
                          disabledReason={
                            previewText === null
                              ? t("The skill file is still loading.")
                              : t("There are no changes to save.")
                          }
                          onClick={() => void onSave()}
                        >
                          {t("Save")}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </header>
        }
      >
        {showMachines ? (
          <div className={styles.machinesPane}>{machinesPanel}</div>
        ) : (
          <>
            <div key={previewSkill.path} className={styles.document}>
              {previewError ? (
                <InlineError
                  action={{
                    label: t("Retry"),
                    onClick: () => onRetry(),
                  }}
                  details={previewError.details || undefined}
                >
                  {t("Could not read SKILL.md.")}
                </InlineError>
              ) : draft === null ? (
                <div className={styles.rawPane}>
                  <Skeleton lines={5} label={t("Loading skill…")} />
                </div>
              ) : editingSource || split ? (
                <div className={split ? styles.split : styles.editPane}>
                  <section
                    {...surfaceAttributes(
                      split ? { frame: "pane", edge: "responsive-end" } : {},
                      styles.rawPane,
                    )}
                    aria-label={editable ? t("Skill instructions") : t("Source")}
                  >
                    {editable && renderEditor
                      ? renderEditor({
                          value: draft,
                          viewRef: editorView,
                          label: t("Skill instructions"),
                          onChange,
                          onSave: () => void onSave(),
                        })
                      : renderSource
                        ? renderSource(draft)
                        : null}
                  </section>
                  {split ? (
                    <section className={styles.previewPane} aria-label={t("Preview")}>
                      <SkillDocumentPreview
                        text={draft}
                        className={styles.reading}
                        cwd={previewMachine?.cwd ?? cwd}
                        documentPath={previewSkill.path}
                      />
                    </section>
                  ) : null}
                </div>
              ) : previewMode === "preview" ? (
                <SkillDocumentPreview
                  text={draft}
                  className={styles.reading}
                  cwd={previewMachine?.cwd ?? cwd}
                  documentPath={previewSkill.path}
                />
              ) : renderSource ? (
                renderSource(draft)
              ) : null}
            </div>
          </>
        )}
      </Sheet>
    </div>
  );
}

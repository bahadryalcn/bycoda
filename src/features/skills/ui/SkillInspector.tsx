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
import { X } from "../../../shared/ui/icons";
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
export function SkillInspector({
  previewId,
  previewSkill,
  previewMachine,
  cwd,
  closePreview,
  policyTarget,
  policyKnown,
  off,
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
  off: boolean | null;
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
  const editorView = useRef<EditorView | null>(null);
  return (
    <div className={styles.detail} id={previewId}>
      <Sheet
        modal={false}
        role="complementary"
        anchor="container"
        side="end"
        title={t("Skill preview")}
        resizable={{ min: 380, max: 900, defaultSize: 560 }}
        surface="canvas"
        dismissOnOutside={false}
        padding="none"
        scroll="none"
        initialFocus={false}
        onClose={onClose}
        header={
          <header className={styles.detailHeader}>
            <div
              className={styles.headingRow}
              aria-busy={policyTarget === JSON.stringify([shownOn, previewSkill.path])}
            >
              <Heading size="page" level={2}>
                {previewSkill.name}
              </Heading>
              {policyTarget === JSON.stringify([shownOn, previewSkill.path]) ? (
                <Spinner size="xs" delay label={t("Saving…")} />
              ) : null}
              {policyKnown ? (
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
              <div className="hidden @max-[44rem]:flex">
                <Button
                  data-skill-back=""
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  onClick={onClose}
                >
                  {t("Back")}
                </Button>
              </div>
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
            </div>
            <div className={styles.meta}>
              <DescriptionList size="sm" columns={2} className="w-full min-w-0">
                <DescriptionItem term={t("Source")} truncate>
                  {previewSkill.source} ·{" "}
                  {previewSkill.scope === "user"
                    ? t("All projects")
                    : previewSkill.scope === "builtin"
                      ? PRODUCT_IDENTITY.displayName
                      : t("Project")}
                </DescriptionItem>
                <DescriptionItem term={t("Machine")} truncate>
                  {previewMachine?.name ?? t("This computer")}
                </DescriptionItem>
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
              {off === null ? <Badge size="sm">{t("Policy unknown")}</Badge> : null}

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
            {previewSkill.description ? (
              <ClampText
                as="p"
                lines={2}
                expandable={false}
                size="secondary"
                leading="relaxed"
                className={styles.description}
              >
                {previewSkill.description}
              </ClampText>
            ) : null}
            {hasMachines ? (
              <Tabs value={detailTab} onValueChange={setDetailTab} panels="none">
                <TabList label={t("Skill details")} inset="sm">
                  <Tab value="document">SKILL.md</Tab>
                  <Tab value="machines">{t("Machines")}</Tab>
                </TabList>
              </Tabs>
            ) : null}
            {showMachines ? null : (
              <div className={styles.toolbar}>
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
                  <div className="flex items-center gap-1.5">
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
              </div>
            )}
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

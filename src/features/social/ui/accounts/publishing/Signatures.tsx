import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { t } from "../../../../../shared/i18n";
import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { Plus } from "../../../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal } from "../../../../../shared/ui/Modal";
import { Skeleton } from "../../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../../shared/ui/SkeletonList";
import { Group, Row } from "../../../../../shared/ui/settings";
import { Switch } from "../../../../../shared/ui/Switch";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { TextField } from "../../../../../shared/ui/TextField";
import type { PostSignature, PostSignatureSaveInput } from "../../../model/publishingKit";
import { invalidateKit } from "../../common/kitCache";
import { ProjectField, RecordActions, RecordDialogActions } from "../../common/RecordControls";
import { kitErrorText, usePostSignatures } from "../../content/useContentKit";
import { useAccountWrite } from "../useAccountWrite";
import type { KitSettingsProps } from "./AccountSets";

const PREVIEW_LENGTH = 120;

export type SignaturesProps = Omit<KitSettingsProps, "accounts"> & {
  id?: string;
  /** Places the primary "+ New signature" button when populated (for example in PostsActions). */
  renderAdd?: (action: ReactNode) => ReactNode;
  /** Hides the Group heading when a tab already names the section. */
  hideTitle?: boolean;
};

/** Texts for the end of a post, per project or for all of them. */
export function Signatures({
  id,
  client,
  projects,
  projectId,
  disabledReason,
  renderAdd,
  hideTitle = false,
}: SignaturesProps) {
  const cache = useQueryClient();
  const signatures = usePostSignatures(client, projectId);
  const [editing, setEditing] = useState<PostSignature | "new">();
  const confirmation = useConfirm();

  const scopeName = (signature: PostSignature) =>
    signature.projectId
      ? (projects.find((project) => project.id === signature.projectId)?.name ??
        t("Unknown project"))
      : t("All projects");
  const remove = (signature: PostSignature) =>
    void confirmation
      .confirm({
        title: t("Delete the signature {p0}?", { p0: signature.name }),
        message: t("Account sets and feeds that use it continue without a signature."),
        consequences: [t("Posts that already contain this text keep it.")],
        confirmLabel: t("Delete"),
        onConfirm: async () => {
          await client.request("signatures.delete", { id: signature.id });
          invalidateKit(cache, client);
        },
      })
      .catch(() => undefined);

  const addButton = (
    <Button
      variant={renderAdd ? "primary" : "secondary"}
      size="sm"
      startIcon={<Plus className="icon-sm" aria-hidden />}
      disabled={!!disabledReason}
      disabledReason={disabledReason}
      onClick={() => setEditing("new")}
    >
      {t("New signature")}
    </Button>
  );

  const items = signatures.data ?? [];
  const populated = !signatures.isPending && !signatures.isError && items.length > 0;

  return (
    <>
      {populated && renderAdd ? renderAdd(addButton) : null}
      {signatures.isError ? (
        <InlineError
          details={kitErrorText(signatures.error)}
          retry={{ onRetry: () => void signatures.refetch(), pending: signatures.isFetching }}
        >
          {t("Could not load the signatures.")}
        </InlineError>
      ) : signatures.isPending ? (
        <Skeleton
          delay={false}
          label={t("Loading…")}
          placeholder={<SkeletonList lines={2} rows={3} trailing="control" seed={2} />}
        />
      ) : !items.length ? (
        <EmptyState
          context="page"
          title={t("No signatures yet")}
          description={t("Text for the end of a post, such as hashtags or a link.")}
          action={{
            label: t("New signature"),
            onClick: () => setEditing("new"),
            disabled: !!disabledReason,
          }}
        />
      ) : (
        <Group
          id={id}
          title={hideTitle ? "" : t("Signatures")}
          description={
            hideTitle ? undefined : t("Text for the end of a post, such as hashtags or a link.")
          }
          action={renderAdd ? undefined : addButton}
        >
          {items.map((signature) => (
            <Row
              key={signature.id}
              label={signature.name}
              description={truncateGraphemes(signature.text.replace(/\s+/g, " "), PREVIEW_LENGTH)}
              scope={[scopeName(signature), signature.autoAdd ? t("Added automatically") : ""]
                .filter(Boolean)
                .join(", ")}
            >
              <RecordActions
                name={signature.name}
                disabledReason={disabledReason}
                onEdit={() => setEditing(signature)}
                onDelete={() => remove(signature)}
              />
            </Row>
          ))}
        </Group>
      )}
      {editing ? (
        <SignatureDialog
          client={client}
          projects={projects}
          projectId={projectId}
          disabledReason={disabledReason}
          signatures={items}
          signature={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {confirmation.dialog}
    </>
  );
}

function SignatureDialog({
  client,
  projects,
  projectId,
  disabledReason,
  signatures,
  signature,
  onClose,
}: Omit<KitSettingsProps, "accounts"> & {
  signatures: PostSignature[];
  signature?: PostSignature;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const [name, setName] = useState(signature?.name ?? "");
  const [text, setText] = useState(signature?.text ?? "");
  const [project, setProject] = useState(
    signature ? (signature.projectId ?? "") : (projectId ?? ""),
  );
  const [autoAdd, setAutoAdd] = useState(signature?.autoAdd ?? false);
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The signature could not be saved."),
  );
  const saving = is("signature");
  const blocked =
    disabledReason ??
    (!name.trim() ? t("Enter a name.") : text.trim() ? undefined : t("Enter the text."));
  // The Host keeps one automatic signature per scope and turns the previous one off.
  const replaced = autoAdd
    ? signatures.find(
        (item) => item.autoAdd && item.id !== signature?.id && (item.projectId ?? "") === project,
      )
    : undefined;

  const save = () => {
    const input: PostSignatureSaveInput = {
      ...(signature ? { id: signature.id } : {}),
      name: name.trim(),
      text: text.trim(),
      ...(project ? { projectId: project } : {}),
      autoAdd,
    };
    void write("signature", () => client.request<PostSignature>("signatures.save", input))
      .then((saved) => {
        if (!saved) return;
        invalidateKit(cache, client);
        onClose();
      })
      .catch(() => undefined);
  };

  return (
    <Modal
      title={signature ? t("Edit signature") : t("New signature")}
      size="md"
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <RecordDialogActions
          failureTitle={failureTitle}
          details={details}
          blocked={blocked}
          saving={saving}
          onCancel={onClose}
          onSave={save}
        />
      }
    >
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <TextField
          label={t("Name")}
          value={name}
          maxLength={100}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
        />
        <TextareaField
          label={t("Text")}
          value={text}
          maxLength={2000}
          minRows={3}
          disabled={saving}
          onChange={(event) => setText(event.target.value)}
        />
        <ProjectField
          projects={projects}
          value={project}
          anyLabel={t("All projects")}
          disabled={saving}
          onChange={setProject}
        />
        <Switch
          label={t("Add to new posts automatically")}
          labelPosition="start"
          checked={autoAdd}
          disabled={saving}
          onCheckedChange={setAutoAdd}
        />
        {replaced ? (
          <InlineMessage tone="info">
            {t("{p0} is no longer added automatically once you save.", { p0: replaced.name })}
          </InlineMessage>
        ) : null}
      </div>
    </Modal>
  );
}

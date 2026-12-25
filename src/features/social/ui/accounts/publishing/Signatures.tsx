import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal } from "../../../../../shared/ui/Modal";
import { Row } from "../../../../../shared/ui/settings";
import { Switch } from "../../../../../shared/ui/Switch";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { TextField } from "../../../../../shared/ui/TextField";
import type { PostSignature, PostSignatureSaveInput } from "../../../model/publishingKit";
import { invalidateKit } from "../../common/kitCache";
import { ProjectField, RecordActions, RecordDialogActions } from "../../common/RecordControls";
import { usePostSignatures } from "../../content/useContentKit";
import { useAccountWrite } from "../useAccountWrite";
import type { KitSettingsProps } from "./AccountSets";
import { KitGroup } from "./KitGroup";

const PREVIEW_LENGTH = 120;

/** Texts for the end of a post, per project or for all of them. */
export function Signatures({
  id,
  client,
  projects,
  projectId,
  disabledReason,
}: Omit<KitSettingsProps, "accounts"> & { id: string }) {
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

  return (
    <>
      <KitGroup
        id={id}
        title={t("Signatures")}
        description={t("Text for the end of a post, such as hashtags or a link.")}
        addLabel={t("New signature")}
        onAdd={() => setEditing("new")}
        disabledReason={disabledReason}
        query={signatures}
        failureTitle={t("Could not load the signatures.")}
        empty={t("No signatures yet.")}
      >
        {(signature) => (
          <Row
            key={signature.id}
            label={signature.name}
            description={truncateGraphemes(signature.text.replace(/\s+/g, " "), PREVIEW_LENGTH)}
            scope={[scopeName(signature), signature.autoAdd ? t("Added automatically") : ""]
              .filter(Boolean)
              .join(" · ")}
          >
            <RecordActions
              name={signature.name}
              disabledReason={disabledReason}
              onEdit={() => setEditing(signature)}
              onDelete={() => remove(signature)}
            />
          </Row>
        )}
      </KitGroup>
      {editing ? (
        <SignatureDialog
          client={client}
          projects={projects}
          projectId={projectId}
          disabledReason={disabledReason}
          signatures={signatures.data ?? []}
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

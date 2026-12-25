import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { Modal } from "../../../../../shared/ui/Modal";
import { Row } from "../../../../../shared/ui/settings";
import { TextField } from "../../../../../shared/ui/TextField";
import type { HostProject } from "../../../../connections/public/protocol";
import type { PostSet, PostSetSaveInput } from "../../../model/publishingKit";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { invalidateKit } from "../../common/kitCache";
import { ProjectField, RecordActions, RecordDialogActions } from "../../common/RecordControls";
import { usePostSets, usePostSignatures } from "../../content/useContentKit";
import { useAccountWrite } from "../useAccountWrite";
import { AccountsField, SignatureField, useSignatureChoice } from "./KitFields";
import { KitGroup } from "./KitGroup";

export type KitSettingsProps = {
  client: SocialClient;
  accounts: SocialAccount[];
  projects: HostProject[];
  projectId?: string;
  /** Why records cannot be changed now; undefined while they can. */
  disabledReason?: string;
};

/** Saved choices of accounts for the post editor: rename, change accounts and signature, delete. */
export function AccountSets({
  id,
  client,
  accounts,
  projects,
  projectId,
  disabledReason,
}: KitSettingsProps & { id: string }) {
  const cache = useQueryClient();
  const sets = usePostSets(client, projectId);
  const signatures = usePostSignatures(client, projectId);
  const [editing, setEditing] = useState<PostSet | "new">();
  const confirmation = useConfirm();

  const summary = (set: PostSet) => {
    const names = accounts.filter(({ id }) => set.accountIds.includes(id)).map(({ name }) => name);
    const missing = set.accountIds.length - names.length;
    const signature = signatures.data?.find((item) => item.id === set.signatureId);
    return [
      names.join(", "),
      missing ? t("{p0} no longer available", { p0: missing }) : "",
      signature ? t("Signature: {p0}", { p0: signature.name }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const remove = (set: PostSet) =>
    void confirmation
      .confirm({
        title: t("Delete the account set {p0}?", { p0: set.name }),
        message: t("The accounts and the posts made with this set stay."),
        confirmLabel: t("Delete"),
        onConfirm: async () => {
          await client.request("sets.delete", { id: set.id });
          invalidateKit(cache, client);
        },
      })
      .catch(() => undefined);

  return (
    <>
      <KitGroup
        id={id}
        title={t("Account sets")}
        description={t("A set fills in its accounts and their options in the post editor.")}
        addLabel={t("New set")}
        onAdd={() => setEditing("new")}
        disabledReason={disabledReason}
        query={sets}
        failureTitle={t("Could not load the account sets.")}
        empty={t("No account sets yet.")}
      >
        {(set) => (
          <Row key={set.id} label={set.name} description={summary(set)}>
            <RecordActions
              name={set.name}
              disabledReason={disabledReason}
              onEdit={() => setEditing(set)}
              onDelete={() => remove(set)}
            />
          </Row>
        )}
      </KitGroup>
      {editing ? (
        <AccountSetDialog
          client={client}
          accounts={accounts}
          projects={projects}
          projectId={projectId}
          disabledReason={disabledReason}
          set={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {confirmation.dialog}
    </>
  );
}

function AccountSetDialog({
  client,
  accounts,
  projects,
  projectId,
  disabledReason,
  set,
  onClose,
}: KitSettingsProps & { set?: PostSet; onClose: () => void }) {
  const cache = useQueryClient();
  const [name, setName] = useState(set?.name ?? "");
  const [project, setProject] = useState(set ? (set.projectId ?? "") : (projectId ?? ""));
  const [accountIds, setAccountIds] = useState(set?.accountIds ?? []);
  const [signatureId, setSignatureId] = useState(set?.signatureId ?? "");
  const signature = useSignatureChoice(client, project, signatureId);
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The account set could not be saved."),
  );
  const saving = is("set");
  const blocked =
    disabledReason ??
    (!name.trim()
      ? t("Enter a name.")
      : accountIds.length
        ? undefined
        : t("Choose at least one account."));

  const save = () => {
    // The options of each account stay as they are: the Host keeps them when they are left out.
    const input: PostSetSaveInput = {
      ...(set ? { id: set.id } : {}),
      name: name.trim(),
      accountIds,
      ...(project ? { projectId: project } : {}),
      ...(signature.value ? { signatureId: signature.value } : {}),
    };
    void write("set", () => client.request<PostSet>("sets.save", input))
      .then((saved) => {
        if (!saved) return;
        invalidateKit(cache, client);
        onClose();
      })
      .catch(() => undefined);
  };

  return (
    <Modal
      title={set ? t("Edit account set") : t("New account set")}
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
        <ProjectField
          projects={projects}
          value={project}
          anyLabel={t("All projects")}
          disabled={saving}
          onChange={setProject}
        />
        <AccountsField
          accounts={accounts}
          value={accountIds}
          disabled={saving}
          onChange={setAccountIds}
        />
        <SignatureField choice={signature} disabled={saving} onChange={setSignatureId} />
      </div>
    </Modal>
  );
}

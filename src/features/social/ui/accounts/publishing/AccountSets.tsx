import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { Plus } from "../../../../../shared/ui/icons";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { Modal } from "../../../../../shared/ui/Modal";
import { Skeleton } from "../../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../../shared/ui/SkeletonList";
import { Group, Row } from "../../../../../shared/ui/settings";
import { TextField } from "../../../../../shared/ui/TextField";
import type { HostProject } from "../../../../connections/public/protocol";
import type { PostSet, PostSetSaveInput } from "../../../model/publishingKit";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { invalidateKit } from "../../common/kitCache";
import { ProjectField, RecordActions, RecordDialogActions } from "../../common/RecordControls";
import { kitErrorText, usePostSets, usePostSignatures } from "../../content/useContentKit";
import { useAccountWrite } from "../useAccountWrite";
import { AccountsField, SignatureField, useSignatureChoice } from "./KitFields";

export type KitSettingsProps = {
  client: SocialClient;
  accounts: SocialAccount[];
  projects: HostProject[];
  projectId?: string;
  /** Why records cannot be changed now; undefined while they can. */
  disabledReason?: string;
};

export type AccountsReadState = {
  loading: boolean;
  error?: unknown;
  fetching?: boolean;
  onRetry: () => void;
};

export type AccountSetsProps = KitSettingsProps & {
  id?: string;
  /** Independent status of the accounts query so slow or failed reads never look like zero accounts. */
  accountsState?: AccountsReadState;
  /** Opens Connect account when empty at zero accounts. */
  onConnectAccount?: () => void;
  /** Places the primary "+ New set" button when populated (for example in PostsActions). */
  renderAdd?: (action: ReactNode) => ReactNode;
  /** Hides the Group heading when a tab already names the section. */
  hideTitle?: boolean;
};

/** Saved choices of accounts for the post editor: rename, change accounts and signature, delete. */
export function AccountSets({
  id,
  client,
  accounts,
  accountsState,
  projects,
  projectId,
  disabledReason,
  onConnectAccount,
  renderAdd,
  hideTitle = false,
}: AccountSetsProps) {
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
      .join(", ");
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

  const addDisabledReason =
    disabledReason ?? (!accounts.length ? t("Connect an account first.") : undefined);
  const addButton = (
    <Button
      variant={renderAdd ? "primary" : "secondary"}
      size="sm"
      startIcon={<Plus className="icon-sm" aria-hidden />}
      disabled={!!addDisabledReason}
      disabledReason={addDisabledReason}
      onClick={() => setEditing("new")}
    >
      {t("New set")}
    </Button>
  );

  const items = sets.data ?? [];
  const accountsLoading = accountsState?.loading ?? false;
  const accountsError = accountsState?.error;
  const populated =
    !sets.isPending && !sets.isError && !accountsLoading && !accountsError && items.length > 0;

  return (
    <>
      {populated && renderAdd ? renderAdd(addButton) : null}
      {sets.isError ? (
        <InlineError
          details={kitErrorText(sets.error)}
          retry={{
            onRetry: () => {
              void sets.refetch();
              if (accountsError) accountsState?.onRetry();
            },
            pending: sets.isFetching || accountsState?.fetching,
          }}
        >
          {t("Could not load the account sets.")}
        </InlineError>
      ) : accountsError ? (
        <InlineError
          details={kitErrorText(accountsError)}
          retry={{ onRetry: () => accountsState?.onRetry(), pending: accountsState?.fetching }}
        >
          {t("Could not load the accounts.")}
        </InlineError>
      ) : sets.isPending || accountsLoading ? (
        <Skeleton
          delay={false}
          label={t("Loading…")}
          placeholder={<SkeletonList lines={2} rows={3} trailing="control" seed={1} />}
        />
      ) : !items.length ? (
        !accounts.length ? (
          <EmptyState
            context="page"
            title={t("No accounts yet")}
            description={t("Connect an account to save account sets.")}
            action={
              onConnectAccount
                ? {
                    label: t("Connect account"),
                    onClick: onConnectAccount,
                    disabled: !!disabledReason,
                  }
                : undefined
            }
          />
        ) : (
          <EmptyState
            context="page"
            title={t("No account sets yet")}
            description={t("A set fills in its accounts and their options in the post editor.")}
            action={{
              label: t("New set"),
              onClick: () => setEditing("new"),
              disabled: !!disabledReason,
            }}
          />
        )
      ) : (
        <Group
          id={id}
          title={hideTitle ? "" : t("Account sets")}
          description={
            hideTitle
              ? undefined
              : t("A set fills in its accounts and their options in the post editor.")
          }
          action={renderAdd ? undefined : addButton}
        >
          {items.map((set) => (
            <Row key={set.id} label={set.name} description={summary(set)}>
              <RecordActions
                name={set.name}
                disabledReason={disabledReason}
                onEdit={() => setEditing(set)}
                onDelete={() => remove(set)}
              />
            </Row>
          ))}
        </Group>
      )}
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

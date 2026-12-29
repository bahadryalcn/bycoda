import { describeRemoteError } from "../../connections/public/remoteFailure";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Button } from "../../../shared/ui/Button";
import { TextField } from "../../../shared/ui/TextField";
import { t, useLocale } from "../../../shared/i18n/git";
import { useActionState, useEffect, useId, useMemo, useRef, useState } from "react";
import { useProjectBranchesState } from "../hooks/useProjectBranches";
import { LAYER } from "../../../shared/lib/layers";
import { type Worktree } from "../model/worktrees";
import { createProjectWorktree } from "../model/remoteWorktrees";
import { readablePath } from "../../../shared/lib/paths";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";

export function CreateWorktreeDialog({
  cwd,
  baseCwd,
  defaultRoot,
  onCreated,
  onCancel,
}: {
  cwd: string;
  baseCwd: string;
  defaultRoot?: string;
  onCreated: (tree: Worktree) => void | Promise<void>;
  onCancel: () => void;
}) {
  const locale = useLocale();
  const {
    branches,
    settled,
    unreachable,
    error: branchLoadError,
  } = useProjectBranchesState(baseCwd, true);
  // The picker only presents the lookup: git is still answering, or answered without a branch list.
  const branchLoading = !settled;
  const branchError =
    settled && (!branches || unreachable)
      ? (branchLoadError ?? t("Couldn’t load branches for this project."))
      : undefined;
  const [name, setName] = useState("");
  const [base, setBase] = useState("HEAD");
  const [existing, setExisting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();
  useEffect(() => {
    if (existing) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [existing]);
  const localBranches = useMemo(
    () =>
      (branches?.branches ?? [])
        .filter((branch) => !branch.remote)
        .map((branch) => ({ value: branch.name, label: branch.name })),
    [branches],
  );
  const baseOptions = useMemo(
    () => [
      {
        value: "HEAD",
        label: t("Current commit{p0}", {
          p0: branches?.current ? ` (${branches.current})` : "",
        }),
        keywords: "HEAD current commit",
      },
      ...(branches?.branches ?? []).map((branch) => {
        const ref = branch.remote ? `${branch.remote}/${branch.name}` : branch.name;
        return { value: ref, label: ref };
      }),
    ],
    [locale, branches],
  );
  const [failure, submit, busy] = useActionState<
    { presented: string; details: string } | undefined,
    FormData
  >(async () => {
    if (!name.trim()) return;
    try {
      const tree = await createProjectWorktree(baseCwd, name.trim(), base, existing);
      await onCreated(tree);
    } catch (err) {
      const described = describeRemoteError(err);
      return { presented: described.message, details: described.details };
    }
  }, undefined);
  return (
    <Modal
      languageDomain="git"
      title={t("Create worktree")}
      size="sm"
      onClose={() => {
        if (!busy) onCancel();
      }}
      footer={
        <ModalActions reason={name.trim() ? undefined : t("Enter a name.")}>
          <Button variant="ghost" motion="none" type="button" disabled={busy} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            motion="none"
            type="submit"
            form={formId}
            loading={busy}
            disabled={busy || !name.trim()}
          >
            {t("Create")}
          </Button>
        </ModalActions>
      }
    >
      <form id={formId} className="flex flex-col gap-4" action={submit}>
        <div className="flex items-center gap-1">
          <SegmentedControl
            className="min-w-0 flex-1"
            label={t("Branch type")}
            value={existing ? "existing" : "new"}
            options={[
              { value: "new", label: t("New branch"), disabled: busy },
              { value: "existing", label: t("Existing branch"), disabled: busy },
            ]}
            onValueChange={(value) => {
              setExisting(value === "existing");
              setName("");
            }}
          />
          <InfoPopover className="shrink-0">
            <span>
              {t(
                "An independent worktree of {p0}. Existing uncommitted changes stay in their current worktree.",
                { p0: readablePath(cwd) },
              )}
            </span>
            {defaultRoot ? (
              <span>{t("Created in {p0}", { p0: readablePath(defaultRoot) })}</span>
            ) : null}
          </InfoPopover>
        </div>
        {existing ? (
          <SearchableSelect
            label={t("Branch")}
            value={name}
            disabled={busy}
            options={localBranches}
            loading={branchLoading}
            loadingLabel={t("Loading branches…")}
            error={branchError}
            onChange={setName}
            placeholder={t("Choose a branch…")}
            searchPlaceholder={t("Search local branches…")}
            emptyLabel={t("No matching local branches")}
            layer={LAYER.dialogPopover}
          />
        ) : (
          <TextField
            label={t("New branch name")}
            aria-label={t("New branch name")}
            ref={input}
            value={name}
            disabled={busy}
            placeholder={t("feature/my-task")}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        )}
        {!existing && (
          <SearchableSelect
            label={t("Start from")}
            value={base}
            disabled={busy}
            options={baseOptions}
            loading={branchLoading}
            loadingLabel={t("Loading branches…")}
            error={branchError}
            onChange={setBase}
            searchPlaceholder={t("Search branches and refs…")}
            layer={LAYER.dialogPopover}
          />
        )}
        {failure ? (
          <InlineError details={failure.details}>
            {failure.presented && failure.presented !== failure.details
              ? `${t("Couldn’t create worktree")}. ${failure.presented}`
              : t("Couldn’t create worktree")}
          </InlineError>
        ) : null}
      </form>
    </Modal>
  );
}

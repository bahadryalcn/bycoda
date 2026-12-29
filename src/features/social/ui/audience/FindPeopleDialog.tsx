import { Code } from "../../../../shared/ui/Code";
import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { NumberField } from "../../../../shared/ui/NumberField";
import { TextField } from "../../../../shared/ui/TextField";
import type { Capability, SocialAccount } from "../../model/social";
import type { SocialList } from "../../model/audience";
import type { CollectResult } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { TechnicalDetails } from "../common/TechnicalDetails";
import { Select } from "../../../../shared/ui/Select";
import { capabilityReasonText } from "../common/capabilityText";
import { PlatformIcon } from "../common/PlatformIcon";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { accountOptionLabel } from "./audienceModel";
import {
  FIND_PEOPLE_KINDS,
  buildFindPeopleSource,
  captureSourceLabel,
  emptyFindPeopleForm,
  findPeopleNeeds,
  type CaptureSourceKind,
  type FindPeopleForm,
} from "./findPeopleSource";

export const COLLECT_LIMIT_MAX = 500;

export type FindPeopleDialogProps = {
  client: SocialClient;
  accounts: readonly SocialAccount[];
  capabilities?: Record<string, Capability[]>;
  lists: readonly SocialList[];
  onOpenAccounts?: () => void;
  onClose: () => void;
  /** Called after a collection ran, so the table can reload. */
  onCollected: (result: CollectResult) => void;
};

/** The one primary action of the People screen: pick an account and a source, then collect. */
export function FindPeopleDialog({
  client,
  accounts,
  capabilities,
  lists,
  onOpenAccounts,
  onClose,
  onCollected,
}: FindPeopleDialogProps) {
  const [form, setForm] = useState<FindPeopleForm>(() => emptyFindPeopleForm(accounts[0]?.id));
  const [listId, setListId] = useState(lists.find((list) => list.kind === "static")?.id ?? "");
  const [limit, setLimit] = useState("100");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<CollectResult>();

  const built = buildFindPeopleSource(form);
  const limitValue = Number(limit);
  const limitValid =
    Number.isInteger(limitValue) && limitValue >= 1 && limitValue <= COLLECT_LIMIT_MAX;
  const collectCapability = form.accountId
    ? capabilities?.[form.accountId]?.find((item) => item.operation === "audience.collect")
    : undefined;
  const collectUnavailable =
    collectCapability !== undefined && collectCapability.status !== "available"
      ? collectCapability
      : undefined;
  const reason = !accounts.length
    ? t("Connect an account first.")
    : "error" in built
      ? built.error
      : !limitValid
        ? t("Enter a whole number from 1 to {p0}.", { p0: COLLECT_LIMIT_MAX })
        : undefined;
  const needs = findPeopleNeeds(form.kind);

  async function run() {
    if ("error" in built || !limitValid) return;
    setRunning(true);
    setError(undefined);
    setResult(undefined);
    try {
      const collected = await client.audience.collect({
        source: built.source,
        targetListId: listId || undefined,
        limit: limitValue,
      });
      setResult(collected);
      onCollected(collected);
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <Modal
      title={t("Find people")}
      description={t("Collects public people from one of your accounts. Nothing is sent to them.")}
      onClose={() => {
        if (!running) onClose();
      }}
      size="lg"
      footerStart={
        error ? <InlineError details={error}>{t("Could not find people.")}</InlineError> : undefined
      }
      footer={
        <ModalActions reason={error ? undefined : reason}>
          <Button variant="ghost" disabled={running} onClick={onClose}>
            {result ? t("Done") : t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={running}
            disabled={Boolean(reason)}
            onClick={() => void run().catch(() => undefined)}
          >
            {t("Find people")}
          </Button>
        </ModalActions>
      }
    >
      <div className="audience-stack">
        {!accounts.length && onOpenAccounts ? (
          <InlineMessage tone="warning">
            {t("Connect an account before finding people.")}{" "}
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                onClose();
                onOpenAccounts();
              }}
            >
              {t("Connect account")}
            </Button>
          </InlineMessage>
        ) : null}
        <div className="audience-pair">
          <Select
            label={t("Account")}
            value={form.accountId}
            disabled={running || !accounts.length}
            options={accounts.map((account) => ({
              value: account.id,
              label: accountOptionLabel(account),
              icon: <PlatformIcon platform={account.platform} />,
            }))}
            onValueChange={(accountId) => setForm({ ...form, accountId })}
          />
          <Select
            label={t("Where to look")}
            value={form.kind}
            disabled={running}
            options={FIND_PEOPLE_KINDS.map((kind: CaptureSourceKind) => ({
              value: kind,
              label: captureSourceLabel(kind),
            }))}
            onValueChange={(kind) => setForm({ ...form, kind: kind as CaptureSourceKind })}
          />
        </div>
        {collectUnavailable ? (
          <InlineMessage tone="warning">
            {t("Finding people is not available for this account right now.")}{" "}
            {capabilityReasonText(collectUnavailable)}
          </InlineMessage>
        ) : null}
        {needs === "postRef" ? (
          <TextField
            label={t("Post link or ID (optional)")}
            placeholder={t("Leave empty to use all recent posts")}
            value={form.postRef}
            disabled={running}
            onChange={(event) => setForm({ ...form, postRef: event.target.value })}
          />
        ) : null}
        {needs === "query" ? (
          <TextField
            label={t("Keyword or hashtag")}
            value={form.query}
            disabled={running}
            onChange={(event) => setForm({ ...form, query: event.target.value })}
          />
        ) : null}
        {needs === "handle" ? (
          <TextField
            label={t("Account handle")}
            placeholder="@name"
            value={form.handle}
            disabled={running}
            onChange={(event) => setForm({ ...form, handle: event.target.value })}
          />
        ) : null}
        <div className="audience-pair">
          <Select
            label={t("Add them to")}
            value={listId}
            disabled={running}
            options={[
              { value: "", label: t("Only All people") },
              ...lists
                .filter((list) => list.kind === "static")
                .map((list) => ({ value: list.id, label: list.name })),
            ]}
            onValueChange={setListId}
          />
          <NumberField
            label={t("Maximum people")}
            min={1}
            max={COLLECT_LIMIT_MAX}
            value={limit}
            disabled={running}
            error={
              limitValid
                ? undefined
                : t("Enter a whole number from 1 to {p0}.", {
                    p0: COLLECT_LIMIT_MAX,
                  })
            }
            onChange={(event) => setLimit(event.target.value)}
          />
        </div>
        {result && !result.unsupported ? (
          <InlineMessage tone="success">
            {t("{p0} added, {p1} skipped", {
              p0: formatNumber(result.collected),
              p1: formatNumber(result.skipped),
            })}
          </InlineMessage>
        ) : null}
        {result?.unsupported ? (
          <InlineMessage tone="warning">
            {t("This search is not available for this account yet. Try another source.")}
            <TechnicalDetails>
              <Code>{result.unsupported}</Code>
            </TechnicalDetails>
          </InlineMessage>
        ) : null}
      </div>
    </Modal>
  );
}

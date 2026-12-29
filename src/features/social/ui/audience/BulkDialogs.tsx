import { redactDiagnosticText } from "@bycoda/account-contracts";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { useEffect, useId, useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { TextField } from "../../../../shared/ui/TextField";
import type { SocialList, SocialPerson } from "../../model/audience";
import type { Sequence } from "../../model/outreach";
import type { SocialClient } from "../../model/socialClient";
import { Select } from "../../../../shared/ui/Select";
import { AudienceReportList } from "./AudienceReportList";
import {
  addTag,
  addToList,
  addToSequence,
  listMemberLimitReason,
  type BulkResult,
} from "./audienceBulk";
import { errorMessage } from "./audienceModel";
import { presentRemoteError } from "../../../connections/public/remoteFailure";

export type BulkAction = "list" | "tag" | "sequence";

export type BulkDialogProps = {
  client: SocialClient;
  action: BulkAction;
  people: readonly Pick<SocialPerson, "id" | "name" | "tags">[];
  lists: readonly SocialList[];
  onCreateList?: () => void;
  onOpenRules?: () => void;
  onClose: () => void;
  /** Called after the action ran, so the table can reload. */
  onDone: () => void;
};

function titleOf(action: BulkAction): string {
  switch (action) {
    case "list":
      return t("Add to list");
    case "tag":
      return t("Add a tag");
    case "sequence":
      return t("Add to series");
  }
}

type DialogResult = BulkResult | Awaited<ReturnType<SocialClient["lists"]["addMembers"]>>;

function summaryOf(result: DialogResult): string {
  if ("added" in result)
    return t("{p0} added, {p1} skipped", {
      p0: formatNumber(result.added),
      p1: formatNumber(result.skipped),
    });
  return t("{p0} updated, {p1} could not be updated", {
    p0: formatNumber(result.done),
    p1: formatNumber(result.failed.length),
  });
}

/** One dialog for the three "add the selected people" actions. Each shows how many worked. */
export function BulkDialog({
  client,
  action,
  people,
  lists,
  onCreateList,
  onOpenRules,
  onClose,
  onDone,
}: BulkDialogProps) {
  const ids = people.map((person) => person.id);
  const staticLists = lists.filter((list) => list.kind === "static");
  const [listId, setListId] = useState(staticLists[0]?.id ?? "");
  const [sequenceId, setSequenceId] = useState("");
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [sequencesLoaded, setSequencesLoaded] = useState(false);
  const [tag, setTag] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<{ title: string; details: string }>();
  const [result, setResult] = useState<DialogResult>();
  const failures = result && "failed" in result ? result.failed : [];
  const hasSkipped = result && "skipped" in result && result.skipped > 0;

  const reasonId = useId();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Load series choices for this dialog and ignore results after close.
  useEffect(() => {
    if (action !== "sequence") return;
    let active = true;
    setSequencesLoaded(false);
    client.sequences
      .list()
      .then((listResult) => {
        if (!active) return;
        setSequences(listResult.items);
        setSequencesLoaded(true);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError({
          title: t("Could not read message series."),
          details: errorMessage(err),
        });
        setSequencesLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [action, client]);

  const limitReason = action === "tag" ? undefined : listMemberLimitReason(ids.length);
  const reason =
    limitReason ??
    (action === "list" && !listId
      ? staticLists.length
        ? t("Choose a list.")
        : t("Create a list first.")
      : action === "tag" && !tag.trim()
        ? t("Enter the tag to add.")
        : action === "sequence" && !sequenceId
          ? sequencesLoaded && !sequences.length
            ? t("Create a message series first.")
            : t("Choose a series.")
          : undefined);

  async function run() {
    if (reason) return;
    setRunning(true);
    setError(undefined);
    try {
      if (action === "list") {
        setResult(await addToList(client, listId, ids));
      } else if (action === "tag") {
        setResult(await addTag(client, people, tag.trim()));
      } else {
        const sequence = sequences.find((item) => item.id === sequenceId);
        if (!sequence) return;
        setResult(await addToSequence(client, sequence, ids));
      }
      onDone();
    } catch (err) {
      setError({
        title: t("Could not update the selected people."),
        details: presentRemoteError(err, { explicit: true }),
      });
    } finally {
      setRunning(false);
    }
  }

  return (
    <Modal
      title={titleOf(action)}
      description={t("{p0} selected", { p0: formatNumber(ids.length) })}
      onClose={() => {
        if (!running) onClose();
      }}
      footerStart={
        error ? (
          <InlineError details={redactDiagnosticText(error.details)}>{error.title}</InlineError>
        ) : undefined
      }
      footer={
        <ModalActions reason={result ? undefined : reason} reasonId={reasonId}>
          <Button variant="ghost" disabled={running} onClick={onClose}>
            {result ? t("Done") : t("Cancel")}
          </Button>
          {!result ? (
            <Button
              variant="primary"
              loading={running}
              aria-disabled={!!reason || undefined}
              aria-describedby={reason ? reasonId : undefined}
              onClick={() => void run().catch(() => undefined)}
            >
              {titleOf(action)}
            </Button>
          ) : null}
        </ModalActions>
      }
    >
      <div className="audience-stack">
        {action === "list" ? (
          staticLists.length ? (
            <Select
              label={t("List")}
              value={listId}
              disabled={running}
              options={[
                { value: "", label: t("Choose a list") },
                ...staticLists.map((list) => ({
                  value: list.id,
                  label: list.name,
                })),
              ]}
              onValueChange={setListId}
            />
          ) : (
            <InlineMessage tone="info">
              {t("No lists yet.")}{" "}
              {onCreateList ? (
                <Button variant="link" size="sm" onClick={onCreateList}>
                  {t("New list")}
                </Button>
              ) : (
                t("Create a list first.")
              )}
            </InlineMessage>
          )
        ) : null}
        {action === "tag" ? (
          <TextField
            label={t("Tag")}
            value={tag}
            disabled={running}
            onChange={(event) => setTag(event.target.value)}
          />
        ) : null}
        {action === "sequence" ? (
          sequencesLoaded && !sequences.length && !error ? (
            <InlineMessage tone="info">
              {t("No message series yet.")}{" "}
              {onOpenRules ? (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onOpenRules();
                  }}
                >
                  {t("New series")}
                </Button>
              ) : (
                t("Create a message series first.")
              )}
            </InlineMessage>
          ) : (
            <div className="audience-field-with-info">
              <div className="audience-grow">
                <Select
                  label={t("Message series")}
                  value={sequenceId}
                  disabled={running}
                  options={[
                    { value: "", label: t("Choose a series") },
                    ...sequences.map((sequence) => ({
                      value: sequence.id,
                      label: sequence.name,
                    })),
                  ]}
                  onValueChange={setSequenceId}
                />
              </div>
              <InfoPopover>
                {t(
                  "The series runs for its own list, so the selected people are added to that list.",
                )}
              </InfoPopover>
            </div>
          )
        ) : null}
        {result ? (
          <section aria-label={t("Result")} className="audience-stack">
            <InlineMessage tone={failures.length || hasSkipped ? "warning" : "success"}>
              {summaryOf(result)}
            </InlineMessage>
            <AudienceReportList
              items={failures}
              renderRow={(item) => {
                const name = people.find((person) => person.id === item.personId)?.name;
                return (
                  <li key={item.personId}>
                    <InlineError details={redactDiagnosticText(item.reason)}>
                      {t("{p0}: {p1}", { p0: name ?? item.personId, p1: t("Failed") })}
                    </InlineError>
                  </li>
                );
              }}
              overflowLabel={(p0) => t("And {p0} more could not be updated.", { p0 })}
            />
          </section>
        ) : null}
      </div>
    </Modal>
  );
}

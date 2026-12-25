import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { foldSearchText } from "../../../../../shared/lib/searchFold";
import type { SmartHomeEverydayEntity } from "../../../../../shared/model/host-contracts/smart-home";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal } from "../../../../../shared/ui/Modal";
import { SearchInput } from "../../../../../shared/ui/SearchInput";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Switch } from "../../../../../shared/ui/Switch";
import {
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import type { ConnectionsClient } from "../../../model/connectionsClient";
import { ConnectionState } from "./ConnectionState";
import { areasMissingText, everydayBlockText, everydayRefusalText } from "./smartHomeText";
import { useHostResource } from "./useHostResource";
import styles from "./connections.module.css";

const nameOf = (entity: SmartHomeEverydayEntity) => entity.name || entity.entityId;

/** Area, what a group controls, and why the device cannot be marked or asks again. */
function details(entity: SmartHomeEverydayEntity) {
  return [
    entity.area,
    entity.members?.length
      ? t("Controls {p0}", {
          p0: entity.members.map((member) => member.name || member.entityId).join(", "),
        })
      : undefined,
    entity.blockedReason
      ? everydayBlockText(entity.blockedReason)
      : entity.changed
        ? t("Changed since you marked it, so it asks again")
        : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The owner's list of switches, and groups with switches, that run without a question. */
export function EverydayDevicesDialog({
  client,
  onClose,
}: {
  client: ConnectionsClient;
  onClose: () => void;
}) {
  const devices = useHostResource(client.listEverydayDevices);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState("");
  const [problem, setProblem] = useState<RemoteErrorView | null>(null);
  const list = devices.data;
  const wanted = foldSearchText(query.trim());
  const shown =
    list?.entities.filter((entity) =>
      foldSearchText(`${entity.name} ${entity.area ?? ""} ${entity.entityId}`).includes(wanted),
    ) ?? [];

  function mark(entity: SmartHomeEverydayEntity, marked: boolean) {
    if (!list || saving) return;
    setSaving(true);
    setRefusal("");
    setProblem(null);
    client.markEverydayDevice(entity, marked).then(
      (reply) => {
        setSaving(false);
        if (!reply.ok) setRefusal(everydayRefusalText(reply.reason, nameOf(entity)));
        const current = reply.entity;
        if (!current || reply.reason === "changed") return devices.reload();
        devices.set({
          ...list,
          entities: list.entities.map((item) =>
            item.entityId === current.entityId ? current : item,
          ),
        });
      },
      (cause: unknown) => {
        setSaving(false);
        setProblem(describeRemoteError(cause));
        // The change may have been saved before the reply was lost.
        devices.reload();
      },
    );
  }

  return (
    <Modal
      title={t("Everyday devices")}
      description={t(
        "Marked devices run without a question in Full access. The others ask every time.",
      )}
      size="md"
      height="tall"
      onClose={onClose}
    >
      <div className={styles.form}>
        {list?.entities.length ? (
          <SearchInput
            appearance="field"
            fieldSize="md"
            aria-label={t("Search devices")}
            placeholder={t("Search devices")}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        ) : null}
        {refusal ? <InlineError>{refusal}</InlineError> : null}
        {problem ? <InlineError details={problem.details}>{problem.message}</InlineError> : null}
        {list && !list.areasAvailable ? (
          <InlineMessage tone="warning">{areasMissingText()}</InlineMessage>
        ) : null}
        <ConnectionState resource={devices} />
        {list && shown.length === 0 ? (
          <EmptyState
            size="inline"
            kind={wanted ? "filtered" : "empty"}
            title={wanted ? t("No matches") : t("No device needs a mark")}
            onReset={wanted ? () => setQuery("") : undefined}
          />
        ) : null}
        <div role="list">
          {shown.map((entity) => (
            <div
              key={entity.entityId}
              role="listitem"
              {...surfaceAttributes({ separator: "pane-block" }, styles.device)}
            >
              <Switch
                label={nameOf(entity)}
                description={details(entity) || undefined}
                labelPosition="start"
                checked={entity.marked}
                busy={saving}
                disabled={entity.blockedReason !== undefined && !entity.marked}
                onCheckedChange={(marked) => mark(entity, marked)}
              />
            </div>
          ))}
        </div>
        {list?.truncated ? (
          <InlineMessage tone="info">
            {t("Only the first {p0} devices are listed.", { p0: list.entities.length })}
          </InlineMessage>
        ) : null}
      </div>
    </Modal>
  );
}

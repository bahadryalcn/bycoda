import { ActionHost } from "../../../shared/ui/ActionHost";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { recoverRoomPrivacyProjection } from "../model/roomPrivacyProjection";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { PrivacyStorageError } from "./PrivacyStorageError";
import { loadProjectGroupAssignments, projectGroupTree } from "../../projects/public/projectGroups";
import { useGroupLock } from "../hooks/useGroupLock";
import {
  authorizeHiddenGroups,
  closeHiddenGroups,
  hideGroup,
  restoreHiddenGroup,
} from "../model/groupLock";
import type { GroupLockControls } from "./GroupLockSettings";
import { PasswordPromptDialog } from "./PasswordPromptDialog";
import { CollectionToolbar } from "../../settings/ui/SettingsCollection";

export function HiddenGroupsSettings({
  controls: { Group, Row },
}: {
  controls: Pick<GroupLockControls, "Group" | "Row">;
}) {
  useLocale();
  const privacy = useGroupLock();
  const [prompt, setPrompt] = useState(false);
  const [unconfirmedNotice, setUnconfirmedNotice] = useState<string | null>(null);
  const [pendingGroup, setPendingGroup] = useState<string | null>(null);
  const [pendingKind, setPendingKind] = useState<"show" | "hide" | "visible" | null>(null);
  const [canCheckVisibility, setCanCheckVisibility] = useState(false);
  const [query, setQuery] = useState("");
  const recoveryInFlight = useRef(false);
  const [checking, setChecking] = useState(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- releases the model's hidden-name authorization when its owning manager unmounts
  useEffect(() => closeHiddenGroups, []);
  const authorized =
    privacy.storageAvailable !== false && (!privacy.hasPassword || privacy.hiddenGroupsAuthorized);
  // Built from the authorized hidden groups only, so no other group is named here.
  const groups = authorized
    ? projectGroupTree(
        privacy.groups.filter((group) => privacy.savedHiddenGroupIds.has(group.id)),
        loadProjectGroupAssignments(privacy.groups),
      )
    : [];
  const search = query.trim().toLocaleLowerCase();
  const visibleGroups = search
    ? groups.filter(({ label }) => label.toLocaleLowerCase().includes(search))
    : groups;
  if (!groups.length && query) setQuery("");
  const searchable = groups.length >= 6 || query.length > 0;
  const busy = pendingGroup !== null || checking;
  const busyReason = checking
    ? t("Wait for the status check to finish.")
    : t("Wait for the current visibility change to finish.");
  const changeVisibility = (
    id: string,
    kind: "show" | "hide" | "visible",
    write: () => Promise<boolean>,
  ) => {
    if (pendingGroup || recoveryInFlight.current) return;
    setPendingGroup(id);
    setPendingKind(kind);
    void write()
      .then(
        (saved) => {
          setUnconfirmedNotice(
            saved
              ? null
              : t("Visibility could not be confirmed. Check the group before trying again."),
          );
          setCanCheckVisibility(!saved);
        },
        () => {
          setUnconfirmedNotice(
            t("Visibility could not be confirmed. Check the group before trying again."),
          );
          setCanCheckVisibility(true);
        },
      )
      .finally(() => {
        setPendingGroup(null);
        setPendingKind(null);
      })
      .catch((error: unknown) => console.error("Visibility feedback failed", error));
  };
  const restore = (id: string, temporary: boolean) =>
    changeVisibility(id, temporary ? "show" : "visible", () => restoreHiddenGroup(id, temporary));
  if (privacy.storageAvailable === false) return <PrivacyStorageError />;
  return (
    <Group
      id="hidden-project-groups"
      title={t("Hidden groups")}
      description={t(
        "Right-click a project group and choose Hide group to hide it on this device. Temporary visibility ends on restart. Make visible restores the group permanently.",
      )}
    >
      {!authorized ? (
        <Row label={t("Group names are concealed")}>
          <Button size="sm" className="shrink-0" onClick={() => setPrompt(true)}>
            {t("Manage hidden groups…")}
          </Button>
        </Row>
      ) : groups.length === 0 ? (
        <EmptyState
          size="inline"
          {...surfaceAttributes(
            { variant: "card", frame: "none", radius: "none" },
            "settings-collection settings-collection-empty privacy-empty",
          )}
          descriptionText={{ size: "caption", tone: "secondary", leading: "normal" }}
          description={t("No hidden groups")}
        />
      ) : (
        <div
          {...surfaceAttributes(
            { variant: "card", frame: "none", radius: "none" },
            "settings-collection privacy-hidden-collection",
          )}
        >
          {searchable ? (
            <CollectionToolbar
              label={t("Search hidden groups")}
              query={query}
              onQueryChange={setQuery}
              count={t("Showing {p0} of {p1} groups", {
                p0: formatNumber(visibleGroups.length),
                p1: formatNumber(groups.length),
              })}
            />
          ) : null}
          <ScrollArea
            gutter="stable"
            {...surfaceAttributes(
              { separator: "block" },
              "settings-collection-list privacy-hidden-list",
            )}
            role="list"
          >
            {visibleGroups.length === 0 ? (
              <EmptyState
                size="inline"
                kind="filtered"
                className="settings-collection-empty"
                descriptionText={{ size: "caption", tone: "secondary", leading: "normal" }}
                description={t("No groups found")}
                resetLabel={t("Clear search")}
                onReset={() => setQuery("")}
              />
            ) : null}
            {visibleGroups.map(({ group, label }) => (
              <ActionHost
                key={group.id}
                role="listitem"
                {...surfaceAttributes(
                  { radius: "none", separator: "block" },
                  "settings-collection-row",
                )}
              >
                <div className="settings-collection-main">
                  <Text
                    as="p"
                    size="secondary"
                    tone="primary"
                    weight="medium"
                    leading="normal"
                    wrap="anywhere"
                    className="settings-collection-title"
                  >
                    {label}
                  </Text>
                  <Text as="p" leading="normal" className="settings-collection-meta">
                    {privacy.hiddenGroupIds.has(group.id)
                      ? t("Hidden on this device")
                      : t("Visible until restart or Lock all groups")}
                  </Text>
                </div>
                <div className="settings-collection-actions">
                  {privacy.hiddenGroupIds.has(group.id) ? (
                    <Button
                      size="sm"
                      className="shrink-0"
                      aria-label={t("Show temporarily: {p0}", { p0: group.name })}
                      loading={pendingGroup === group.id && pendingKind === "show"}
                      disabled={busy}
                      disabledReason={busyReason}
                      onClick={() => restore(group.id, true)}
                    >
                      {t("Show temporarily")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      className="shrink-0"
                      aria-label={t("Hide again: {p0}", { p0: group.name })}
                      loading={pendingGroup === group.id && pendingKind === "hide"}
                      disabled={busy}
                      disabledReason={busyReason}
                      onClick={() => changeVisibility(group.id, "hide", () => hideGroup(group.id))}
                    >
                      {t("Hide again")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    className="shrink-0"
                    aria-label={t("Make visible: {p0}", { p0: group.name })}
                    loading={pendingGroup === group.id && pendingKind === "visible"}
                    disabled={busy}
                    disabledReason={busyReason}
                    onClick={() => restore(group.id, false)}
                  >
                    {t("Make visible")}
                  </Button>
                </div>
              </ActionHost>
            ))}
          </ScrollArea>
        </div>
      )}
      {unconfirmedNotice ? (
        <Alert tone="danger">
          {unconfirmedNotice}
          {canCheckVisibility && (
            <Button
              size="sm"
              variant="ghost"
              loading={checking}
              disabled={checking}
              loadingLabel={t("Checking…")}
              onClick={() => {
                if (recoveryInFlight.current) return;
                recoveryInFlight.current = true;
                setChecking(true);
                void recoverRoomPrivacyProjection()
                  .then(() => {
                    setUnconfirmedNotice(null);
                    setCanCheckVisibility(false);
                  })
                  .catch(() =>
                    setUnconfirmedNotice(
                      t("Visibility could not be confirmed. Check the group before trying again."),
                    ),
                  )
                  .finally(() => {
                    recoveryInFlight.current = false;
                    setChecking(false);
                  });
              }}
            >
              {t("Check status")}
            </Button>
          )}
        </Alert>
      ) : null}
      {authorized && privacy.hasPassword ? (
        <div className="privacy-hidden-footer">
          <Button size="sm" className="shrink-0" onClick={closeHiddenGroups}>
            {t("Conceal group names")}
          </Button>
        </div>
      ) : null}
      {prompt ? (
        <PasswordPromptDialog
          title={t("Manage hidden groups")}
          description={t("Enter your lock password to view hidden group names.")}
          submitLabel={t("Continue")}
          verify={authorizeHiddenGroups}
          onDone={() => setPrompt(false)}
          onClose={() => setPrompt(false)}
        />
      ) : null}
    </Group>
  );
}

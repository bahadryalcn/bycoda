import { ActionHost } from "../../../shared/ui/ActionHost";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Text } from "../../../shared/ui/Text";
import {
  getPrivacySettingsOperations,
  subscribePrivacySettingsOperations,
  runPrivacySettingsOperation,
} from "../model/privacySettingsOperations";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Alert } from "../../../shared/ui/Alert";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { t, useLocale } from "../../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Lock, MoreHorizontal, RotateCcw, ShieldOff } from "../../../shared/ui/icons";
import "./GroupPrivacy.css";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { loadProjectGroupAssignments, projectGroupTree } from "../../projects/public/projectGroups";
import { useGroupLock } from "../hooks/useGroupLock";
import {
  AUTO_LOCK_MINUTES,
  AUTO_LOCK_ON,
  autoLockLabel,
  parseAutoLockMinutes,
} from "../model/autoLock";
import {
  getGroupLockView,
  lockAllGroups,
  makeGroupLockable,
  removeGroupLock,
  removeLockPassword,
  setAutoLockMinutes,
  setRelockOnLaunch,
  setUnlockAll,
} from "../model/groupLock";
import { ForgotLockPasswordDialog } from "./ForgotLockPasswordDialog";
import { PasswordPromptDialog } from "./PasswordPromptDialog";
import { SetLockPasswordDialog } from "./SetLockPasswordDialog";
import { HiddenGroupsSettings } from "./HiddenGroupsSettings";
import { CollectionToolbar } from "../../settings/ui/SettingsCollection";
import { PrivacyStorageError } from "./PrivacyStorageError";
import { GROUP_LOCK_SETTINGS_DEFAULT } from "../model/lockSettings";

/** The Settings building blocks, passed in so this page matches the others. */
export type GroupLockControls = {
  Group: (props: {
    id?: string;
    title: ReactNode;
    description?: string;
    /** `true` shows the description as a subline; by default it sits behind the info button. */
    descriptionVisible?: boolean;
    action?: ReactNode;
    scope?: ReactNode;
    /** Open by default; only a real editing or ownership unit (a danger zone) is boxed. */
    variant?: "open" | "box";
    children: ReactNode;
  }) => ReactNode;
  Row: (props: {
    id?: string;
    label: ReactNode;
    description?: string;
    /** Shows the description as a subline instead of behind the info button. */
    descriptionVisible?: boolean;
    /** Local save result shown with the row. */
    feedback?: ReactNode;
    /** Shows the Restore default action while the value differs from its default. */
    modified?: boolean;
    onReset?: () => void;
    dependsOn?: boolean;
    disabled?: boolean;
    disabledReason?: string;
    children?: ReactNode;
  }) => ReactNode;
  Toggle: (props: {
    label: string;
    on: boolean;
    onChange: (on: boolean) => void;
    disabled?: boolean;
  }) => ReactNode;
  Select: (props: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
    disabled?: boolean;
    /** The row title names the choice, so the select keeps its label for assistive tech only. */
    hideLabel?: boolean;
  }) => ReactNode;
};

type Dialog =
  | { kind: "set"; thenLockable?: string }
  | { kind: "change" }
  | { kind: "remove" }
  | { kind: "forgot" }
  | { kind: "remove-lock"; id: string; name: string };

/** Settings page for the group lock: the password, its options, and which groups use it. */
export function GroupLockSettings({
  controls: { Group, Row, Toggle, Select },
}: {
  controls: GroupLockControls;
}) {
  useLocale();
  const lock = useGroupLock();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [groupQuery, setGroupQuery] = useState("");
  const lastIdleMinutes = useRef(AUTO_LOCK_ON);
  const [passwordMenu, setPasswordMenu] = useState<HTMLElement | null>(null);
  const { pending: pendingWrites, failed: unsaved } = useSyncExternalStore(
    subscribePrivacySettingsOperations,
    getPrivacySettingsOperations,
  );
  const commit = (id: string, write: () => boolean | Promise<boolean>, recover = false) => {
    void runPrivacySettingsOperation(id, write, recover).catch((error: unknown) =>
      console.error("Privacy feedback failed", error),
    );
  };
  const optionKeys: Record<string, string> = {
    relock: "relockOnLaunch",
    idle: "autoLockMinutes",
    together: "unlockAll",
  };
  const retryOption = (id: string) => {
    const writes: Record<string, () => boolean> = {
      relock: () => setRelockOnLaunch(getGroupLockView().settings.relockOnLaunch),
      idle: () => setAutoLockMinutes(getGroupLockView().settings.autoLockMinutes),
      together: () => setUnlockAll(getGroupLockView().settings.unlockAll),
    };
    if (writes[id]) commit(id, writes[id], true);
    else if (id.startsWith("lockable:"))
      commit(id, () => makeGroupLockable(id.slice("lockable:".length)), true);
  };
  const isSaving = (id: string) =>
    Boolean(pendingWrites[id]) && !unsaved[id] && !lock.unsavedOptions?.includes(optionKeys[id]);
  const savingIndicator = (id: string) =>
    isSaving(id) ? (
      <LoadingText as="span" size="caption" tone="secondary">
        {t("Saving…")}
      </LoadingText>
    ) : null;
  const unsavedNote = (id: string, applied = true) =>
    unsaved[id] || lock.unsavedOptions?.includes(optionKeys[id]) ? (
      <div className="privacy-save-feedback">
        <Alert tone="danger">
          {applied
            ? t(
                "Applied in this window, but not saved. The next launch may use the previous choice.",
              )
            : t("Could not save this change. It was not applied.")}
        </Alert>
        <Button
          size="sm"
          variant="ghost"
          loading={Boolean(pendingWrites[id])}
          loadingLabel={t("Checking…")}
          onClick={() => retryOption(id)}
        >
          {t("Retry")}
        </Button>
      </div>
    ) : undefined;
  const close = () => setDialog(null);
  const hasLockable =
    lock.groups.some((group) => group.lockable) || lock.savedHiddenGroupIds.size > 0;
  // Built from the listed groups only, so a hidden group is never named by its workspaces.
  const listed = projectGroupTree(
    lock.groups.filter((group) => !lock.savedHiddenGroupIds.has(group.id)),
    loadProjectGroupAssignments(lock.groups),
  );
  const listedGroups = listed.map(({ group }) => group);
  // Three separate facts: how many groups are listed, how many ask for the password,
  // and how many are locked right now.
  const protectedCount = listedGroups.filter((group) => group.lockable).length;
  const lockedCount = listedGroups.filter((group) => lock.lock.lockedGroupIds.has(group.id)).length;
  const groupSearch = groupQuery.trim().toLocaleLowerCase();
  const visibleGroups = groupSearch
    ? listed.filter(({ label }) => label.toLocaleLowerCase().includes(groupSearch))
    : listed;
  if (!listedGroups.length && groupQuery) setGroupQuery("");
  const searchable = listedGroups.length >= 6 || groupQuery.length > 0;
  const summaryCounts = { p0: listedGroups.length, p1: protectedCount, p2: lockedCount };
  const groupSummary =
    listedGroups.length === 1
      ? t("{p0} group · {p1} protected · {p2} locked", summaryCounts)
      : t("{p0} groups · {p1} protected · {p2} locked", summaryCounts);

  const toggleLockable = (id: string, name: string, on: boolean) => {
    if (!on) setDialog({ kind: "remove-lock", id, name });
    else if (!lock.hasPassword) setDialog({ kind: "set", thenLockable: id });
    else commit(`lockable:${id}`, () => makeGroupLockable(id));
  };

  if (lock.storageAvailable === false) return <PrivacyStorageError />;
  return (
    <>
      <Group id="group-lock-password" title={t("Lock password")}>
        {lock.hasPassword ? (
          <>
            {/* Reset and Remove are rare and destructive; both keep their confirmations. */}
            <Row label={t("Password is set")}>
              <Button size="sm" className="shrink-0" onClick={() => setDialog({ kind: "change" })}>
                {t("Change password…")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("More actions")}
                aria-haspopup="menu"
                aria-expanded={passwordMenu !== null}
                onClick={(event) => {
                  const anchor = event.currentTarget;
                  setPasswordMenu((current) => (current ? null : anchor));
                }}
              >
                <MoreHorizontal className="icon-sm" strokeWidth={1.5} aria-hidden />
              </Button>
            </Row>
          </>
        ) : (
          <Row
            label={t("No password set")}
            description={t("Add a password to protect groups and hidden names.")}
          >
            <Button size="sm" className="shrink-0" onClick={() => setDialog({ kind: "set" })}>
              {t("Set lock password…")}
            </Button>
          </Row>
        )}
      </Group>

      <Group id="group-lock-options" title={t("Automatic locking")}>
        <Row
          label={t("Lock on startup")}
          id="group-lock-startup"
          description={t("Relock protected groups when {p0} opens.", {
            p0: PRODUCT_IDENTITY.displayName,
          })}
          disabled={!lock.hasPassword}
          disabledReason={t("Add a password to protect groups and hidden names.")}
          feedback={unsavedNote("relock")}
          // Resets here only ever restore the stricter default; idle locking has none to offer.
          modified={lock.settings.relockOnLaunch !== GROUP_LOCK_SETTINGS_DEFAULT.relockOnLaunch}
          onReset={() =>
            commit("relock", () => setRelockOnLaunch(GROUP_LOCK_SETTINGS_DEFAULT.relockOnLaunch))
          }
        >
          {savingIndicator("relock")}
          <Toggle
            label={t("Lock on startup")}
            on={lock.settings.relockOnLaunch}
            disabled={!lock.hasPassword || Boolean(pendingWrites.relock)}
            onChange={(on) => commit("relock", () => setRelockOnLaunch(on))}
          />
        </Row>
        <Row
          label={t("Lock when idle")}
          id="group-lock-idle"
          description={t("Lock after a period without mouse or keyboard activity.")}
          disabled={!lock.hasPassword}
          disabledReason={t("Add a password to protect groups and hidden names.")}
          feedback={unsavedNote("idle")}
        >
          {savingIndicator("idle")}
          {lock.settings.autoLockMinutes > 0 ? (
            <Select
              label={t("Auto-lock after inactivity")}
              hideLabel
              value={String(lock.settings.autoLockMinutes)}
              disabled={!lock.hasPassword || Boolean(pendingWrites.idle)}
              options={AUTO_LOCK_MINUTES.filter((minutes) => minutes > 0).map((minutes) => ({
                value: String(minutes),
                label: autoLockLabel(minutes),
              }))}
              onChange={(value) =>
                commit("idle", () => setAutoLockMinutes(parseAutoLockMinutes(Number(value))))
              }
            />
          ) : null}
          <Toggle
            label={t("Lock when idle")}
            on={lock.settings.autoLockMinutes > 0}
            disabled={!lock.hasPassword || Boolean(pendingWrites.idle)}
            onChange={(on) => {
              // Turning it on again brings back the time chosen before.
              if (!on) lastIdleMinutes.current = lock.settings.autoLockMinutes;
              const minutes = on ? lastIdleMinutes.current : 0;
              commit("idle", () => setAutoLockMinutes(minutes));
            }}
          />
        </Row>
        <Row
          label={t("Unlock groups together")}
          id="group-unlock-together"
          description={t("One password entry opens all locked groups.")}
          disabled={!lock.hasPassword}
          disabledReason={t("Add a password to protect groups and hidden names.")}
          feedback={unsavedNote("together")}
          modified={lock.settings.unlockAll !== GROUP_LOCK_SETTINGS_DEFAULT.unlockAll}
          onReset={() =>
            commit("together", () => setUnlockAll(GROUP_LOCK_SETTINGS_DEFAULT.unlockAll))
          }
        >
          {savingIndicator("together")}
          <Toggle
            label={t("Unlock groups together")}
            on={lock.settings.unlockAll}
            disabled={!lock.hasPassword || Boolean(pendingWrites.together)}
            onChange={(on) => commit("together", () => setUnlockAll(on))}
          />
        </Row>
      </Group>

      <Group
        id="group-lock-groups"
        title={t("Group protection")}
        description={t("Choose which groups require your password.")}
        action={
          lock.groups.length === 0 ? undefined : (
            <Button
              size="sm"
              className="shrink-0"
              disabled={!hasLockable || Boolean(pendingWrites["lock-all"])}
              disabledReason={
                !hasLockable
                  ? t("Protect or hide a group first to use Lock all groups.")
                  : t("Wait for the current operation to finish")
              }
              loading={!unsaved["lock-all"] && Boolean(pendingWrites["lock-all"])}
              loadingLabel={t("Updating…")}
              startIcon={<Lock className="icon-sm" strokeWidth={1.5} />}
              tooltip={
                hasLockable ? t("Also hides groups that are temporarily visible.") : undefined
              }
              onClick={() =>
                commit("lock-all", async () => {
                  await lockAllGroups();
                  return true;
                })
              }
            >
              {t("Lock all groups")}
            </Button>
          )
        }
      >
        {unsaved["lock-all"] ? (
          <div className="privacy-save-feedback">
            <Alert tone="danger">
              {t("Groups remain concealed here. Protection could not be confirmed.")}
            </Alert>
            <Button
              size="sm"
              variant="ghost"
              loading={Boolean(pendingWrites["lock-all"])}
              loadingLabel={t("Checking…")}
              onClick={() =>
                commit(
                  "lock-all",
                  async () => {
                    await lockAllGroups();
                    return true;
                  },
                  true,
                )
              }
            >
              {t("Retry")}
            </Button>
          </div>
        ) : null}
        {listedGroups.length === 0 ? (
          <EmptyState
            size="inline"
            {...surfaceAttributes(
              { variant: "card", frame: "none", radius: "none" },
              "settings-collection settings-collection-empty privacy-empty",
            )}
            descriptionText={{ size: "caption", tone: "secondary", leading: "normal" }}
            title={lock.groups.length === 0 ? t("No groups yet") : t("All groups are hidden")}
            description={
              lock.groups.length === 0
                ? t("Create a group in the project list to configure protection.")
                : t("Manage them in Hidden groups.")
            }
          />
        ) : (
          <div
            {...surfaceAttributes(
              { variant: "card", frame: "none", radius: "none" },
              "settings-collection privacy-group-collection",
            )}
          >
            {searchable ? (
              <CollectionToolbar
                label={t("Search groups")}
                query={groupQuery}
                onQueryChange={setGroupQuery}
                count={
                  groupSearch
                    ? t("Showing {p0} of {p1} groups", {
                        p0: visibleGroups.length,
                        p1: listedGroups.length,
                      })
                    : groupSummary
                }
              />
            ) : null}
            <ScrollArea
              gutter="stable"
              {...surfaceAttributes(
                { separator: "block" },
                "settings-collection-list privacy-group-list",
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
                  onReset={() => setGroupQuery("")}
                />
              ) : null}
              {visibleGroups.map(({ group, label }) => {
                const locked = lock.lock.lockedGroupIds.has(group.id);
                return (
                  <ActionHost
                    key={group.id}
                    role="listitem"
                    {...surfaceAttributes(
                      { radius: "none", separator: "block" },
                      "settings-collection-row privacy-group-row",
                    )}
                  >
                    <span className="privacy-group-name">
                      <Text
                        as="span"
                        size="secondary"
                        tone="primary"
                        weight="medium"
                        leading="inherit"
                        className="privacy-group-title"
                      >
                        {label}
                      </Text>
                      {/* The toggle says protected or not; only a lock that is on right now shows. */}
                      {locked ? (
                        <Lock
                          className="icon-xs shrink-0"
                          strokeWidth={1.5}
                          tone="secondary"
                          role="img"
                          aria-label={t("Locked")}
                        />
                      ) : null}
                    </span>
                    <span className="privacy-group-toggle">
                      {savingIndicator(`lockable:${group.id}`)}
                      <Toggle
                        label={t("{p0} is lockable", { p0: group.name })}
                        on={group.lockable === true}
                        disabled={Boolean(pendingWrites[`lockable:${group.id}`])}
                        onChange={(on) => toggleLockable(group.id, group.name, on)}
                      />
                    </span>
                    {unsavedNote(`lockable:${group.id}`, false)}
                  </ActionHost>
                );
              })}
            </ScrollArea>
          </div>
        )}
      </Group>
      <HiddenGroupsSettings controls={{ Group, Row }} />

      {passwordMenu ? (
        <DropdownMenu
          anchor={passwordMenu}
          align="end"
          label={t("More actions")}
          items={[
            {
              kind: "item",
              id: "forgot",
              label: t("Reset…"),
              icon: <RotateCcw className="icon-sm" strokeWidth={1.5} />,
            },
            {
              kind: "item",
              id: "remove",
              label: t("Remove protection…"),
              danger: true,
              icon: <ShieldOff className="icon-sm" strokeWidth={1.5} />,
            },
          ]}
          onClose={() => setPasswordMenu(null)}
          onPick={(id) => {
            setPasswordMenu(null);
            setDialog({ kind: id === "remove" ? "remove" : "forgot" });
          }}
        />
      ) : null}
      {dialog?.kind === "set" ? (
        <SetLockPasswordDialog
          mode="set"
          onClose={close}
          onDone={() => {
            if (dialog.thenLockable) {
              const id = dialog.thenLockable;
              commit(`lockable:${id}`, () => makeGroupLockable(id));
            }
          }}
        />
      ) : null}
      {dialog?.kind === "change" ? <SetLockPasswordDialog mode="change" onClose={close} /> : null}
      {dialog?.kind === "remove" ? (
        <PasswordPromptDialog
          title={t("Remove lock password")}
          description={t("Removes the password and every group lock.")}
          submitLabel={t("Remove password")}
          danger
          verify={removeLockPassword}
          onDone={close}
          onClose={close}
        />
      ) : null}
      {dialog?.kind === "forgot" ? <ForgotLockPasswordDialog onClose={close} /> : null}
      {dialog?.kind === "remove-lock" ? (
        <PasswordPromptDialog
          title={t("Remove lock from {p0}", { p0: dialog.name })}
          description={t("The group stays; it just stops asking for the password.")}
          submitLabel={t("Remove lock")}
          danger
          verify={(password) => removeGroupLock(dialog.id, password)}
          onDone={close}
          onClose={close}
        />
      ) : null}
    </>
  );
}

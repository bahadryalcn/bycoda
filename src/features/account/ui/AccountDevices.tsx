import type { Device } from "@bycoda/account-contracts";
import { useState } from "react";
import { dateTimeFormat, getLocale, t, useLocale } from "../../../shared/i18n";
import { formatRelativeTime } from "../../../shared/i18n/format";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { StatusText } from "../../../shared/ui/StatusText";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { InlineEdit } from "../../../shared/ui/InlineEdit";
import { InlineError } from "../../../shared/ui/InlineError";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Laptop, Smartphone } from "../../../shared/ui/icons";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { useDevices } from "../hooks/useAccountData";

const PLATFORM_NAMES = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
  web: "Web",
} as const;

/** Platform, OS, app version, release channel and either "this computer" facts or when it was last seen. */
export function deviceSummary(device: Device, isThis: boolean): string {
  const parts = [
    PLATFORM_NAMES[device.platform],
    device.osVersion,
    `bycoda ${device.appVersion}`,
    channelLabel(device.channel),
    isThis
      ? t("Signed in {p0}", {
          p0: dateTimeFormat(getLocale(), { dateStyle: "medium" }).format(
            new Date(device.createdAt),
          ),
        })
      : t("Last active {p0}", { p0: formatRelativeTime(Date.parse(device.lastSeenAt)) }),
  ];
  return parts.filter(Boolean).join(" · ");
}

function channelLabel(channel: Device["channel"]): string | null {
  return channel === "preview" ? t("Preview") : channel === "dev" ? t("Development") : null;
}

/** The devices signed in to this account. This computer is marked; others can be signed out remotely. */
export function AccountDevices({
  currentDeviceId,
  onSignOutThisDevice,
}: {
  currentDeviceId: string | null;
  onSignOutThisDevice: () => Promise<void>;
}) {
  useLocale();
  const { query, rename, revoke, revokeOthers } = useDevices();
  const { confirm, dialog } = useConfirm();
  const [error, setError] = useState("");
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const isThisDevice = (device: Device) => device.id === currentDeviceId || device.current === true;

  const signOutRemotely = async (device: Device) => {
    const isThis = isThisDevice(device);
    const ok = await confirm({
      title: isThis ? t("Remove this computer?") : t("Sign out {p0}?", { p0: device.name }),
      message: isThis
        ? t(
            "This computer will be removed from your bycoda account and signed out. Your local data stays.",
          )
        : t("{p0} will be signed out of your bycoda account the next time it connects.", {
            p0: device.name,
          }),
      confirmLabel: isThis ? t("Remove this computer") : t("Sign out"),
      pendingLabel: isThis ? t("Removing…") : t("Signing out…"),
    });
    if (!ok) return;
    setError("");
    setRevokingId(device.id);
    try {
      await revoke.mutateAsync(device.id);
      if (isThis) await onSignOutThisDevice();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setRevokingId((current) => (current === device.id ? null : current));
    }
  };

  const signOutOthers = async () => {
    const ok = await confirm({
      title: t("Sign out of all other devices?"),
      message: t(
        "Every device except this computer will be signed out of your bycoda account the next time it connects.",
      ),
      confirmLabel: t("Sign out others"),
      pendingLabel: t("Signing out…"),
    });
    if (!ok) return;
    setError("");
    try {
      await revokeOthers.mutateAsync();
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  const devices = (query.data?.filter((device) => !device.revokedAt) ?? []).sort(
    (a, b) =>
      Number(isThisDevice(b)) - Number(isThisDevice(a)) ||
      Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt),
  );
  const desktops = devices.filter((device) => device.kind === "desktop");
  const phones = devices.filter((device) => device.kind === "mobile");

  const rows = (list: Device[]) =>
    list.map((device) => {
      const isThis = isThisDevice(device);
      const Icon = device.kind === "mobile" ? Smartphone : Laptop;
      return (
        <Row
          key={device.id}
          label={
            <span className="flex min-w-0 items-center gap-2">
              <Icon className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden />
              <InlineEdit
                label={t("Device name")}
                variant="body"
                value={device.name}
                validate={(next) => (next.trim() ? null : t("Enter a name."))}
                onSave={(next) => rename.mutateAsync({ id: device.id, name: next.trim() })}
              />
            </span>
          }
          descriptionVisible
          description={deviceSummary(device, isThis)}
        >
          {isThis ? <StatusText tone="done">{t("This computer")}</StatusText> : null}
          <Button
            variant="ghost"
            size="sm"
            loading={revokingId === device.id}
            disabled={revoke.isPending || revokeOthers.isPending}
            onClick={() => signOutRemotely(device).catch(() => undefined)}
          >
            {isThis ? t("Remove this computer") : t("Sign out")}
          </Button>
        </Row>
      );
    });

  const status = query.isError ? (
    <InlineError retry={{ onRetry: () => query.refetch(), pending: query.isFetching }}>
      {t("Could not load your devices.")}
    </InlineError>
  ) : null;

  return (
    <>
      <Group
        title={t("Computers")}
        description={t("Desktop apps signed in to your account. Rename one to tell them apart.")}
        action={
          devices.length > 1 ? (
            <Button
              variant="secondary"
              size="sm"
              loading={revokeOthers.isPending}
              disabled={revokeOthers.isPending || revoke.isPending}
              onClick={() => signOutOthers().catch(() => undefined)}
            >
              {t("Sign out of all other devices")}
            </Button>
          ) : undefined
        }
        feedback={
          status ??
          (error ? (
            <InlineError details={error}>{t("Could not sign the device out.")}</InlineError>
          ) : undefined)
        }
      >
        {query.isPending ? (
          <SkeletonList
            rows={2}
            leading="icon"
            lines={2}
            trailing="control"
            density="comfortable"
            label={t("Loading devices…")}
            className="px-2"
          />
        ) : (
          rows(desktops)
        )}
      </Group>
      {query.isSuccess ? (
        <Group
          title={t("Phones")}
          description={t("bycoda on your phone. Signing one out also stops its notifications.")}
        >
          {phones.length ? (
            rows(phones)
          ) : (
            <SettingsFeedback state="empty" presentation="inset">
              {t("No phone signed in")}
            </SettingsFeedback>
          )}
        </Group>
      ) : null}
      {dialog}
    </>
  );
}

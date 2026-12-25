import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InlineError } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Select } from "../../../shared/ui/Select";
import { Surface } from "../../../shared/ui/Surface";
import { Switch } from "../../../shared/ui/Switch";
import { Text } from "../../../shared/ui/Text";
import {
  mergeRoutes,
  shownRoutes,
  type MachineRoutes,
  type RoutePreference,
  type ShownRoute,
} from "../model/machineRoutes";
import type { RemoteMachine } from "../model/protocol";
import { classifyRemoteError } from "../model/remoteFailure";
import { sshAddressTitle, type SshAddressField } from "./MachineForm";

type RouteCheck = { address: string; reachable: boolean | null };

/** Tauri's rejection for a command this desktop build does not register: an older desktop
 * without the route store. Only the saved addresses are known then, which is expected. */
const MISSING_ROUTE_COMMAND = /^(?:Error: )?Command remote_machine_routes not found$/;
const olderDesktop = (reason: unknown) =>
  classifyRemoteError(reason).kind === "outdated" || MISSING_ROUTE_COMMAND.test(errorText(reason));

function kindLabel(route: ShownRoute) {
  switch (route.kind) {
    case "tailscale":
      return t("Tailscale");
    case "lan":
      return route.onThisNetwork === false ? t("Its home network") : t("Home network");
    case "tunnel":
      return t("Public link");
    default:
      return t("Saved address");
  }
}

/** What an address is worth right now, in words; undefined while nothing is known. */
function routeState(
  route: ShownRoute,
  { connected, tailscaleHere, checks }: RouteFacts,
): string | undefined {
  if (!route.enabled) return t("Off");
  if (route.inUse && connected) return t("In use");
  if (route.kind === "tailscale" && tailscaleHere === false)
    return t("Tailscale is off on this computer");
  if (route.onThisNetwork === false) return t("Not reachable from here");
  const reachable = checks?.[route.address];
  if (reachable === false) return t("Not answering");
  return reachable ? t("Available") : undefined;
}

type RouteFacts = {
  connected: boolean;
  tailscaleHere?: boolean;
  checks?: Record<string, boolean | null>;
};

type MachineRoutesProps = {
  machine: RemoteMachine;
  /** The computer answers now, so the address the desktop names as active is in use. */
  connected?: boolean;
  onEditAddress?: (field: SshAddressField) => void;
  busy?: boolean;
};

/** A computer's addresses, closed until the owner asks: the app picks the way in by itself. */
export function MachineRoutesLine(props: MachineRoutesProps) {
  useLocale();
  const { machine } = props;
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      variant="compact"
      summary={t("Addresses")}
      open={open}
      onOpenChange={setOpen}
      data-machine-routes=""
    >
      {open ? (
        <MachineRouteDetails key={`${machine.id}:${JSON.stringify(machine.ssh)}`} {...props} />
      ) : null}
    </Disclosure>
  );
}

/** The addresses in the order a connection tries them. The SSH and backup address are the owner's
 * own entries and are always tried (Edit changes them); one the host found can be turned off. The
 * order never moves when a switch changes. */
function MachineRouteDetails({
  machine,
  connected = true,
  onEditAddress,
  busy,
}: MachineRoutesProps) {
  const ssh = machine.ssh;
  const [routes, setRoutes] = useState<MachineRoutes>();
  const [checks, setChecks] = useState<Record<string, boolean | null>>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState(false);
  const [checkError, setCheckError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify(ssh ?? null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps this mounted machine's native route snapshot current across retries and cancels obsolete reads on cleanup.
  useEffect(() => {
    let current = true;
    const target = JSON.parse(key) as RemoteMachine["ssh"];
    setLoading(true);
    setReadError(false);
    setCheckError(false);
    const read = invoke<MachineRoutes>("remote_machine_routes", {
      machineId: machine.id,
      target,
      environmentId: machine.environmentId,
    }).then(
      (value) => {
        if (current) setRoutes(value);
      },
      (reason: unknown) => {
        if (current) setReadError(!olderDesktop(reason));
      },
    );
    // Only SSH addresses can be checked from here; a Host URL answers through its own requests.
    const check = target
      ? invoke<RouteCheck[]>("remote_machine_route_check", { target }).then(
          (value) => {
            if (current)
              setChecks(Object.fromEntries(value.map((item) => [item.address, item.reachable])));
          },
          () => {
            if (current) setCheckError(true);
          },
        )
      : undefined;
    void Promise.all([read, check]).then(() => {
      if (current) setLoading(false);
    });
    return () => {
      current = false;
    };
  }, [machine.id, machine.environmentId, key, retry]);

  const save = (disabled: string[], prefer: RoutePreference) => {
    if (!ssh) return;
    setSaving(true);
    setError("");
    invoke<MachineRoutes>("remote_machine_route_settings", {
      machineId: machine.id,
      target: ssh,
      disabled,
      prefer,
    })
      .then((updated) =>
        setRoutes((previous) => {
          // The SSH settings response omits account routes. Keep the last confirmed account view.
          const accountRoutes =
            previous?.routes.filter(
              (route) =>
                route.source === "account" &&
                !updated.routes.some((updatedRoute) => updatedRoute.address === route.address),
            ) ?? [];
          return {
            ...previous,
            ...updated,
            routes: [...updated.routes, ...accountRoutes],
            active: accountRoutes.some((route) => route.address === previous?.active)
              ? previous?.active
              : updated.active,
          };
        }),
      )
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => setSaving(false));
  };
  const shown = mergeRoutes(machine, routes);
  const disabled = shown.routes.filter((route) => !route.enabled).map((route) => route.address);
  const toggle = (address: string, on: boolean) =>
    save(on ? disabled.filter((value) => value !== address) : [...disabled, address], shown.prefer);
  const facts = { connected, tailscaleHere: shown.tailscaleHere, checks };
  const locked = busy || saving;
  const lockedReason = locked ? t("Wait for the current action to finish.") : undefined;
  return (
    <div className="flex flex-col gap-2">
      <Surface as="ul" padding="none" dividers="pane" className="flex flex-col">
        {shownRoutes(shown).map((route) => {
          const state = routeState(route, facts);
          const field =
            route.source === "saved"
              ? "target"
              : route.source === "other"
                ? "alternate"
                : undefined;
          return (
            <li
              key={route.address}
              data-route={route.address}
              className="flex min-w-0 flex-wrap items-center gap-2 py-2"
            >
              <div className="min-w-0 flex-1">
                <Text as="div" size="secondary" tone={route.enabled ? "primary" : "muted"}>
                  {state ? `${kindLabel(route)} · ${state}` : kindLabel(route)}
                </Text>
                <Text as="div" size="caption" tone="muted" family="mono" wrap="anywhere">
                  {route.resolved ? `${route.address} (${route.resolved})` : route.address}
                </Text>
              </div>
              {ssh && field && onEditAddress ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={locked}
                  disabledReason={lockedReason}
                  aria-label={sshAddressTitle(field, Boolean(ssh.alternate))}
                  onClick={() => onEditAddress(field)}
                >
                  {t("Edit")}
                </Button>
              ) : null}
              {route.source === "reported" ? (
                <Switch
                  aria-label={t("Use {p0}", { p0: route.address })}
                  checked={route.enabled}
                  disabled={locked}
                  onCheckedChange={(on) => toggle(route.address, on)}
                />
              ) : null}
            </li>
          );
        })}
      </Surface>
      {/* One message at a time. */}
      {error ? (
        <InlineError details={error}>{t("Could not change this address.")}</InlineError>
      ) : readError || checkError ? (
        <InlineError retry={{ onRetry: () => setRetry((value) => value + 1), pending: loading }}>
          {readError ? t("Addresses could not be loaded.") : t("Address check unavailable.")}
        </InlineError>
      ) : loading ? (
        <LoadingText>{t("Checking…")}</LoadingText>
      ) : null}
      {ssh && routes && routes.routes.length > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="secondary">{t("Try first")}</Text>
          <div className="w-48 max-w-full">
            <Select
              hideLabel
              label={t("Try first")}
              fieldSize="sm"
              value={routes.prefer}
              disabled={locked}
              onValueChange={(value) => {
                if (!saving) save(disabled, value as RoutePreference);
              }}
              options={[
                { value: "saved", label: t("Automatic") },
                { value: "lan", label: t("Home network") },
                { value: "tailscale", label: t("Tailscale") },
              ]}
            />
          </div>
        </div>
      ) : null}
      {ssh && !ssh.alternate && onEditAddress ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          disabled={locked}
          disabledReason={lockedReason}
          onClick={() => onEditAddress("alternate")}
        >
          {t("Add backup address")}
        </Button>
      ) : null}
    </div>
  );
}

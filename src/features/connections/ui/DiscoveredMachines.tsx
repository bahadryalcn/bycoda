import { useId, useState } from "react";
import { Apple, Laptop, Terminal } from "../../../shared/ui/icons";
import { useAccount } from "../../account";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import {
  cannotAddNow,
  isComputerToAdd,
  type CandidateSource,
  type DiscoveredMachine,
} from "../model/machineCandidates";
import type { DiscoveredMachinesState } from "./useDiscoveredMachines";

/** The first source is the one Add prefers, so a row names only that one. */
const SOURCE_ORDER: CandidateSource[] = [
  "account",
  "lan",
  "tailscale",
  "ssh-config",
  "servers",
  "known-hosts",
];

function foundWhere(machine: DiscoveredMachine) {
  if (machine.group === "shared") return t("Tailscale, another user");
  const source = SOURCE_ORDER.find((entry) => machine.sources.includes(entry));
  return {
    account: t("Your account"),
    lan: t("Same network"),
    tailscale: t("Tailscale"),
    "ssh-config": t("SSH config"),
    servers: t("Servers"),
    "known-hosts": t("Known hosts"),
  }[source ?? "account"];
}

function MachineIcon({ machine }: { machine: DiscoveredMachine }) {
  if (machine.os === "macos") return <Apple aria-hidden className="icon-md" />;
  if (machine.os === "linux") return <Terminal aria-hidden className="icon-md" />;
  return <Laptop aria-hidden className="icon-md" />;
}

type AddRow = {
  busy: boolean;
  /** The app picks how to connect: account, SSH or a copied link. */
  onAdd: (machine: DiscoveredMachine) => void;
};

function MachineRows({
  id,
  machines,
  busy,
  onAdd,
}: AddRow & { id?: string; machines: DiscoveredMachine[] }) {
  return (
    <Surface
      as="ul"
      id={id}
      variant="card"
      padding="none"
      dividers="card"
      className="overflow-hidden"
    >
      {machines.map((machine) => (
        <li key={machine.key} className="flex items-center gap-3 px-3 py-2">
          <MachineIcon machine={machine} />
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <Text truncate weight="medium" tone="primary">
              {machine.name}
            </Text>
            <Text size="caption" tone="muted" className="shrink-0">
              {foundWhere(machine)}
            </Text>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || cannotAddNow(machine)}
            disabledReason={
              busy
                ? t("Working…")
                : cannotAddNow(machine)
                  ? t("Turn on this computer and open bycoda there first.")
                  : undefined
            }
            aria-label={t("Add {p0}", { p0: machine.name })}
            onClick={() => onAdd(machine)}
          >
            {t("Add")}
          </Button>
        </li>
      ))}
    </Surface>
  );
}

const notAdded = (machine: DiscoveredMachine) =>
  !machine.alreadyAdded && machine.group !== "mobile";

const isListed = (machine: DiscoveredMachine) => notAdded(machine) && isComputerToAdd(machine);

/**
 * The computers someone would add: from the account, this network, Tailscale and SSH config. One
 * that does not answer waits in a closed section; old SSH hosts are found by typing their name.
 */
export function DiscoveredMachines({
  discovery: { machines, loading, signedOut },
  busy,
  onAdd,
}: AddRow & { discovery: DiscoveredMachinesState }) {
  useLocale();
  const { signIn } = useAccount();
  const [showUnreachable, setShowUnreachable] = useState(false);
  const unreachableId = useId();
  const listed = machines.filter(isListed);
  const reachable = listed.filter((machine) => machine.online !== false);
  const unreachable = listed.filter((machine) => machine.online === false);
  return (
    <section aria-label={t("Available to add")} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-3" data-discovery-results>
        {reachable.length > 0 ? (
          <MachineRows machines={reachable} busy={busy} onAdd={onAdd} />
        ) : loading ? (
          <LoadingText>{t("Looking for computers…")}</LoadingText>
        ) : (
          <EmptyState
            size="inline"
            kind="empty"
            description={
              unreachable.length > 0
                ? t("No reachable computers found")
                : t("No other computers found")
            }
          />
        )}
        {unreachable.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <SectionLabel
              collapsible
              expanded={showUnreachable}
              onExpandedChange={setShowUnreachable}
              controls={unreachableId}
              count={unreachable.length}
            >
              {t("Not reachable now")}
            </SectionLabel>
            {showUnreachable ? (
              <MachineRows id={unreachableId} machines={unreachable} busy={busy} onAdd={onAdd} />
            ) : null}
          </div>
        ) : null}
      </div>
      {signedOut ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="caption" tone="muted">
            {t("Sign in to also find computers on your account.")}
          </Text>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void signIn().catch(() => undefined)}
          >
            {t("Sign in")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** Found computers the list leaves out or keeps closed, matched by what the owner types. */
export function MatchingMachines({
  machines,
  query,
  busy,
  onAdd,
}: AddRow & { machines: DiscoveredMachine[]; query: string }) {
  useLocale();
  const needle = query
    .slice(query.lastIndexOf("@") + 1)
    .trim()
    .toLowerCase();
  if (!needle) return null;
  const found = machines.filter(
    (machine) =>
      notAdded(machine) &&
      !(isListed(machine) && machine.online !== false) &&
      [
        machine.name,
        ...machine.routes.map((route) => route.address),
        ...(machine.directRoutes ?? []).map((route) => route.url),
      ].some((value) => value.toLowerCase().includes(needle)),
  );
  if (!found.length) return null;
  return (
    <section aria-label={t("Matching computers")} data-discovery-results>
      <MachineRows machines={found} busy={busy} onAdd={onAdd} />
    </section>
  );
}

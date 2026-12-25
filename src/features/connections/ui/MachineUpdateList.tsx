import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Check, CircleAlert, Clock, Laptop } from "../../../shared/ui/icons";
import { Spinner } from "../../../shared/ui/Spinner";
import { Text } from "../../../shared/ui/Text";
import type { MachineUpdateState } from "../model/machineUpdates";

export type MachineUpdateItem = {
  id: string;
  /** Empty for this computer, which is named by its role. */
  name: string;
  local: boolean;
  /** How far its update is; before the update a plain computer icon stands there. */
  state?: MachineUpdateState;
  status: string;
  /** One small control after the status, for example the technical cause of a failure. */
  extra?: ReactNode;
};

function StateIcon({ state }: { state?: MachineUpdateState }) {
  const icon = { className: "icon-md", strokeWidth: 1.5, "aria-hidden": true } as const;
  switch (state) {
    case undefined:
      return <Laptop {...icon} />;
    case "updating":
      return <Spinner size="md" />;
    case "updated":
      return <Check {...icon} />;
    case "failed":
      return <CircleAlert {...icon} />;
    default:
      return <Clock {...icon} />;
  }
}

/** The computers of one update, the same list before it is confirmed and while it runs. */
export function MachineUpdateList({ items }: { items: MachineUpdateItem[] }) {
  const t = useT();
  return (
    <ul aria-label={t("Update impact by machine")} className="flex min-w-0 flex-col gap-1">
      {items.map(({ id, name, local, state, status, extra }) => (
        <li key={id} className="flex h-8 min-w-0 items-center gap-3">
          <Text
            tone={state === "failed" ? "danger" : state === "updated" ? "success" : "secondary"}
            className="grid shrink-0 place-items-center"
          >
            <StateIcon state={state} />
          </Text>
          <Text size="body" tone="primary" weight="medium" truncate className="flex-1">
            {local ? t("This computer") : name}
          </Text>
          <Text size="caption" tone={state === "failed" ? "danger" : "muted"} className="shrink-0">
            {status}
          </Text>
          {extra ? (
            <Text size="caption" className="shrink-0">
              {extra}
            </Text>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

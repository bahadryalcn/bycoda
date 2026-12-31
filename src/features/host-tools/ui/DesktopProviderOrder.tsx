import { t } from "../../../shared/i18n";
import {
  desktopProviderOrder,
  type DesktopControlConfiguration,
  type DesktopControlResponse,
  type DesktopProvider,
} from "../../../shared/model/host-contracts/desktop-control";
import { useAnimatedReorder } from "../../../shared/hooks/useAnimatedReorder";
import { Button } from "../../../shared/ui/Button";
import { GripVertical } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { StatusText } from "../../../shared/ui/StatusText";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";

type Capabilities = NonNullable<NonNullable<DesktopControlResponse["status"]>["capabilities"]>;
export function DesktopProviderOrder({
  draft,
  providers,
  disabled,
  onChange,
}: {
  draft: DesktopControlConfiguration;
  providers: NonNullable<Capabilities["providers"]>;
  disabled: boolean;
  onChange: (order: DesktopProvider[]) => void;
}) {
  // A Host lists only the tools its system can run. The saved order keeps the others at the end.
  const saved = desktopProviderOrder(draft);
  const order = saved.filter((id) => providers[id] !== undefined);
  const missing = saved.filter((id) => providers[id] === undefined);
  const labels = {
    chatgpt: "ChatGPT Computer Use",
    "cua-driver": "Cua Driver",
    "agent-desktop": "agent-desktop",
  };
  const sortable = useAnimatedReorder(
    order,
    (next) => {
      if (!disabled) onChange([...next, ...missing]);
    },
    "y",
    undefined,
    { label: (id) => labels[id] },
  );
  const chat =
    providers.chatgpt === "closed" ? (
      <StatusText tone="idle">{t("Closed")}</StatusText>
    ) : providers.chatgpt === "unavailable" || providers["cua-driver"] === false ? (
      <StatusText tone="needs-you">{t("Unavailable")}</StatusText>
    ) : !draft.allowPhysicalInput ? (
      <StatusText tone="needs-you">{t("Permission required")}</StatusText>
    ) : (
      <StatusText tone="done">{t("Running")}</StatusText>
    );
  return (
    <ol aria-label={t("Priority")} className="m-0 list-none p-0">
      {order.map((id, index) => {
        const status =
          id === "chatgpt" ? (
            chat
          ) : providers[id] ? (
            <StatusText tone="done">{t("Ready")}</StatusText>
          ) : (
            <StatusText tone="idle">{t("Not installed")}</StatusText>
          );
        return (
          <li
            key={id}
            ref={(node) => sortable.setItemRef(id, node)}
            className="reorder-item flex min-w-0 items-center gap-2 px-3 py-2"
            data-dragging={sortable.draggingId === id ? "" : undefined}
          >
            <Button
              iconOnly
              variant="ghost"
              size="sm"
              className="touch-none cursor-grab"
              label={t("Move {p0}", { p0: labels[id] })}
              tooltip={t("Drag to reorder")}
              shortcut="Alt+↑ / Alt+↓"
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              disabled={disabled}
              disabledReason={t("Wait for the current operation to finish")}
              onPointerDown={(event) => sortable.onItemPointerDown(id, event)}
              onKeyDown={(event) => sortable.onItemKeyDown(id, event)}
            >
              <GripVertical className="icon-sm" />
            </Button>
            <span aria-hidden>
              <Text>{index + 1}</Text>
            </span>
            <Text className="min-w-0" tone="primary" weight="medium">
              {labels[id]}
            </Text>
            {id === "chatgpt" && (
              <InfoTooltip>
                {providers["cua-driver"] === undefined
                  ? t("ChatGPT reads and controls permitted apps while its app is open.")
                  : t(
                      "ChatGPT uses Cua Driver for clicks, shortcuts and typing in permitted apps.",
                    )}
              </InfoTooltip>
            )}
            <span className="ms-auto text-end">{status}</span>
          </li>
        );
      })}
    </ol>
  );
}

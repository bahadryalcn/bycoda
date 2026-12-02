import { useContext, type ReactNode } from "react";
import {
  buildMessageLink,
  integrationLabel,
  type IntegrationPageLink,
  type MessageThreadReference,
} from "../../../shared/model/integrationLinks";
import { Badge } from "../../../shared/ui/Badge";
import { File, Link as LinkIcon } from "../../../shared/ui/icons";
import { Link } from "../../../shared/ui/Link";
import { MessagingProviderMark } from "../../messaging/public/MessagingProviderMark";
import { ChatIntegrationOpenContext } from "./ChatIntegrationOpenContext";

export function IntegrationLinkChip({
  target,
  cwd,
  label,
}: {
  target: IntegrationPageLink | MessageThreadReference;
  cwd?: string;
  label?: ReactNode;
}) {
  const open = useContext(ChatIntegrationOpenContext);
  const local = target.source === "message";
  const href = local ? buildMessageLink(target) : target.url;
  const icon = local ? target.provider : target.icon;
  const badgeIcon =
    icon === "document" ? (
      <File aria-hidden="true" />
    ) : icon === "link" ? (
      <LinkIcon aria-hidden="true" />
    ) : (
      <MessagingProviderMark provider={icon === "mail" ? "email" : icon} />
    );
  return (
    <Link
      href={href}
      appearance="chip"
      data-integration-link={target.source}
      className="mx-0.5 inline-flex max-w-full items-center gap-1 align-middle"
      onClick={(event) => {
        if (event.defaultPrevented) return;
        if (
          !local &&
          (!open ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        open?.(target, cwd);
      }}
      onAuxClick={local ? (event) => event.preventDefault() : undefined}
    >
      <Badge size="xs" appearance="subtle" tone="neutral" icon={badgeIcon}>
        {integrationLabel(target)}
      </Badge>
      {label}
    </Link>
  );
}

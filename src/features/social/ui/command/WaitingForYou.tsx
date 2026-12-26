import type { ReactNode } from "react";
import { t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Heading } from "../../../../shared/ui/Heading";
import { Surface } from "../../../../shared/ui/Surface";

export type WaitingForYouProps = {
  approvalCount: number;
  /** Browser checks waiting for the owner; added to the header count. */
  humanCount?: number;
  /** The browser checks the owner completes: the screen passes its NeedsHumanList here. */
  children: ReactNode;
};

/** What only the owner can do: browser checks, and actions waiting for approval. */
export function WaitingForYou({ approvalCount, humanCount = 0, children }: WaitingForYouProps) {
  const total = approvalCount + humanCount;
  return (
    <Surface
      as="section"
      variant="card"
      frame="card"
      radius="card"
      tone={total > 0 ? "warning" : undefined}
      className={total ? "command-frame" : "command-frame command-waiting"}
      aria-label={t("Waiting for you")}
    >
      <header className="command-frame-header">
        <Heading size="section">{t("Waiting for you")}</Heading>
        {total > 0 ? (
          <Badge tone="warning" size="sm" aria-label={t("{p0} waiting for you", { p0: total })}>
            {total}
          </Badge>
        ) : null}
      </header>
      <div className="command-frame-body">{children}</div>
    </Surface>
  );
}

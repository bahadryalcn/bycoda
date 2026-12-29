import type { ReactNode } from "react";
import { Divider } from "../../../../../shared/ui/Divider";
import { Text } from "../../../../../shared/ui/Text";
import "./tools.css";

/** A readable list of account items: one title, a quiet line of facts, optional row actions. */
export function ToolRows({ children }: { children: ReactNode }) {
  return <ul className="social-tool-rows">{children}</ul>;
}

export function ToolRow({
  title,
  meta,
  badge,
  body,
  children,
}: {
  title: ReactNode;
  /** Quiet facts under the title (date, counts). */
  meta?: ReactNode;
  /** A status beside the title. */
  badge?: ReactNode;
  body?: ReactNode;
  /** Row actions. */
  children?: ReactNode;
}) {
  return (
    <li className="social-tool-row">
      <div className="social-tool-row-head">
        <Text as="span" weight="medium" className="social-tool-row-text">
          {title}
        </Text>
        {badge}
      </div>
      {meta ? (
        <Text size="caption" tone="secondary">
          {meta}
        </Text>
      ) : null}
      {body ? <div className="social-tool-row-text">{body}</div> : null}
      {children ? <div className="social-tool-actions">{children}</div> : null}
      <Divider decorative />
    </li>
  );
}

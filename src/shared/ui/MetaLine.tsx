import { Children, type ReactNode } from "react";
import { Text } from "./Text";

/**
 * Secondary facts that wrap as whole items. Empty values leave no gap.
 * @group data
 * @use Short, independent metadata such as a source, scope and version.
 * @avoid Use DescriptionList for labelled values and ListRow for actions.
 */
export function MetaLine({ items }: { items: readonly ReactNode[] }) {
  const facts = Children.toArray(items).filter((item) => typeof item !== "string" || item.trim());
  if (!facts.length) return null;
  return (
    <Text
      role="list"
      size="caption"
      tone="muted"
      className="flex min-w-0 flex-wrap gap-x-[var(--ui-space-3)]"
    >
      {facts.map((item, index) => (
        <span role="listitem" key={index} className="min-w-0 max-w-full truncate">
          {item}
        </span>
      ))}
    </Text>
  );
}

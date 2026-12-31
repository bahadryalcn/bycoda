import { Text as UiText } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";

/**
 * Splits a file path into its directory prefix (with trailing slash) and filename.
 * Keeping the filename separate lets the directory start-truncate while the filename
 * at the end stays visible in compact toolbars.
 */
export function splitFilePath(displayPath: string): { dir: string; name: string } {
  const normalized = displayPath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return { dir: "", name: displayPath };
  return {
    dir: normalized.slice(0, lastSlash + 1),
    name: normalized.slice(lastSlash + 1),
  };
}

/**
 * Compact file path label that prioritizes the end (filename) over the start (parent folders).
 * Hovering reveals the complete path when the label shortens it or has no room for it.
 */
export function FilePathLabel({
  displayPath,
  fullPath,
}: {
  displayPath: string;
  fullPath: string;
}) {
  const { dir, name } = splitFilePath(displayPath);
  return (
    <Tooltip label={fullPath} when={fullPath === displayPath ? "overflow" : "always"} wide asChild>
      <UiText
        as="span"
        size="inherit"
        tone="inherit"
        className="flex min-w-0 max-w-full flex-1 items-baseline font-mono"
      >
        {dir ? (
          <UiText
            as="span"
            size="inherit"
            tone="muted"
            truncate
            dir="rtl"
            className="min-w-0 shrink"
          >
            <bdi dir="ltr">{dir}</bdi>
          </UiText>
        ) : null}
        <UiText
          as="span"
          size="inherit"
          tone="primary"
          truncate
          className="min-w-0 max-w-full shrink-0"
        >
          {name}
        </UiText>
      </UiText>
    </Tooltip>
  );
}

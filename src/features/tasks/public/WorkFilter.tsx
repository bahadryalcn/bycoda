import { useFormat } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { StatusDot, type StatusDotProps } from "../../../shared/ui/StatusDot";

/** The same status filter on the board, sprint catalog, run history and crew roster. */
export function WorkFilter({
  label,
  count,
  tone,
  selected,
  onSelect,
}: {
  label: string;
  count: number;
  tone?: StatusDotProps["tone"];
  selected: boolean;
  onSelect: () => void;
}) {
  const { formatNumber } = useFormat();
  const amount = formatNumber(count);
  return (
    <Button
      variant="chip"
      size="sm"
      pressed={selected}
      startIcon={
        tone ? (
          <StatusDot
            tone={tone}
            appearance={tone === "warning" && count ? "attention" : "foreground"}
          />
        ) : undefined
      }
      trailing={count ? amount : undefined}
      aria-label={count ? `${label}, ${amount}` : label}
      onClick={onSelect}
    >
      {label}
    </Button>
  );
}

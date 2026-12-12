import artwork from "../../../assets/identity/work-start.svg?no-inline";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { ArrowRight } from "../../../shared/ui/icons";

type WorkKind = "task" | "plan" | "repeat" | "sprint" | "crew" | "member";

/** The guide and prop share a pixel grid and a baseline across the workflow choices. */
export function WorkMascot({ kind }: { kind: WorkKind }) {
  const presenting = kind === "plan" || kind === "sprint" || kind === "crew";
  return (
    <svg
      viewBox="0 0 88 64"
      aria-hidden="true"
      shapeRendering="crispEdges"
      className="block w-full max-w-full"
    >
      <use href={`${artwork}#guide`} />
      <use href={`${artwork}#${presenting ? "present" : "rest"}`} />
      <use href={`${artwork}#${kind}`} />
    </svg>
  );
}

/** One focus stop for the illustration, action and explanation. */
export function WorkStart({
  kind,
  label,
  description,
  onClick,
  disabled,
  disabledReason,
  choice = false,
}: {
  kind: WorkKind;
  label: string;
  description: string;
  onClick: () => void;
  disabled?: boolean;
  disabledReason?: string;
  choice?: boolean;
}) {
  return (
    <div className={choice ? "flex min-w-0" : "m-auto flex w-full max-w-80 shrink-0 px-3 py-4"}>
      <Button
        data-work-start={kind}
        variant="ghost"
        tone="info"
        fullWidth
        controlHeight="auto"
        padding={{ inline: "xl", block: "xl" }}
        aria-label={label}
        aria-description={description}
        aria-haspopup="dialog"
        disabled={disabled}
        disabledReason={disabledReason}
        onClick={onClick}
      >
        <span className="flex min-w-0 flex-col items-center gap-2 whitespace-normal text-center">
          <span className={choice ? "w-36 max-w-full" : "w-44 max-w-full"}>
            <WorkMascot kind={kind} />
          </span>
          <span className="flex items-center gap-2">
            <Text size="body" weight="semibold" tone="primary">
              {label}
            </Text>
            <ArrowRight aria-hidden className="icon-sm shrink-0 rtl:rotate-180" />
          </span>
          <Text size="secondary" tone="secondary">
            {description}
          </Text>
        </span>
      </Button>
    </div>
  );
}

import { useContext } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Eye, GitBranch, Replace } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { ORIGIN_PLACE_NOTES } from "../model/originPlace";
import type { Block } from "../model/session";
import { TranscriptBranchContext } from "./transcriptBranchContext";

/**
 * First row of a session made from another one's reply: its source, with a way back to it, and
 * where it works when its files can differ from the source's.
 */
export function BranchOriginRow({
  origin,
  embedded = false,
}: {
  origin: NonNullable<Block["branchOrigin"]>;
  embedded?: boolean;
}) {
  const t = useT();
  const branch = useContext(TranscriptBranchContext);
  const { kind } = origin;
  const label =
    kind === "handoff"
      ? t("Handed off from {p0}", { p0: origin.title })
      : kind === "secondOpinion"
        ? t("Second opinion on {p0}", { p0: origin.title })
        : t("Branched from {p0}", { p0: origin.title });
  const Icon = kind === "handoff" ? Replace : kind === "secondOpinion" ? Eye : GitBranch;
  return (
    <div className={`min-w-0 pbs-1 pbe-2 font-sans ${embedded ? "" : "px-4"}`} data-branch-origin>
      <Text
        as="div"
        size="body"
        tone="secondary"
        className="flex min-w-0 items-center gap-1.5 py-1"
      >
        <Icon className="icon-sm shrink-0" tone="muted" aria-hidden="true" />
        {branch ? (
          <Button
            motion="none"
            variant="ghost"
            type="button"
            className="min-w-0"
            onClick={() => branch.openSource(origin.sessionId, origin.blockId)}
          >
            <Text size="inherit" truncate>
              {label}
            </Text>
          </Button>
        ) : (
          <Text size="inherit" truncate className="min-w-0">
            {label}
          </Text>
        )}
      </Text>
      {origin.place ? (
        <Text as="p" size="secondary" tone="secondary">
          {t(ORIGIN_PLACE_NOTES[origin.place])}
        </Text>
      ) : null}
    </div>
  );
}

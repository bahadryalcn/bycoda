import { useContext } from "react";
import { useT, type t as translator } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Eye, GitBranch, Replace } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import type { OriginPlace } from "../model/originPlace";
import type { Block } from "../model/session";
import { TranscriptBranchContext } from "./transcriptBranchContext";

/** The owner's translation of `ORIGIN_PLACE_NOTES`. */
function placeNote(place: OriginPlace, t: typeof translator): string {
  switch (place) {
    case "projectFolder":
      return t(
        "This chat works in the project folder, not in the source chat's workspace. Its files may differ.",
      );
    case "newWorktree":
      return t(
        "This chat works in a new worktree. The source chat's uncommitted changes are not in it.",
      );
    case "otherFolder":
      return t("This chat works in a different folder than the source chat. Its files may differ.");
  }
}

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
            size="xs"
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
          {placeNote(origin.place, t)}
        </Text>
      ) : null}
    </div>
  );
}

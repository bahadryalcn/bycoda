import { useDecisionTarget } from "./DecisionTarget";
import { connectedCandidate } from "../model/presentation";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Progress } from "../../../shared/ui/Progress";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { InlineMessage } from "../../../shared/ui/InlineError";
import type { DecisionSource, DiscoveryCandidate } from "../model/decisionTypes";
import { candidateKindLabel } from "../model/decisionView";
import { ErrorNotice } from "./ErrorNotice";
import { CandidateKindIcon } from "./SourceIcon";
import { ModelList } from "./ModelList";
/**
 * What the automatic scan found on this computer. Nothing is connected until the user presses Add.
 * The rescan action lives in the group header (DecisionModelsSettings); this renders the frame body.
 */
export function FoundList({
  sources = [],
  found,
  scanning,
  scanError,
  incomplete = false,
  busy,
  onAdd,
}: {
  sources?: DecisionSource[];
  found: DiscoveryCandidate[] | null;
  scanning: boolean;
  scanError: unknown;
  incomplete?: boolean;
  busy: boolean;
  onAdd: (candidate: DiscoveryCandidate) => void;
}) {
  const t = useT();
  const target = useDecisionTarget();
  // What is already connected is listed under Connected models, not here.
  const items = (found ?? []).filter((candidate) => !connectedCandidate(candidate, sources));
  const empty =
    found !== null && items.length === 0 && !scanning && scanError === null && !incomplete;
  return (
    <>
      {found === null && !scanning && scanError === null ? (
        <Skeleton
          className="px-2"
          placeholder={<SkeletonList rows={1} leading="icon" lines={2} trailing="badge" />}
        />
      ) : null}
      {incomplete && !scanning ? (
        <div className="px-4 py-2.5">
          <InlineMessage tone="info">
            {t(
              "The scan is incomplete. Some models or services may be missing. Scan again to check.",
            )}
          </InlineMessage>
        </div>
      ) : null}
      {scanning ? (
        <div className="px-4 py-2.5">
          <Progress
            label={target ? t("Scanning Host {p1}…", { p1: target }) : t("Scanning this computer…")}
          />
        </div>
      ) : null}
      {scanError !== null ? (
        <div className="px-4 py-2.5">
          <ErrorNotice error={scanError} />
        </div>
      ) : null}
      {items.length > 0 ? (
        <ModelList
          items={items}
          label={target ? t("Found on the Host") : t("Found on this computer")}
          searchText={(candidate) => `${candidate.label} ${candidate.detail ?? ""}`}
        >
          {(candidate) => (
            <li
              key={candidate.id}
              {...surfaceAttributes(
                { separator: "block" },
                "flex min-w-0 items-center justify-between gap-3 px-4 py-2.5",
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <CandidateKindIcon kind={candidate.kind} />
                <div className="flex min-w-0 flex-col">
                  <Text size="secondary" tone="inherit" weight="medium" truncate>
                    {candidate.label}
                  </Text>
                  <div className="flex min-w-0 items-center gap-2">
                    <Text size="caption" tone="muted" className="shrink-0">
                      {candidateKindLabel(candidate.kind, target)}
                    </Text>
                    {candidate.detail ? (
                      <MiddleTruncate size="caption" tone="secondary" className="min-w-0">
                        {candidate.detail}
                      </MiddleTruncate>
                    ) : null}
                  </div>
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0"
                disabled={busy}
                onClick={() => onAdd(candidate)}
              >
                {t("Add")}
              </Button>
            </li>
          )}
        </ModelList>
      ) : null}
      {empty ? (
        <div className="px-4 py-2.5">
          <EmptyState context="list" size="inline" description={t("Nothing found.")} />
        </div>
      ) : null}
    </>
  );
}

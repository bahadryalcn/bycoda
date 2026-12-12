import { SkeletonBar } from "../../../shared/ui/Skeleton";
import { skeletonSpread } from "../../../shared/ui/SkeletonList";
import { surfaceAttributes } from "../../../shared/ui/Surface";

/**
 * Decorative copy of the agent list while the first provider check runs: the same pane, rows and
 * columns as the loaded list (icon, name and status, action, switch, more), so the providers
 * replace it in place. The live scanning line owns the announcement.
 */
export function OnboardingAgentsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div
      {...surfaceAttributes(
        { frame: "pane", edge: "block", dividers: "pane" },
        "onboarding-agent-list",
      )}
      aria-hidden="true"
    >
      {Array.from({ length: rows }, (_, row) => (
        <div className="onboarding-agent" key={row}>
          <div className="onboarding-agent-identity">
            <SkeletonBar shape="square" width="1.25rem" height="1.25rem" />
            <div className="grid gap-1">
              <SkeletonBar width={`${skeletonSpread(2, row, 5, 8)}rem`} height="0.75rem" />
              <SkeletonBar width={`${skeletonSpread(2, row + 50, 6, 10)}rem`} height="0.5rem" />
            </div>
          </div>
          <div className="onboarding-agent-controls">
            <span className="onboarding-agent-primary">
              <SkeletonBar width="5rem" height="var(--ui-control-height)" />
            </span>
            <span className="onboarding-agent-visibility">
              <SkeletonBar shape="pill" width="2.25rem" height="1.25rem" />
            </span>
            <span className="onboarding-agent-more">
              <SkeletonBar shape="square" width="1rem" height="1rem" />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

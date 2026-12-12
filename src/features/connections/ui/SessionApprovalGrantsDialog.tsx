import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useT } from "../../../shared/i18n";
import type { SessionApprovalGrant } from "../../../shared/model/sessionApprovalGrant";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal } from "../../../shared/ui/Modal";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";

export function SessionApprovalGrantsDialog({
  request,
  onClose,
}: {
  request: (grantId?: string) => Promise<SessionApprovalGrant[]>;
  onClose: () => void;
}) {
  const t = useT();
  const [grants, setGrants] = useState<SessionApprovalGrant[]>();
  const [error, setError] = useState<"load" | "revoke">();
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string>();
  const inFlight = useRef(false);
  const update = useStableCallback(async (grantId?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setRevokingId(grantId);
    setError(undefined);
    try {
      setGrants(await request(grantId));
    } catch {
      setError(grantId ? "revoke" : "load");
    } finally {
      inFlight.current = false;
      setBusy(false);
      setRevokingId(undefined);
    }
  });

  // Each opening reads the owning Host's current grants, including revocations from other clients.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads Host-owned grants when the dialog opens, no query store owns them
  useEffect(() => {
    void update();
  }, [update]);

  return (
    <Modal title={t("Session approvals")} size="sm" onClose={onClose}>
      <div className="flex flex-col gap-3">
        {busy && !grants ? (
          <Skeleton
            delay={false}
            label={t("Loading…")}
            placeholder={<SkeletonList rows={2} lines={1} trailing="control" density="compact" />}
          />
        ) : null}
        {grants?.length === 0 ? (
          <EmptyState size="inline" kind="empty" description={t("No active session approvals")} />
        ) : null}
        {grants && grants.length > 0 ? (
          <ul {...surfaceAttributes({ dividers: "pane" }, "flex flex-col")}>
            {grants.map((grant) => (
              <li
                key={grant.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2"
              >
                <Text size="secondary" tone="primary" className="min-w-0">
                  {t("Workspace filename search")} (Claude Glob)
                </Text>
                <Button
                  variant="secondary"
                  tone="danger"
                  size="sm"
                  loading={revokingId === grant.id}
                  disabled={busy && revokingId !== grant.id}
                  disabledReason={t("Wait for the current action to finish.")}
                  onClick={() => void update(grant.id)}
                >
                  {t("Revoke")}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <InlineError retry={error === "load" ? { onRetry: () => void update() } : undefined}>
            {error === "load"
              ? t("Could not load session approvals")
              : t("Could not revoke the session approval")}
          </InlineError>
        ) : null}
      </div>
    </Modal>
  );
}

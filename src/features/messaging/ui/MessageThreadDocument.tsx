import { useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useT } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import type { MessageThreadReference } from "../../../shared/model/integrationLinks";
import { FailureState } from "../../../shared/ui/FailureState";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import {
  getGroupLockView,
  isProjectLocked,
  subscribeGroupLock,
} from "../../group-lock/public/projectLock";
import { accountGeneration, subscribeMessagingCaches } from "../model/messagingCache";
import { resolveMessageReference } from "../model/resolveMessageReference";
import { MessageThreadView } from "./MessageThreadView";

export function MessageThreadDocument({
  target,
  cwd,
  visible,
}: {
  target: MessageThreadReference;
  cwd: string;
  visible: boolean;
}) {
  const t = useT();
  const canReadMessages = () => getGroupLockView().storageAvailable && !isProjectLocked(cwd);
  const canRead = useSyncExternalStore(subscribeGroupLock, canReadMessages, canReadMessages);
  const generation = useSyncExternalStore(subscribeMessagingCaches, () =>
    accountGeneration(target.accountId),
  );
  const [requestedGeneration, setRequestedGeneration] = useState(generation);
  const dropped = requestedGeneration !== generation;
  const query = useQuery({
    queryKey: ["messaging", "link", target, generation, canRead],
    queryFn: ({ signal }) => resolveMessageReference(target, signal),
    enabled: visible && canRead && !dropped,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!visible) return null;
  if (!canRead || dropped || query.error) {
    return (
      <FailureState
        context="panel"
        title={t("Could not load this conversation.")}
        error={!canRead ? t("Locked") : query.error ? errorText(query.error) : undefined}
        onRetry={
          canRead
            ? () => {
                if (dropped) setRequestedGeneration(generation);
                else return query.refetch();
              }
            : undefined
        }
      />
    );
  }
  if (!query.data) {
    return (
      <SurfaceLoading title={t("Loading conversation…")}>
        <SkeletonList rows={3} leading="avatar" lines={2} seed={2} />
      </SurfaceLoading>
    );
  }
  return (
    <MessageThreadView
      key={generation}
      thread={query.data.thread}
      account={query.data.account}
      accountRevision={target.revision}
    />
  );
}

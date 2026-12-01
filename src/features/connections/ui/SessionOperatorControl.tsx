import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  useForegroundQueryFamilyPolling,
  useQueryVisible,
} from "../../../shared/hooks/useQueryVisible";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";

const SESSION_OPERATOR_QUERY_KEY = ["session-operator"] as const;

/** Reads or ends the Host's grant. Rejects when the Host did not answer. */
export type SessionOperatorRequests = {
  get(): Promise<{ runId: string | null }>;
  end(runId: string): Promise<{ ended: boolean }>;
};

/**
 * Shows that the running reply has Operator, whichever client started it, and turns it off on
 * the Host. The composer's Operator pick is separate: it is only about the next message. Render
 * it in the normal and the compact layout, for a Host with the Operator capability.
 */
export function SessionOperatorControl({
  scope,
  runId,
  requests,
}: {
  /** The Host and the conversation, so that chats never share an answer. */
  scope: string;
  /** The conversation's running run, as the client knows it. A new run reads the grant again. */
  runId: string | undefined;
  requests: SessionOperatorRequests;
}) {
  const t = useT();
  const client = useQueryClient();
  const visible = useQueryVisible();
  const [busy, setBusy] = useState(false);
  const [failedRun, setFailedRun] = useState<string>();
  const { data, isError } = useQuery({
    queryKey: [...SESSION_OPERATOR_QUERY_KEY, scope, runId ?? ""],
    queryFn: requests.get,
    enabled: visible && runId !== undefined,
  });
  // A steer, another client or the end of the run can change it at any time.
  useForegroundQueryFamilyPolling(SESSION_OPERATOR_QUERY_KEY, 3_000, {
    predicate: (query) => query.queryKey[1] === scope,
    enabled: runId !== undefined,
  });
  // After a failed read, the last answer stays: hiding it would wrongly say that Operator is off.
  const on = runId !== undefined && data?.runId === runId;

  const turnOff = async (run: string) => {
    setBusy(true);
    setFailedRun(undefined);
    try {
      await requests.end(run);
    } catch {
      setFailedRun(run);
    }
    setBusy(false);
    // Also after a lost answer: only the Host knows whether it is off.
    await client.invalidateQueries({ queryKey: [...SESSION_OPERATOR_QUERY_KEY, scope] });
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
      {runId !== undefined ? (
        <LiveText
          className="min-w-0"
          size="secondary"
          text={
            on
              ? t("Operator is on for this reply")
              : isError
                ? t("Could not check whether Operator is on")
                : ""
          }
        />
      ) : null}
      {on ? (
        <Button
          size="xs"
          variant="secondary"
          loading={busy}
          onClick={() => {
            turnOff(runId).catch(() => setFailedRun(runId));
          }}
        >
          {t("Turn off Operator")}
        </Button>
      ) : null}
      {on && failedRun === runId ? (
        <InlineError className="basis-full">
          {t("Could not turn off Operator. Try again, or stop the reply.")}
        </InlineError>
      ) : null}
    </div>
  );
}

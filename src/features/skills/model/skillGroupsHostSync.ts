import { invoke } from "@tauri-apps/api/core";
import { remoteRequest } from "../../connections/public/connections";
import { retryOnLocalHostAvailable } from "../../connections/public/localHostRetry";
import type { RemoteMachine } from "../../connections";
import { listSkillGroups, subscribeSkillGroups } from "./skillGroups";

/**
 * Publishes saved desktop skill groups to this machine's Host (`skill_groups_set`) so
 * mobile and remote sessions can list and expand them even when the desktop UI is idle.
 */
export function startSkillGroupsHostSync(): () => void {
  let sent = "";
  let epoch = 0;
  let running: Promise<void> | undefined;
  const retry = retryOnLocalHostAvailable(
    () => push(),
    () => {
      sent = "";
      epoch++;
    },
  );
  const push = () => {
    const groups = listSkillGroups();
    const body = JSON.stringify(groups);
    if (body === sent || running) return;
    const attemptEpoch = epoch;
    running = (async () => {
      const machine = await invoke<RemoteMachine | null>("local_host_connect");
      if (!machine) {
        retry.later();
        return;
      }
      await remoteRequest(
        machine.id,
        "workspace.run",
        { command: "skill_groups_set", args: { groups } },
        false,
        true,
      );
      if (attemptEpoch === epoch) sent = body;
      retry.reset();
    })()
      .catch((error) => {
        console.warn("Publishing skill groups failed", error);
        retry.later();
      })
      .finally(() => {
        running = undefined;
        if (JSON.stringify(listSkillGroups()) !== body || attemptEpoch !== epoch) push();
      });
  };
  push();
  const unsubscribe = subscribeSkillGroups(push);
  return () => {
    unsubscribe();
    retry.stop();
  };
}

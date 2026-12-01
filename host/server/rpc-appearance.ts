import { dirname, join } from "node:path";
import {
  AppearanceBackgroundSuggestionsParamsSchema,
  AppearanceJobListParamsSchema,
  AppearanceJobParamsSchema,
  AppearanceJobStartParamsSchema,
} from "../../src/shared/model/host-contracts/appearance";
import { generateBackgroundSuggestion } from "../appearance/background-suggestions";
import { AppearanceJobs, type AppearanceJobEnd } from "../appearance/generation-jobs";
import { AppearanceJobStore } from "../appearance/job-store";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** One per Host data folder, so there is only one writer for its files. */
const services = new Map<string, AppearanceJobs>();

function jobsFor({ engine }: Dependencies): AppearanceJobs {
  const directory = join(dirname(engine.store.attachmentDir), "appearance-jobs");
  let jobs = services.get(directory);
  if (!jobs) {
    jobs = new AppearanceJobs(new AppearanceJobStore(directory));
    services.set(directory, jobs);
  }
  return jobs;
}

type Dependencies = {
  readonly engine: {
    readonly store: Pick<
      ServerBindings["engine"]["store"],
      "attachmentDir" | "authenticated" | "subscribeAuthorizationChanges"
    >;
  };
};

/**
 * A job outlives its request, so it follows the credential itself: revoking the device that
 * started it, or stopping the Host, aborts the provider work. After a Host stop the job counts as
 * interrupted, not cancelled.
 */
function watchAuthority(dependencies: Dependencies, request: OwnerRpcRequest) {
  return (end: (reason: AppearanceJobEnd) => void) => {
    const { store } = dependencies.engine;
    const check = () =>
      void store.authenticated(request.token).then(
        (valid) => {
          if (!valid) end("revoked");
        },
        // A closing Host cannot answer either, and that is not a revocation.
        () => end(request.closing ? "closing" : "revoked"),
      );
    const release = store.subscribeAuthorizationChanges(check);
    // `closing` is a live getter, so it still reports a Host stop after the reply was sent.
    const monitor = setInterval(() => {
      if (request.closing) end("closing");
    }, 500);
    monitor.unref?.();
    // A revocation between the request's own check and this subscription must not be missed.
    check();
    return () => {
      clearInterval(monitor);
      release();
    };
  };
}

export async function handleAppearanceRpc(dependencies: Dependencies, request: OwnerRpcRequest) {
  const jobs = jobsFor(dependencies);
  switch (request.input.method) {
    case "appearance.jobs.start":
      request.result = await jobs.start(
        AppearanceJobStartParamsSchema.parse(request.params),
        request.tokenHash,
        watchAuthority(dependencies, request),
      );
      break;
    case "appearance.jobs.list":
      AppearanceJobListParamsSchema.parse(request.params);
      request.result = await jobs.list(request.tokenHash);
      break;
    case "appearance.jobs.result":
      request.result = await jobs.result(
        AppearanceJobParamsSchema.parse(request.params).jobId,
        request.tokenHash,
      );
      break;
    case "appearance.jobs.cancel":
      request.result = await jobs.cancel(
        AppearanceJobParamsSchema.parse(request.params).jobId,
        request.tokenHash,
      );
      break;
    case "appearance.jobs.dismiss":
      request.result = await jobs.dismiss(
        AppearanceJobParamsSchema.parse(request.params).jobId,
        request.tokenHash,
      );
      break;
    case "appearance.backgroundSuggestions":
      request.result = await generateBackgroundSuggestion(
        AppearanceBackgroundSuggestionsParamsSchema.parse(request.params),
      );
      break;
    default:
      throw new Error("Unsupported host method");
  }
}

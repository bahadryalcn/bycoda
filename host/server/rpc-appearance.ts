import {
  AppearanceBackgroundSuggestionsParamsSchema,
  AppearanceJobListParamsSchema,
  AppearanceJobParamsSchema,
  AppearanceJobStartParamsSchema,
} from "../../src/shared/model/host-contracts/appearance";
import { generateBackgroundSuggestion } from "../appearance/background-suggestions";
import { AppearanceJobs } from "../appearance/generation-jobs";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** One per Host process. */
const jobs = new AppearanceJobs();

type Dependencies = {
  readonly engine: {
    readonly store: Pick<
      ServerBindings["engine"]["store"],
      "authenticated" | "subscribeAuthorizationChanges"
    >;
  };
};

/**
 * A job outlives its request, so it follows the credential itself: revoking the device that
 * started it, or stopping the Host, aborts the provider work.
 */
function watchAuthority(dependencies: Dependencies, request: OwnerRpcRequest) {
  return (abort: () => void) => {
    const { store } = dependencies.engine;
    const check = () =>
      void store.authenticated(request.token).then(
        (valid) => {
          if (!valid) abort();
        },
        () => abort(),
      );
    const release = store.subscribeAuthorizationChanges(check);
    // `closing` is a live getter, so it still reports a Host stop after the reply was sent.
    const monitor = setInterval(() => {
      if (request.closing) abort();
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
  switch (request.input.method) {
    case "appearance.jobs.start":
      request.result = jobs.start(
        AppearanceJobStartParamsSchema.parse(request.params),
        request.tokenHash,
        watchAuthority(dependencies, request),
      );
      break;
    case "appearance.jobs.list":
      AppearanceJobListParamsSchema.parse(request.params);
      request.result = jobs.list(request.tokenHash);
      break;
    case "appearance.jobs.result":
      request.result = jobs.result(
        AppearanceJobParamsSchema.parse(request.params).jobId,
        request.tokenHash,
      );
      break;
    case "appearance.jobs.cancel":
      request.result = jobs.cancel(
        AppearanceJobParamsSchema.parse(request.params).jobId,
        request.tokenHash,
      );
      break;
    case "appearance.jobs.dismiss":
      request.result = jobs.dismiss(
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

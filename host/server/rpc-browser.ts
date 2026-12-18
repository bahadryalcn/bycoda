import { HostDomainRefusalError } from "../domains/context";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";

export async function resolveBrowserScope(
  dependencies: Pick<ServerBindings, "engine">,
  params: Record<string, unknown>,
) {
  if (params.ownerPresentationScope !== undefined) return params;
  const store = dependencies.engine.store;
  if (params.projectId !== undefined) {
    try {
      await store.project(String(params.projectId));
    } catch (cause) {
      if (
        !(cause instanceof Error) ||
        cause.message !== "Project is not registered on this machine"
      )
        throw cause;
      throw new HostDomainRefusalError("BROWSER_SCOPE_CHANGED", "conflict", false, cause.message, {
        cause,
      });
    }
  }
  if (params.sessionId === undefined) return params;
  const session = await store.sessionAuthority(String(params.sessionId));
  if (!session || (params.projectId !== undefined && session.projectId !== params.projectId))
    throw new HostDomainRefusalError(
      "BROWSER_SCOPE_CHANGED",
      "conflict",
      false,
      session ? "Browser belongs to another project" : "Session not found on this machine",
    );
  return { ...params, projectId: session.projectId };
}
export async function handleBrowserRpc(
  dependencies: Pick<ServerBindings, "engine" | "browserRuntime" | "sharedBrowser" | "featureMeta">,
  request: OwnerRpcRequest,
): Promise<void> {
  switch (request.input.method) {
    case "browser.profiles.list":
    case "browser.profiles.sources":
    case "browser.profiles.update": {
      const profiles = dependencies.sharedBrowser.profiles;
      if (!profiles)
        throw new HostDomainRefusalError(
          "BROWSER_PROFILE_UNAVAILABLE",
          "validation",
          false,
          "Browser profiles are unavailable on this Host.",
        );
      if (request.input.method === "browser.profiles.update") {
        const { action, value } = request.params;
        if (
          [
            "startSignIn",
            "finishSignIn",
            "cancelSignIn",
            "startPersistentSignIn",
            "finishPersistentSignIn",
            "cancelPersistentSignIn",
            "openProfileSettings",
          ].includes(String(action)) &&
          !request.thisComputer
        )
          throw new HostDomainRefusalError(
            "BROWSER_SIGN_IN_DESKTOP_REQUIRED",
            "validation",
            false,
            "Browser profile setup requires this computer's desktop app.",
          );
        if (action === "openProfileSettings") {
          await profiles.openProfileSettings(value);
          request.result = null;
          break;
        }
        if (action === "startSignIn") {
          request.result = await profiles.startSignIn(value);
          break;
        }
        if (action === "finishSignIn") {
          request.result = await profiles.finishSignIn(value);
          break;
        }
        if (action === "cancelSignIn") {
          await profiles.cancelSignIn(value);
          request.result = null;
          break;
        }
        if (action === "startPersistentSignIn") {
          request.result = await profiles.startPersistentSignIn(value);
          break;
        }
        if (action === "finishPersistentSignIn") {
          request.result = await profiles.finishPersistentSignIn(value);
          break;
        }
        if (action === "cancelPersistentSignIn") {
          await profiles.cancelPersistentSignIn(value);
          request.result = null;
          break;
        }
      }
      request.result =
        request.input.method === "browser.profiles.list"
          ? await profiles.list()
          : request.input.method === "browser.profiles.sources"
            ? await profiles.sources()
            : await profiles.update(
                request.params.action,
                // The page-scripts switch is sent as `enabled`; `setBrowserDownloads` accepts `value` or `enabled`.
                request.params.action === "setAgentScripts"
                  ? request.params.enabled
                  : request.params.action === "setBrowserDownloads"
                    ? (request.params.value ?? request.params.enabled)
                    : request.params.value,
              );
      break;
    }

    case "browser.setup":
      // Explicit machine tools are authorized by the paired host credential.
      // When a conversation project is supplied, retain its validation.
      if (request.params.projectId !== undefined)
        await dependencies.engine.store.project(String(request.params.projectId ?? ""));
      await dependencies.browserRuntime.setup();
      request.result = await dependencies.browserRuntime.describe(
        await dependencies.sharedBrowser.dispatch("browser.status", request.params, request.token),
      );
      break;

    case "browser.status":

    case "browser.claim":

    case "browser.release":

    case "browser.open":

    case "browser.resize":

    case "browser.frame":

    case "browser.input":

    case "browser.dialog":

    case "browser.appearance":

    case "browser.close": {
      const browserParams = await resolveBrowserScope(dependencies, request.params);
      if (
        request.input.method === "browser.status" &&
        browserParams.activityOnly === true &&
        browserParams.ownerPresentationScope === undefined &&
        browserParams.threadId === undefined &&
        typeof browserParams.projectId === "string" &&
        typeof browserParams.sessionId === "string"
      ) {
        request.result = dependencies.sharedBrowser.sessionActivity(
          browserParams.projectId,
          browserParams.sessionId,
        );
        break;
      }
      // Only paired owner RPCs may explicitly take control. Conversation
      // tools use dispatchForSession and cannot enable this option.
      request.result = await dependencies.browserRuntime.describe(
        await dependencies.sharedBrowser.dispatch(
          request.input.method,
          browserParams,
          request.token,
          {
            takeover: request.input.method === "browser.claim" && request.params.takeover === true,
          },
        ),
      );
      break;
    }

    case "browser.annotation.start":

    case "browser.annotation.hover":

    case "browser.annotation.select":

    case "browser.annotation.parent":

    case "browser.annotation.traverse":

    case "browser.annotation.clear":

    case "browser.annotation.read":

    case "browser.annotation.cancel": {
      const projectId = String(request.params.projectId ?? "");
      if (request.params.ownerPresentationScope === undefined) {
        await dependencies.engine.store.project(projectId);
        if (
          (await dependencies.featureMeta(String(request.params.sessionId ?? ""))).projectId !==
          projectId
        )
          throw new Error("Conversation belongs to another project");
      } else if (
        !projectId ||
        typeof request.params.sessionId !== "string" ||
        !request.params.sessionId
      ) {
        throw new Error("Owner browser presentation requires project and conversation identity");
      }
      request.result = await dependencies.sharedBrowser.dispatch(
        request.input.method,
        request.params,
        request.token,
      );
      break;
    }
  }
}

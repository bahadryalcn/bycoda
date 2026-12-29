import { workFolderKey } from "../domains/projects/work-visibility";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
import { loadWorkVisibility } from "./work-visibility";
export async function handleFilesRpc(
  dependencies: Pick<
    ServerBindings,
    | "fileService"
    | "nativeServicesService"
    | "workspace"
    | "transcriptImageGrants"
    | "imagePreviews"
  > &
    Partial<Pick<ServerBindings, "engine" | "desktop">>,
  request: OwnerRpcRequest,
): Promise<void> {
  switch (request.input.method) {
    case "files.read":
      request.result = await dependencies.fileService.read(request.params, request.domainContext, {
        legacy: true,
      });
      break;

    case "files.readGrant": {
      const rawPath = request.params.path;
      const source = await dependencies.workspace.streamSource(
        rawPath,
        request.readAllFiles === true,
      );
      const preview =
        request.params.preview === true
          ? await dependencies.imagePreviews.get({ ...source, resolvedPath: source.path })
          : undefined;
      const served = preview ?? source;
      const issued =
        served.size > 0
          ? dependencies.transcriptImageGrants.issue({
              kind: "project",
              principalId: request.tokenHash,
              sessionId: "",
              rawPath: rawPath as string,
              resolvedPath: served.path,
              version: served.version,
              size: served.size,
              mimeType: "application/octet-stream",
              ...(preview ? { sourceVersion: source.version } : {}),
            })
          : undefined;
      request.result = {
        ...(issued ? { streamPath: issued.streamPath, expiresAt: issued.expiresAt } : {}),
        size: served.size,
        version: source.version,
        ...(preview ? { preview: { mimeType: preview.mimeType, originalSize: source.size } } : {}),
      };
      break;
    }

    case "files.list":
      request.result = await dependencies.fileService.list(request.params, request.domainContext, {
        legacy: true,
      });
      break;

    case "files.index":
      request.result = await dependencies.fileService.index(request.params, request.domainContext, {
        legacy: true,
      });
      break;

    case "workspace.run":
      if (request.params.command === "format_text_file") {
        request.result = await dependencies.nativeServicesService.call(
          "native.services.workspace.format",
          request.params,
          request.domainContext,
          { legacy: true },
        );
        break;
      }
      const visibility =
        request.params.command === "detect_project_logo" &&
        dependencies.engine &&
        dependencies.desktop
          ? loadWorkVisibility({ engine: dependencies.engine, desktop: dependencies.desktop })
          : undefined;
      request.result =
        (await dependencies.workspace.run(
          request.params.command,
          request.params.args,
          request.tokenHash,
          undefined,
          {
            readAllFiles: request.readAllFiles === true,
            signal: request.domainContext.signal,
            ...(visibility
              ? {
                  canReadProject: async (cwd: string) => {
                    const scope = await visibility(request.domainContext);
                    return !scope || (!scope.unavailable && scope.folders.has(workFolderKey(cwd)));
                  },
                }
              : {}),
          },
        )) ?? null;
      break;

    case "files.search":
      request.result = await dependencies.fileService.search(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "files.searchContent":
      request.result = await dependencies.fileService.searchContent(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "files.create":
      request.result = await dependencies.fileService.create(
        request.params,
        request.domainContext,
        { legacy: true },
      );
      break;

    case "files.write":
      request.result = await dependencies.fileService.write(request.params, request.domainContext, {
        legacy: true,
      });
      break;
  }
}

import * as dto from "../../../src/shared/model/host-contracts/projects";
import { HostDomainRefusalError, assertDomainAuthority, type HostDomainContext } from "../context";
import {
  ProjectsCloneParamsSchema,
  ProjectsCloneProgressParamsSchema,
  cloneProgress,
  cloneRepository,
  runGitClone,
  type CloneFolderPorts,
} from "./clone";
import { createCloneJobs } from "./clone-jobs";

export type ProjectsReadOptions = { signal?: AbortSignal };
export interface ProjectDirectoryPorts {
  /** The caller decides what is concealed: a phone sees locked groups it has unlocked. */
  directory(
    context: HostDomainContext,
  ): dto.HostProjectDirectory | Promise<dto.HostProjectDirectory>;
  icons?(context: HostDomainContext): dto.HostProjectIcons | Promise<dto.HostProjectIcons>;
  browse(path: unknown): Promise<dto.HostDirectory>;
  createDirectory(
    path: unknown,
    name: unknown,
    authorize: () => Promise<void>,
  ): Promise<dto.HostDirectory>;
  /** Composition holds this callback through the actual store mutation. */
  open(
    cwd: string,
    authorize: () => Promise<boolean>,
    context: HostDomainContext,
  ): Promise<dto.HostProject>;
}

/** The store remains authoritative; transports share this read operation. */
export function createProjectsService<Project>(dependencies: {
  list: (options: ProjectsReadOptions) => readonly Project[] | Promise<readonly Project[]>;
  directoryPorts?: ProjectDirectoryPorts;
  /** Process launch and existence check for `git clone`; domains never import platform modules. */
  clonePorts?: {
    exec: Parameters<typeof runGitClone>[2]["exec"];
    folders: CloneFolderPorts;
  };
}) {
  const ports = () => {
    if (!dependencies.directoryPorts) throw new Error("Project directory access is unavailable");
    return dependencies.directoryPorts;
  };
  const runtime = () => {
    if (!dependencies.clonePorts) throw new Error("Project cloning is unavailable");
    return dependencies.clonePorts;
  };
  const jobs = createCloneJobs((path) => ports().browse(path), runtime);
  type Options = { legacy?: boolean };
  return {
    async list(options: ProjectsReadOptions = {}, context?: HostDomainContext): Promise<Project[]> {
      if (context) await assertDomainAuthority(context);
      options.signal?.throwIfAborted();
      const projects = await dependencies.list(options);
      if (context) await assertDomainAuthority(context);
      options.signal?.throwIfAborted();
      // Do not expose the store's collection for callers to reorder in place.
      return [...projects];
    },
    async directory(raw: unknown, context: HostDomainContext, options: Options = {}) {
      await assertDomainAuthority(context);
      (options.legacy
        ? dto.ProjectsEmptyParamsSchema.strip()
        : dto.ProjectsEmptyParamsSchema
      ).parse(raw);
      const result = await ports().directory(context);
      await assertDomainAuthority(context);
      return result;
    },
    async icons(raw: unknown, context: HostDomainContext, options: Options = {}) {
      await assertDomainAuthority(context);
      (options.legacy
        ? dto.ProjectsEmptyParamsSchema.strip()
        : dto.ProjectsEmptyParamsSchema
      ).parse(raw);
      const reader = ports().icons;
      const result = reader ? await reader(context) : { monograms: {}, folderIcons: {} };
      await assertDomainAuthority(context);
      return result;
    },
    async browse(raw: unknown, context: HostDomainContext, options: Options = {}) {
      await assertDomainAuthority(context);
      const params = (
        options.legacy ? dto.ProjectsBrowseParamsSchema.strip() : dto.ProjectsBrowseParamsSchema
      ).parse(raw);
      const result = await ports().browse(params.path);
      await assertDomainAuthority(context);
      return result;
    },
    async createDirectory(raw: unknown, context: HostDomainContext, options: Options = {}) {
      await assertDomainAuthority(context);
      const params = (
        options.legacy
          ? dto.ProjectsCreateDirectoryParamsSchema.strip()
          : dto.ProjectsCreateDirectoryParamsSchema
      ).parse(raw);
      const result = await ports().createDirectory(params.path, params.name, () =>
        assertDomainAuthority(context),
      );
      await assertDomainAuthority(context);
      return result;
    },
    async clone(raw: unknown, context: HostDomainContext, options: Options = {}) {
      await assertDomainAuthority(context);
      const params = (
        options.legacy ? ProjectsCloneParamsSchema.strip() : ProjectsCloneParamsSchema
      ).parse(raw);
      // Same folder vetting as projects.browse: absolute, existing directory.
      const parent = await ports().browse(params.parentPath);
      await assertDomainAuthority(context);
      // The URL and destination are validated before the ports are needed, so an invalid
      // request fails with its own message on any Host.
      const result = await cloneRepository(
        params,
        parent.path,
        (url, dest, options) =>
          runGitClone(url, dest, {
            ...options,
            exec: runtime().exec,
          }),
        // Resolved per call so a missing port cannot fail before the URL is validated.
        {
          exists: (path) => runtime().folders.exists(path),
          claim: (path) => runtime().folders.claim(path),
        },
      );
      await assertDomainAuthority(context);
      return result;
    },
    async cloneStart(raw: unknown, context: HostDomainContext) {
      await assertDomainAuthority(context);
      return jobs.start(dto.ProjectsCloneStartParamsSchema.parse(raw), context);
    },
    async cloneStatus(raw: unknown, context: HostDomainContext) {
      await assertDomainAuthority(context);
      return jobs.status(ProjectsCloneProgressParamsSchema.parse(raw).operationId, context);
    },
    async cloneCancel(raw: unknown, context: HostDomainContext) {
      await assertDomainAuthority(context);
      return jobs.cancel(ProjectsCloneProgressParamsSchema.parse(raw).operationId, context);
    },
    closeCloneJobs: jobs.close,
    async cloneProgress(raw: unknown, context: HostDomainContext) {
      await assertDomainAuthority(context);
      const params = ProjectsCloneProgressParamsSchema.strip().parse(raw);
      return { progress: cloneProgress(params.operationId) };
    },
    async open(raw: unknown, context: HostDomainContext, options: Options = {}) {
      await assertDomainAuthority(context);
      const params = (
        options.legacy ? dto.ProjectsOpenParamsSchema.strip() : dto.ProjectsOpenParamsSchema
      ).parse(raw);
      let result;
      try {
        result = await ports().open(
          params.cwd,
          async () => {
            await assertDomainAuthority(context);
            return true;
          },
          context,
        );
      } catch (error) {
        // The folder is checked before anything is recorded: a definitive refusal
        // clients can stop repeating, not an unknown outcome to reconcile.
        if (isMissingFolder(error))
          throw new HostDomainRefusalError(
            "PROJECT_FOLDER_MISSING",
            "validation",
            false,
            `Project folder not found on this machine: ${params.cwd}`,
            { cause: error },
          );
        throw error;
      }
      await assertDomainAuthority(context);
      return result;
    },
  };
}

function isMissingFolder(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

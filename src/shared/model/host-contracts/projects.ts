import { z } from "zod";
export * from "./session-layout";
export const ProjectIconGlyphSchema = z.strictObject({
  path: z.string(),
  highlight: z.string(),
});
export const ProjectMonogramSchema = z.strictObject({
  code: z.string(),
  shapePath: z.string(),
  fill: z.string(),
  ink: z.string(),
  fontSize: z.number(),
  letterSpacing: z.string().optional(),
});
export const ProjectAppearanceSchema = z.strictObject({
  color: z.string().optional(),
  icon: ProjectIconGlyphSchema.optional(),
  logo: z.string().optional(),
});
export const PROJECTS_ICONS_CAPABILITY = "projects.icons.v1";
export const ProjectIconsResultSchema = z.strictObject({
  /** Desktop-resolved solid monograms keyed by visible projectId or groupId. */
  monograms: z.record(z.string(), ProjectMonogramSchema),
  /** Desktop-resolved session folder icons keyed by visible projectId -> folderId. */
  folderIcons: z.record(z.string(), z.record(z.string(), ProjectIconGlyphSchema)),
});
export type HostProjectIcons = z.infer<typeof ProjectIconsResultSchema>;
export const HostProjectSchema = z.strictObject({
  id: z.string(),
  cwd: z.string(),
  name: z.string(),
  appearance: ProjectAppearanceSchema.optional(),
});
const layout = z.strictObject({
  folders: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      sessionIds: z.array(z.string()),
      collapsed: z.boolean(),
      ordered: z.boolean().optional(),
      parentId: z.string().optional(),
      pinned: z.boolean().optional(),
      /** Chosen folder color; absent for the default look. */
      color: z.string().optional(),
    }),
  ),
  order: z.strictObject({
    loose: z.array(z.string()).optional(),
    pinned: z.array(z.string()).optional(),
  }),
});
/** Where a nested group sits. Both are absent for a top-level group or when the parent is not in `groups`. */
const groupPlace = {
  parentId: z.string().optional(),
  /** How many of the parent's listed projects come before it. */
  memberIndex: z.number().int().nonnegative().optional(),
};
export const ProjectDirectorySchema = z.strictObject({
  version: z.literal(1),
  privacyReady: z.boolean(),
  projects: z.array(
    HostProjectSchema.extend({
      groupId: z.string().optional(),
      registered: z.boolean(),
      sessionLayout: layout.optional(),
      pinned: z.boolean().optional(),
      /** Other registered ids of the same folder (legacy path spellings) folded into this row. */
      aliasIds: z.array(z.string()).optional(),
    }),
  ),
  groups: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      color: z.string().optional(),
      collapsed: z.boolean().optional(),
      appearance: ProjectAppearanceSchema.optional(),
      ...groupPlace,
    }),
  ),
  /** Password-locked groups, name only. Their projects appear in `groups`/`projects` while this device holds a grant. */
  lockedGroups: z
    .array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        color: z.string().optional(),
        appearance: ProjectAppearanceSchema.optional(),
        ...groupPlace,
      }),
    )
    .optional(),
  /** Rail order of exactly the ids in `groups` and `lockedGroups`; sent with `lockedGroups`. */
  groupOrder: z.array(z.string()).optional(),
  /** Present only for a device that passed the hidden-list password; absent otherwise. */
  hiddenGroups: z
    .array(z.strictObject({ id: z.string(), name: z.string(), color: z.string().optional() }))
    .optional(),
});
export const HostDirectorySchema = z.strictObject({
  path: z.string(),
  parent: z.string().nullable(),
  home: z.string().optional(),
  roots: z.array(z.strictObject({ name: z.string(), path: z.string() })).optional(),
  entries: z.array(z.strictObject({ name: z.string(), path: z.string() })),
});
export const ProjectsEmptyParamsSchema = z.strictObject({});
export const ProjectsBrowseParamsSchema = z.strictObject({ path: z.string().optional() });
export const ProjectsCreateDirectoryParamsSchema = z.strictObject({
  path: z.string(),
  name: z.string(),
});
export const ProjectsOpenParamsSchema = z.strictObject({ cwd: z.string() });
export const ProjectsCloneParamsSchema = z.strictObject({
  url: z.string(),
  parentPath: z.string(),
  name: z.string().optional(),
  operationId: z.string().min(1).max(80).optional(),
});
export const ProjectsCloneProgressParamsSchema = z.strictObject({
  operationId: z.string().min(1).max(80),
});
export const ProjectsCloneResultSchema = z.strictObject({ path: z.string() });
export const ProjectsCloneProgressResultSchema = z.strictObject({
  progress: z
    .strictObject({
      state: z.enum(["running", "done", "failed"]),
      phase: z.string(),
      percent: z.number().nullable(),
    })
    .nullable(),
});
export const PROJECTS_CLONE_JOBS_CAPABILITY = "projects.clone.jobs.v1";
export const ProjectsCloneStartParamsSchema = ProjectsCloneParamsSchema.extend(
  ProjectsCloneProgressParamsSchema.shape,
);
export const ProjectsCloneStartResultSchema = ProjectsCloneResultSchema.extend(
  ProjectsCloneProgressParamsSchema.shape,
);
export const ProjectsCloneStatusResultSchema = z.strictObject({
  clone: z
    .strictObject({
      state: z.enum(["running", "done", "failed", "cancelled"]),
      phase: z.string(),
      percent: z.number().nullable(),
      receivedBytes: z.number().nullable(),
      bytesPerSecond: z.number().nullable(),
      path: z.string(),
      error: z
        .strictObject({
          code: z.enum([
            "git-missing",
            "access",
            "host-key",
            "not-found",
            "network",
            "timeout",
            "failed",
          ]),
          message: z.string(),
        })
        .nullable(),
    })
    .nullable(),
});
export const ProjectsCloneCancelResultSchema = z.strictObject({ cancelled: z.boolean() });
export type ProjectCloneStatus = NonNullable<
  z.infer<typeof ProjectsCloneStatusResultSchema>["clone"]
>;
export type HostProject = z.infer<typeof HostProjectSchema>;
export type HostDirectory = z.infer<typeof HostDirectorySchema>;
export type HostProjectDirectory = z.infer<typeof ProjectDirectorySchema>;

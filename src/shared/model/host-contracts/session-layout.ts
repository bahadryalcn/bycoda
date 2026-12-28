import { z } from "zod";

export const SESSION_LAYOUT_CAPABILITY = "projects.sessionLayout.v1";
const id = z.string().min(1).max(512);
const ids = z.array(id).max(50000);
const name = z.string().min(1).max(1024);
// The wire exporter supports length constraints. validateLayout checks the color alphabet.
const hex = z.string().min(7).max(7);
const fields = {
  parentId: id,
  pinned: z.boolean(),
  ordered: z.boolean(),
  keepEmpty: z.boolean(),
  colorIndex: z.number().int().min(0).max(8),
  customColor: hex,
  icon: id,
  background: z.strictObject({ color: hex, opacity: z.number().min(0).max(100) }),
};
const folder = z.strictObject(fields).partial().extend({ id, name, sessionIds: ids });
export const SessionLayoutSchema = z.strictObject({
  folders: z.array(folder).max(5000),
  order: z.strictObject({ loose: ids.optional(), pinned: ids.optional() }),
});
export type SessionLayout = z.infer<typeof SessionLayoutSchema>;
export type LayoutFolder = SessionLayout["folders"][number];

const edit = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), folder }),
  z.strictObject({ kind: z.literal("delete"), id, knownIds: ids.optional() }),
  z.strictObject({
    kind: z.literal("set"),
    id,
    fields: z
      .strictObject({
        name,
        parentId: fields.parentId.nullable(),
        pinned: fields.pinned.nullable(),
        ordered: fields.ordered.nullable(),
        keepEmpty: fields.keepEmpty.nullable(),
        colorIndex: fields.colorIndex.nullable(),
        customColor: hex.nullable(),
        icon: id.nullable(),
        background: fields.background.nullable(),
      })
      .partial(),
  }),
  z.strictObject({
    kind: z.literal("assign"),
    folderId: id.nullable(),
    sessionIds: ids,
    from: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("move"),
    list: z.enum(["folders", "members", "loose", "pinned"]),
    folderId: id.optional(),
    ids,
    before: id.optional(),
  }),
  z.strictObject({ kind: z.literal("forget"), list: z.enum(["loose", "pinned"]), ids }),
]);
export type LayoutEdit = z.infer<typeof edit>;
export const SessionLayoutReadSchema = z.strictObject({
  projectId: id,
  operationId: id.optional(),
});
export const SessionLayoutApplySchema = z.strictObject({
  projectId: id,
  operationId: id,
  gesture: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("import"), layout: SessionLayoutSchema, linked: z.boolean() }),
    z.strictObject({ kind: z.literal("edit"), edits: z.array(edit).min(1).max(50000) }),
  ]),
});
export const SessionLayoutResultSchema = SessionLayoutSchema.extend({
  revision: z.number().int().nonnegative(),
  applied: z.boolean().optional(),
});
export type LayoutRequest = z.infer<typeof SessionLayoutApplySchema>;
export type LayoutResult = z.infer<typeof SessionLayoutResultSchema>;

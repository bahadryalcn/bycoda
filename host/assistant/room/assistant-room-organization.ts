import { z } from "zod";

const id = z.string().min(1).max(300);
const page = {
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  memberOffset: z.number().int().nonnegative().optional(),
};
const read = z.strictObject(page);
const patch = z.strictObject({
  requestId: id,
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  change: z.record(z.string(), z.unknown()),
});
const status = z.strictObject({
  requestId: id,
  originalInput: z.record(z.string(), z.unknown()).optional(),
  ...page,
});

/**
 * The organization as the assistant reads it. The lists of icons and colors are longer than a small
 * project, and a long result is read from its start: what the project holds comes first, and an
 * icon needs only the ID that a change takes.
 */
export function organizationForAssistant(snapshot: unknown): unknown {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return snapshot;
  const { appearanceOptions, ...project } = snapshot as Record<string, unknown>;
  if (!appearanceOptions || typeof appearanceOptions !== "object") return snapshot;
  const { icons } = appearanceOptions as { icons?: unknown };
  return {
    ...project,
    appearanceOptions: {
      ...appearanceOptions,
      ...(Array.isArray(icons) ? { icons: icons.map((icon) => icon?.id ?? icon) } : {}),
    },
  };
}

/** Parse before a target is captured; never let input choose a cwd or issuer. */
export function validateRoomOrganization(
  action: string,
  input: Record<string, unknown>,
  requestId: string,
) {
  if (action === "projects.organization.read") return read.parse(input);
  if (action === "projects.organization.status") return status.parse(input);
  if (action !== "projects.organization.patch")
    throw new Error("Unsupported Room organization action.");
  const result = patch.parse(input);
  if (result.requestId !== requestId) throw new Error("Organization operation identity changed.");
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 32768)
    throw new Error("Organization operation input is too large.");
  return result;
}

import type { McpMedia, MediaPart } from "./tool-media";

// Only the original, authorized receipt can resolve a non-inline attachment.
// Retain no session IDs, file paths or resource URIs.
const entries: { ref: WeakRef<McpMedia>; size: number; data: WeakMap<McpMedia, MediaPart> }[] = [];
let bytes = 0;
export function retainMedia(item: McpMedia, part: MediaPart) {
  const size = part.data.length;
  if (size > 4 * 1024 * 1024) return;
  while (entries.length >= 32 || bytes + size > 16 * 1024 * 1024) bytes -= entries.shift()!.size;
  entries.push({ ref: new WeakRef(item), size, data: new WeakMap([[item, part]]) });
  bytes += size;
}
export function resolveMedia(item: McpMedia) {
  return item.part ?? entries.find((entry) => entry.ref.deref() === item)?.data.get(item);
}

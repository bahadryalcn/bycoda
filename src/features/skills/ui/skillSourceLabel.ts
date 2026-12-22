import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import type { DiscoveredSkill } from "../../../platform/tauri/fs";

/** The name a person knows a skill source by; never the stored id. */
export function skillSourceLabel(source: DiscoveredSkill["source"] | (string & {})): string {
  if (source === "agents") return ".agents/skills";
  if (source === "bycoda") return PRODUCT_IDENTITY.displayName;
  return HARNESS_TITLE[source as HarnessId] ?? source;
}

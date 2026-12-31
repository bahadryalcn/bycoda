import { BrandMark } from "../../../shared/ui/BrandMark";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { Folder } from "../../../shared/ui/icons";
import type { DiscoveredSkill } from "../../../platform/tauri/fs";

/** The folder or provider a skill comes from, as an icon that names itself on hover. */
export function SkillSourceMark({
  source,
  label,
}: {
  source: DiscoveredSkill["source"];
  label: string;
}) {
  return (
    <Tooltip label={label} asChild>
      <span className="inline-flex shrink-0" aria-hidden="true">
        {source === "agents" ? (
          <Folder className="icon-md" strokeWidth={1.5} aria-hidden />
        ) : source === "bycoda" ? (
          <BrandMark variant="smallMark" className="icon-md" />
        ) : (
          <HarnessIcon harness={source} />
        )}
      </span>
    </Tooltip>
  );
}

import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { normalizeHex } from "../../../shared/lib/colorUtils";
import { ColorPickerPopover, ColorSwatchRow } from "../../../shared/ui/ColorPickerPopover";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ProjectIconPicker } from "../../projects/public/ProjectIconPicker";
import { RailBackgroundControls } from "../../projects/public/RailBackgroundControls";
import { TAB_GROUP_COLORS, type RailBackground } from "../../workspace/public/tabGroups";
import { folderAccent, type SessionFolder } from "../model/sessionFolders";

export function SessionFolderAppearanceMenu({
  folder,
  onColor,
  onCustomColor,
  onIcon,
  onBackground,
}: {
  folder: SessionFolder;
  onColor: (value: number | null) => void;
  onCustomColor: (value: string) => void;
  onIcon: (value: string | null) => void;
  onBackground: (value: RailBackground | undefined) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState<"color" | "icon" | null>(null);
  const accent = folderAccent(folder.colorIndex, folder.customColor);
  const color = normalizeHex(accent ?? TAB_GROUP_COLORS[0]);
  return (
    <div className="flex flex-col gap-1.5 px-1 py-1">
      <ColorSwatchRow
        className="grid grid-cols-5 justify-items-center gap-1"
        colors={TAB_GROUP_COLORS}
        colorIndex={folder.colorIndex}
        customColor={folder.customColor}
        customPickerOpen={expanded === "color"}
        onPickIndex={(index) => {
          setExpanded(null);
          onColor(index === 0 ? null : index);
        }}
        onToggleCustom={() => setExpanded(expanded === "color" ? null : "color")}
      />
      {expanded === "color" ? <ColorPickerPopover value={color} onChange={onCustomColor} /> : null}
      <Disclosure
        variant="step"
        summary={t("Icon")}
        open={expanded === "icon"}
        chevron="end"
        onOpenChange={(open) => setExpanded(open ? "icon" : null)}
        onKeyDown={(event) => {
          // Let the summary activate without the surrounding menu picking its active item.
          if (
            (event.key === "Enter" || event.key === " ") &&
            event.target instanceof HTMLElement &&
            event.target.tagName === "SUMMARY"
          )
            event.stopPropagation();
        }}
      >
        {expanded === "icon" ? (
          <ProjectIconPicker
            folder
            project={folder.id}
            name={folder.icon ?? null}
            color={accent}
            onPick={onIcon}
          />
        ) : null}
      </Disclosure>
      <RailBackgroundControls
        value={{ header: folder.background }}
        headerLabel={t("Group header")}
        color={color}
        group={false}
        onChange={({ header }) => onBackground(header)}
      />
    </div>
  );
}

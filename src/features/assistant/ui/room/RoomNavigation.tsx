import { t } from "../../../../shared/i18n";
import { TabStrip } from "../../../../shared/ui/Tabs";
import {
  CalendarDays,
  MessageMultiple,
  File,
  Brain,
  Clock,
  PanelTop,
  type IconComponent,
} from "../../../../shared/ui/icons";
import styles from "./RoomTabs.module.css";
import { viewLabel, type View } from "./assistantRoomHelpers";

export type RoomNavBadges = Partial<Record<View, { count?: number; countLabel?: string }>>;

export const ROOM_SECTIONS: readonly { value: View; icon: IconComponent }[] = [
  { value: "Today", icon: CalendarDays },
  { value: "Sessions", icon: PanelTop },
  { value: "Conversations", icon: MessageMultiple },
  { value: "Notes", icon: File },
  { value: "Memory", icon: Brain },
  { value: "History", icon: Clock },
];

/** One strip for every Room destination; a view never needs a second tab row. */
export function RoomNavigation({
  view,
  onChange,
  badges,
}: {
  view: View;
  onChange: (view: View) => void;
  badges?: RoomNavBadges;
}) {
  return (
    <div className={styles.primary}>
      <TabStrip
        label={t("Room sections")}
        value={view}
        onValueChange={onChange}
        controls="assistant-content"
        scroll="auto"
        scrollbar="hidden"
        items={ROOM_SECTIONS.map(({ value, icon: Icon }) => {
          const badge = badges?.[value];
          const count = badge?.count && badge.count > 0 ? badge.count : undefined;
          return {
            value,
            label: viewLabel(value),
            icon: <Icon />,
            count,
            countLabel: count !== undefined ? badge?.countLabel : undefined,
          };
        })}
      />
    </div>
  );
}

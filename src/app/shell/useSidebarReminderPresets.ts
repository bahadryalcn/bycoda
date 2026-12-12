import { createElement, useLayoutEffect, useState } from "react";
import { useFormat, useT } from "../../shared/i18n";
import { useMinuteNow } from "../../shared/hooks/useMinuteNow";
import { Calendar, Clock } from "../../shared/ui/icons";
import { sessionReminderPresets } from "../../features/sessions/ui/sessionReminderPresets";

function withReminderPresetIcons(presets: ReturnType<typeof sessionReminderPresets>) {
  return presets.map((item) => ({
    ...item,
    icon: createElement(
      item.id === "reminder:tomorrow" || item.id === "reminder:next-week" ? Calendar : Clock,
      { className: "icon-sm", strokeWidth: 1.5 },
    ),
  }));
}

export function useSidebarReminderPresets(open: boolean) {
  const t = useT();
  const { formatDate } = useFormat();
  const minute = useMinuteNow(open);
  const [presets, setPresets] = useState<ReturnType<typeof sessionReminderPresets>>([]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sample the wall clock before the menu paints and refresh labels at minute boundaries.
  useLayoutEffect(() => {
    if (open) setPresets(withReminderPresetIcons(sessionReminderPresets(t, formatDate)));
  }, [open, minute, t, formatDate]);
  return presets;
}

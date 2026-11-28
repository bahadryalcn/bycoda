/** Public workspace contract; exports stay explicit to preserve load isolation. */
export {
  TAB_GROUP_LOGOS_CHANGED,
  getTabGroupLogosSnapshot,
  railBackgroundColor,
  loadRailBackgrounds,
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupLogos,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupLogo,
  resolveTabGroupLogoWith,
  resolveTabGroupMascot,
  tabGroupLogoDisplayRevision,
  useResolvedTabGroupLogo,
} from "../model/tabGroups";

/** Public connections contract; exports stay explicit to preserve load isolation. */
export { isSettingsHostSelectable } from "../model/settingsHosts";
export {
  SettingsHostFailure,
  SettingsHostNotice,
  SettingsHostPicker,
  useSettingsHostScope,
  type SettingsHostScope,
} from "../ui/SettingsHostScope";

import { isTauri } from "@tauri-apps/api/core";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { t } from "../../../shared/i18n/core";

/**
 * Keys only dictation accepts: Caps Lock, or two or more modifiers with no other key.
 * They work because dictation starts after a hold; a normal command runs on the key press.
 */
const HOLD_COMMAND = "Voice: Dictate";
const CAPS_LOCK = "CapsLock";
const MODIFIERS = ["Command", "Control", "Option", "Shift"] as const;

type ModifierState = Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function acceptsHoldKey(command: string): boolean {
  return command === HOLD_COMMAND;
}

/** `CapsLock` or modifiers in stored order, or null for any other spelling. */
export function canonicalHoldKey(value: string): string | null {
  if (value === CAPS_LOCK) return value;
  const parts = value.split("+");
  const known = MODIFIERS.filter((modifier) => parts.includes(modifier));
  return parts.length >= 2 && known.length === parts.length ? known.join("+") : null;
}

/** The stored form of the modifiers an event holds, or null for fewer than two. */
export function holdKeyFromModifiers(event: ModifierState): string | null {
  const parts = [
    event.metaKey && "Command",
    event.ctrlKey && "Control",
    event.altKey && "Option",
    event.shiftKey && "Shift",
  ].filter(Boolean);
  return parts.length >= 2 ? parts.join("+") : null;
}

/**
 * Windows handles these before the window can: Caps Lock would change its light, and Win
 * would open the Start menu. The app needs its own listener for them.
 */
export function holdKeyNeedsListener(value: string): boolean {
  return value === CAPS_LOCK || (canonicalHoldKey(value)?.split("+").includes("Command") ?? false);
}

/** Why this computer cannot use the key, or null when it can. */
export function holdKeyProblem(value: string): string | null {
  if (!holdKeyNeedsListener(value) || (IS_WIN && isTauri())) return null;
  if (value === CAPS_LOCK)
    return IS_MAC
      ? t("macOS does not report when Caps Lock is released. Choose two modifier keys, such as ⌃⌥.")
      : t("Caps Lock works only in the Windows app.");
  return IS_MAC ? null : t("Combinations with the Win key work only in the Windows app.");
}

/** Key names as shown to the owner, or null when `value` is not a hold key. */
export function holdKeyLabel(value: string): string | null {
  const key = canonicalHoldKey(value);
  if (!key) return null;
  if (key === CAPS_LOCK) return "Caps Lock";
  const names: Record<string, string> = IS_MAC
    ? { Command: "⌘", Control: "⌃", Option: "⌥", Shift: "⇧" }
    : { Command: "Win", Control: "Ctrl", Option: "Alt", Shift: "Shift" };
  // Ctrl+Win is the usual Windows order; the stored order starts with Command.
  const order = IS_MAC ? MODIFIERS : (["Control", "Command", "Option", "Shift"] as const);
  const parts = key.split("+");
  return order
    .filter((part) => parts.includes(part))
    .map((part) => names[part])
    .join(IS_MAC ? "" : "+");
}

/** Commands whose shortcuts start with these modifiers. Pressing their last key cancels a hold. */
export function commandsSharingHoldKey(
  value: string,
  owners: ReadonlyMap<string, string>,
): string[] {
  const key = canonicalHoldKey(value);
  if (!key || key === CAPS_LOCK) return [];
  const prefix = `${key}+`;
  return [
    ...new Set(
      [...owners]
        .filter(([chord]) => chord.startsWith(prefix) && !chord.slice(prefix.length).includes("+"))
        .map(([, command]) => command),
    ),
  ];
}

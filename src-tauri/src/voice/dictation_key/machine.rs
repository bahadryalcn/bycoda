//! Press and hold detection for the dictation key. No OS calls and no clock: the
//! listener passes each key class and the time in milliseconds. It keeps only which
//! modifiers are down and the state of the trigger, never other keys.

/// Physical modifier keys, one bit each, so left and right releases stay apart.
pub(super) const SHIFT: u8 = 0b0000_0011;
pub(super) const CONTROL: u8 = 0b0000_1100;
pub(super) const OPTION: u8 = 0b0011_0000;
pub(super) const SUPER: u8 = 0b1100_0000;

/// Longer than the slowest keyboard repeat delay. A key-down this long after the last one
/// is a new press whose release was never seen (lock screen, elevated window, unplugging).
const MISSED_RELEASE_MS: u64 = 2_500;
/// A hold reported this late (after sleep or a stall) is no longer the owner's gesture.
const LATE_HOLD_MS: u64 = 2_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Trigger {
    CapsLock,
    /// Modifier groups that must be down together, with no other key.
    Modifiers(u8),
    /// The settings recorder: keeps Caps Lock and the Start menu quiet while it records.
    Record,
}

impl Trigger {
    /// `CapsLock`, `Record` or modifiers with Super, such as `Command+Control`. Other
    /// keys reach the window as ordinary events and need no listener.
    pub(super) fn parse(value: &str) -> Option<Self> {
        match value {
            "CapsLock" => return Some(Self::CapsLock),
            "Record" => return Some(Self::Record),
            _ => {}
        }
        let mut groups = 0;
        let mut count = 0;
        for part in value.split('+') {
            let group = match part {
                "Command" => SUPER,
                "Control" => CONTROL,
                "Option" => OPTION,
                "Shift" => SHIFT,
                _ => return None,
            };
            if groups & group != 0 {
                return None;
            }
            groups |= group;
            count += 1;
        }
        (count >= 2 && groups & SUPER != 0).then_some(Self::Modifiers(groups))
    }

    fn uses_caps(self) -> bool {
        !matches!(self, Self::Modifiers(_))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Key {
    CapsLock,
    /// One physical modifier bit.
    Modifier(u8),
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Signal {
    /// The key went down. It may turn dictation off, never on.
    Press,
    /// The key was held long enough to turn dictation on.
    Hold,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Outcome {
    pub(super) signal: Option<Signal>,
    /// Keep this event from Windows, so Caps Lock and its light do not change.
    pub(super) swallow: bool,
    /// Send an unassigned key before this Win release, so the Start menu stays closed.
    pub(super) mask: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Idle,
    Waiting {
        since: u64,
    },
    /// Reported or cancelled; nothing happens until the trigger is released.
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Caps {
    Up,
    /// Windows never saw this press, so it must not see its repeats or release either.
    Swallowed {
        last: u64,
    },
    /// Pressed before the listener started; Windows owns the whole press.
    Foreign {
        last: u64,
    },
}

pub(super) struct Machine {
    trigger: Trigger,
    hold_ms: u64,
    phase: Phase,
    held: u8,
    caps: Caps,
    start_menu: bool,
}

fn groups(held: u8) -> u8 {
    [SHIFT, CONTROL, OPTION, SUPER]
        .into_iter()
        .filter(|group| held & group != 0)
        .fold(0, |all, group| all | group)
}

impl Machine {
    /// `held` and `caps_down` describe keys that were already down: they start no gesture.
    pub(super) fn new(
        trigger: Trigger,
        hold_ms: u64,
        held: u8,
        caps_down: bool,
        now: u64,
    ) -> Self {
        Self {
            trigger,
            hold_ms,
            phase: if held != 0 || caps_down {
                Phase::Done
            } else {
                Phase::Idle
            },
            held,
            caps: if caps_down {
                Caps::Foreign { last: now }
            } else {
                Caps::Up
            },
            start_menu: false,
        }
    }

    /// New settings never turn a key that is already down into a gesture.
    pub(super) fn reconfigure(&mut self, trigger: Trigger, hold_ms: u64) {
        self.trigger = trigger;
        self.hold_ms = hold_ms;
        self.interrupt();
    }

    /// Focus or session changed: forget the gesture, but still finish a swallowed press.
    pub(super) fn interrupt(&mut self) {
        self.phase = if self.held == 0 && self.caps == Caps::Up {
            Phase::Idle
        } else {
            Phase::Done
        };
    }

    /// Replaces the remembered modifiers with the ones that are really down, so a release
    /// that was never seen cannot complete a combination later.
    pub(super) fn sync_modifiers(&mut self, held: u8) {
        self.held = held;
        if held & SUPER == 0 {
            self.start_menu = false;
        }
        if matches!(self.trigger, Trigger::Modifiers(_)) && held == 0 {
            self.phase = Phase::Idle;
        }
    }

    /// Whether the hook must stay for a swallowed Caps Lock press that is still down.
    pub(super) fn owes_release(&self, now: u64) -> bool {
        matches!(self.caps, Caps::Swallowed { last } if now.saturating_sub(last) < MISSED_RELEASE_MS)
    }

    pub(super) fn waiting(&self) -> bool {
        matches!(self.phase, Phase::Waiting { .. })
    }

    /// `active`: a bycoda window is in front and the listener is on. Otherwise nothing is
    /// reported, and only a press that is already swallowed stays swallowed.
    pub(super) fn key(&mut self, key: Key, down: bool, now: u64, active: bool) -> Outcome {
        if !active {
            self.interrupt();
        }
        match key {
            Key::CapsLock => self.caps_lock(down, now, active),
            Key::Modifier(bit) => self.modifier(bit, down, now, active),
            Key::Other => {
                if down && (self.waiting() || self.held != 0) {
                    self.phase = Phase::Done;
                }
                Outcome::default()
            }
        }
    }

    fn caps_lock(&mut self, down: bool, now: u64, active: bool) -> Outcome {
        let swallowed = matches!(self.caps, Caps::Swallowed { .. });
        if !down {
            self.caps = Caps::Up;
            if self.trigger.uses_caps() {
                self.phase = Phase::Idle;
            }
            return Outcome {
                swallow: swallowed,
                ..Outcome::default()
            };
        }
        let repeat = match self.caps {
            Caps::Up => false,
            Caps::Swallowed { last } | Caps::Foreign { last } => {
                now.saturating_sub(last) < MISSED_RELEASE_MS
            }
        };
        if repeat {
            self.caps = if swallowed {
                Caps::Swallowed { last: now }
            } else {
                Caps::Foreign { last: now }
            };
            return Outcome {
                swallow: swallowed,
                ..Outcome::default()
            };
        }
        if !self.trigger.uses_caps() || !active {
            self.caps = Caps::Foreign { last: now };
            self.phase = Phase::Done;
            return Outcome::default();
        }
        self.caps = Caps::Swallowed { last: now };
        // Shift+Caps Lock and similar never start or stop dictation, but stay quiet too.
        let signal = (self.held == 0).then_some(Signal::Press);
        self.phase = if signal.is_some() && self.trigger == Trigger::CapsLock {
            Phase::Waiting { since: now }
        } else {
            Phase::Done
        };
        Outcome {
            signal,
            swallow: true,
            mask: false,
        }
    }

    fn modifier(&mut self, bit: u8, down: bool, now: u64, active: bool) -> Outcome {
        if down {
            let repeat = self.held & bit != 0;
            self.held |= bit;
            return self.modifier_down(bit, repeat, now, active);
        }
        self.held &= !bit;
        // Only a combination that was completed keeps the Start menu closed.
        let mask = active && bit & SUPER != 0 && self.start_menu;
        if self.held & SUPER == 0 {
            self.start_menu = false;
        }
        if let Trigger::Modifiers(_) = self.trigger {
            if self.held == 0 {
                self.phase = Phase::Idle;
            } else if self.phase != Phase::Idle {
                self.phase = Phase::Done;
            }
        }
        Outcome {
            mask,
            ..Outcome::default()
        }
    }

    fn modifier_down(&mut self, bit: u8, repeat: bool, now: u64, active: bool) -> Outcome {
        match self.trigger {
            Trigger::CapsLock => {
                if self.waiting() {
                    self.phase = Phase::Done;
                }
            }
            Trigger::Record => self.start_menu |= active && bit & SUPER != 0,
            Trigger::Modifiers(wanted) => {
                let now_down = groups(self.held);
                if now_down == wanted {
                    self.start_menu |= active;
                    if active && !repeat && self.phase == Phase::Idle {
                        self.phase = Phase::Waiting { since: now };
                        return Outcome {
                            signal: Some(Signal::Press),
                            ..Outcome::default()
                        };
                    }
                } else if now_down & !wanted != 0 {
                    self.phase = Phase::Done;
                }
            }
        }
        Outcome::default()
    }

    /// Reports the hold once it is long enough. `available` is false when bycoda is not in
    /// front, the desktop is locked or the modifiers are no longer down: then it is dropped.
    pub(super) fn tick(&mut self, now: u64, available: bool) -> Option<Signal> {
        let Phase::Waiting { since } = self.phase else {
            return None;
        };
        let elapsed = now.saturating_sub(since);
        if elapsed < self.hold_ms {
            return None;
        }
        self.phase = Phase::Done;
        (available && elapsed < self.hold_ms + LATE_HOLD_MS).then_some(Signal::Hold)
    }

    /// Whether the modifiers that are really down still match the trigger.
    pub(super) fn matches_modifiers(&self, held: u8) -> bool {
        match self.trigger {
            Trigger::Modifiers(wanted) => groups(held) == wanted,
            _ => held == 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const L_SHIFT: u8 = 0b0000_0001;
    const L_CONTROL: u8 = 0b0000_0100;
    const R_CONTROL: u8 = 0b0000_1000;
    const L_WIN: u8 = 0b0100_0000;
    const HOLD: u64 = 400;

    fn machine(trigger: Trigger) -> Machine {
        Machine::new(trigger, HOLD, 0, false, 0)
    }
    fn caps() -> Machine {
        machine(Trigger::CapsLock)
    }
    fn chord() -> Machine {
        machine(Trigger::Modifiers(CONTROL | SUPER))
    }
    fn press(machine: &mut Machine, key: Key, now: u64) -> Outcome {
        machine.key(key, true, now, true)
    }
    fn release(machine: &mut Machine, key: Key, now: u64) -> Outcome {
        machine.key(key, false, now, true)
    }

    #[test]
    fn only_keys_the_window_cannot_handle_use_the_listener() {
        assert_eq!(Trigger::parse("CapsLock"), Some(Trigger::CapsLock));
        assert_eq!(
            Trigger::parse("Command+Control"),
            Some(Trigger::Modifiers(CONTROL | SUPER))
        );
        for value in [
            "",
            "Command",
            "Control+Shift",
            "Command+Command",
            "Command+KeyM",
        ] {
            assert_eq!(Trigger::parse(value), None, "{value}");
        }
    }

    #[test]
    fn a_hold_reports_once_and_release_keeps_it() {
        let mut key = caps();
        assert_eq!(
            press(&mut key, Key::CapsLock, 0),
            Outcome {
                signal: Some(Signal::Press),
                swallow: true,
                mask: false
            }
        );
        assert_eq!(key.tick(HOLD - 1, true), None);
        assert_eq!(key.tick(HOLD, true), Some(Signal::Hold));
        assert_eq!(key.tick(HOLD * 2, true), None);
        let up = release(&mut key, Key::CapsLock, 900);
        assert!(up.swallow);
        assert_eq!(up.signal, None);
        // The second press is reported, so the window can turn dictation off.
        assert_eq!(
            press(&mut key, Key::CapsLock, 5_000).signal,
            Some(Signal::Press)
        );
    }

    #[test]
    fn a_short_press_only_reports_the_press_and_never_changes_caps_lock() {
        let mut key = caps();
        assert!(press(&mut key, Key::CapsLock, 0).swallow);
        assert!(release(&mut key, Key::CapsLock, 100).swallow);
        assert_eq!(key.tick(HOLD, true), None);
    }

    #[test]
    fn repeats_are_quiet_and_swallowed() {
        let mut key = caps();
        press(&mut key, Key::CapsLock, 0);
        for now in (1_000..8_000).step_by(1_000) {
            let repeat = press(&mut key, Key::CapsLock, now);
            assert_eq!(repeat.signal, None);
            assert!(repeat.swallow);
        }
    }

    #[test]
    fn another_key_cancels_the_hold_until_release() {
        for mut key in [caps(), chord()] {
            let trigger: &[Key] = if key.trigger == Trigger::CapsLock {
                &[Key::CapsLock]
            } else {
                &[Key::Modifier(L_CONTROL), Key::Modifier(L_WIN)]
            };
            for part in trigger {
                press(&mut key, *part, 0);
            }
            assert!(key.waiting());
            assert_eq!(press(&mut key, Key::Other, 100), Outcome::default());
            assert_eq!(key.tick(HOLD, true), None);
        }
    }

    #[test]
    fn a_missed_release_ends_with_the_next_press() {
        let mut key = caps();
        press(&mut key, Key::CapsLock, 0);
        key.tick(HOLD, true);
        // No release arrives: the keyboard was unplugged or an elevated window took it.
        assert!(key.owes_release(1_000));
        assert!(!key.owes_release(MISSED_RELEASE_MS));
        assert_eq!(
            press(&mut key, Key::CapsLock, 10_000).signal,
            Some(Signal::Press)
        );
    }

    #[test]
    fn a_hold_is_dropped_when_the_session_is_unavailable_or_the_report_is_late() {
        let mut key = caps();
        press(&mut key, Key::CapsLock, 0);
        assert_eq!(key.tick(HOLD, false), None);
        assert_eq!(key.tick(HOLD + 1, true), None);

        let mut key = caps();
        press(&mut key, Key::CapsLock, 0);
        assert_eq!(key.tick(60_000, true), None);
    }

    #[test]
    fn focus_loss_forgets_the_gesture_but_finishes_a_swallowed_press() {
        let mut key = caps();
        press(&mut key, Key::CapsLock, 0);
        key.interrupt();
        assert_eq!(key.tick(HOLD, true), None);
        // Windows never saw the press, so it must not see its repeats or release.
        assert!(key.key(Key::CapsLock, true, 500, false).swallow);
        assert!(key.key(Key::CapsLock, false, 600, false).swallow);
        // A whole press in another app belongs to that app.
        assert_eq!(
            key.key(Key::CapsLock, true, 700, false),
            Outcome::default()
        );
        // Returning to bycoda while it is still down starts nothing.
        assert_eq!(
            key.key(Key::CapsLock, true, 800, true),
            Outcome::default()
        );
        assert_eq!(key.tick(2_000, true), None);
    }

    #[test]
    fn keys_that_were_already_down_start_nothing() {
        let mut key = Machine::new(Trigger::CapsLock, HOLD, 0, true, 0);
        assert_eq!(press(&mut key, Key::CapsLock, 100), Outcome::default());
        assert!(!release(&mut key, Key::CapsLock, 200).swallow);
        assert!(press(&mut key, Key::CapsLock, 300).swallow);

        let trigger = Trigger::Modifiers(CONTROL | SUPER);
        let mut key = Machine::new(trigger, HOLD, L_CONTROL, false, 0);
        assert_eq!(press(&mut key, Key::Modifier(L_WIN), 100).signal, None);
        assert_eq!(key.tick(HOLD * 2, true), None);
    }

    #[test]
    fn new_settings_never_start_a_gesture_from_a_held_key() {
        let mut key = caps();
        press(&mut key, Key::CapsLock, 0);
        key.reconfigure(Trigger::CapsLock, 200);
        assert_eq!(key.tick(HOLD, true), None);
        assert!(press(&mut key, Key::CapsLock, 500).swallow);
        assert!(release(&mut key, Key::CapsLock, 600).swallow);
    }

    #[test]
    fn a_combination_needs_exactly_its_modifiers() {
        let mut key = chord();
        assert_eq!(
            press(&mut key, Key::Modifier(L_CONTROL), 0),
            Outcome::default()
        );
        assert_eq!(
            press(&mut key, Key::Modifier(L_WIN), 10).signal,
            Some(Signal::Press)
        );
        assert_eq!(press(&mut key, Key::Modifier(L_WIN), 300).signal, None);
        assert_eq!(key.tick(10 + HOLD, true), Some(Signal::Hold));

        let mut key = chord();
        for bit in [L_SHIFT, L_CONTROL, L_WIN] {
            assert_eq!(press(&mut key, Key::Modifier(bit), 0).signal, None);
        }
        // Releasing Shift must not turn what is left into the trigger.
        release(&mut key, Key::Modifier(L_SHIFT), 50);
        assert_eq!(press(&mut key, Key::Modifier(L_WIN), 60).signal, None);
        assert_eq!(key.tick(HOLD * 2, true), None);
        // After everything is released it works again.
        release(&mut key, Key::Modifier(L_CONTROL), 900);
        release(&mut key, Key::Modifier(L_WIN), 910);
        press(&mut key, Key::Modifier(R_CONTROL), 1_000);
        assert_eq!(
            press(&mut key, Key::Modifier(L_WIN), 1_010).signal,
            Some(Signal::Press)
        );
    }

    #[test]
    fn only_a_completed_combination_keeps_the_start_menu_closed() {
        let mut key = chord();
        press(&mut key, Key::Modifier(L_WIN), 0);
        assert!(!release(&mut key, Key::Modifier(L_WIN), 50).mask);
        press(&mut key, Key::Modifier(L_CONTROL), 100);
        press(&mut key, Key::Modifier(L_WIN), 110);
        release(&mut key, Key::Modifier(L_CONTROL), 150);
        assert!(release(&mut key, Key::Modifier(L_WIN), 160).mask);
        press(&mut key, Key::Modifier(L_WIN), 1_000);
        assert!(!release(&mut key, Key::Modifier(L_WIN), 1_050).mask);
    }

    #[test]
    fn a_modifier_release_that_was_never_seen_cannot_complete_a_combination() {
        let mut key = chord();
        // Win+L locks the computer and its releases go to the lock screen.
        press(&mut key, Key::Modifier(L_WIN), 0);
        press(&mut key, Key::Other, 10);
        key.sync_modifiers(0);
        assert_eq!(
            press(&mut key, Key::Modifier(L_CONTROL), 60_000).signal,
            None
        );
        assert_eq!(key.tick(61_000, true), None);
        assert!(!key.matches_modifiers(L_CONTROL));
        assert!(key.matches_modifiers(R_CONTROL | L_WIN));
    }

    #[test]
    fn caps_lock_with_a_modifier_stays_quiet_without_a_gesture() {
        let mut key = caps();
        press(&mut key, Key::Modifier(L_SHIFT), 0);
        assert_eq!(
            press(&mut key, Key::CapsLock, 10),
            Outcome {
                signal: None,
                swallow: true,
                mask: false
            }
        );
        assert_eq!(key.tick(HOLD * 2, true), None);
    }

    #[test]
    fn the_recorder_reports_caps_lock_and_never_a_hold() {
        let mut key = machine(Trigger::Record);
        assert!(press(&mut key, Key::CapsLock, 0).swallow);
        assert_eq!(key.tick(HOLD * 2, true), None);
        release(&mut key, Key::CapsLock, 100);
        press(&mut key, Key::Modifier(L_WIN), 200);
        assert!(release(&mut key, Key::Modifier(L_WIN), 250).mask);
        // Other combinations pass through unchanged.
        press(&mut key, Key::Modifier(L_CONTROL), 300);
        assert_eq!(press(&mut key, Key::Other, 310), Outcome::default());
    }
}

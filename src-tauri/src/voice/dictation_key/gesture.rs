use super::machine::{Signal, CONTROL, OPTION, SHIFT, SUPER};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Chord {
    pub(super) modifiers: u8,
    pub(super) key: Option<u16>,
}

impl Chord {
    pub(super) fn parse(value: &str) -> Option<Self> {
        let mut chord = Self {
            modifiers: 0,
            key: None,
        };
        for part in value.split('+') {
            let group = match part.to_ascii_lowercase().as_str() {
                "command" | "meta" => SUPER,
                "control" | "ctrl" | "mod" => CONTROL,
                "option" | "alt" => OPTION,
                "shift" => SHIFT,
                key if chord.key.is_none() => {
                    chord.key = Some(virtual_key(key)?);
                    continue;
                }
                _ => return None,
            };
            if chord.modifiers & group != 0 || chord.key.is_some() {
                return None;
            }
            chord.modifiers |= group;
        }
        // Leave the Windows shell's key shortcuts and secure attention sequences alone.
        match (chord.modifiers, chord.key) {
            (0, None) => None,
            (mods, Some(_)) if mods & SUPER != 0 => None,
            (mods, Some(0x2e)) if mods & CONTROL != 0 && mods & OPTION != 0 => None,
            (mods, Some(0x09 | 0x1b | 0x20 | 0x73)) if mods & OPTION != 0 => None,
            (mods, Some(0x1b)) if mods & CONTROL != 0 => None,
            (_, Some(0x7b)) => None,
            _ => Some(chord),
        }
    }

    fn matches(self, held: u8, key_down: bool) -> bool {
        [SHIFT, CONTROL, OPTION, SUPER]
            .iter()
            .all(|group| (held & group != 0) == (self.modifiers & group != 0))
            && (self.key.is_none() || key_down)
    }
}

// The WebView saves physical KeyboardEvent.code names. Map those positions
// through the active layout, not the character printed on a US keyboard.
fn physical_key(code: &str) -> Option<u16> {
    let scan = match code {
        "backquote" => 0x29,
        "minus" => 0x0c,
        "equal" => 0x0d,
        "bracketleft" => 0x1a,
        "bracketright" => 0x1b,
        "backslash" => 0x2b,
        "semicolon" => 0x27,
        "quote" => 0x28,
        "comma" => 0x33,
        "period" => 0x34,
        "slash" => 0x35,
        _ => {
            let (row, start, name) = if let Some(name) = code.strip_prefix("digit") {
                ("1234567890", 0x02, name)
            } else {
                let name = code.strip_prefix("key")?;
                if "qwertyuiop".contains(name) {
                    ("qwertyuiop", 0x10, name)
                } else if "asdfghjkl".contains(name) {
                    ("asdfghjkl", 0x1e, name)
                } else {
                    ("zxcvbnm", 0x2c, name)
                }
            };
            if name.len() != 1 {
                return None;
            }
            start + row.find(name)? as u32
        }
    };
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{
            Input::KeyboardAndMouse::{GetKeyboardLayout, MapVirtualKeyExW, MAPVK_VSC_TO_VK_EX},
            WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
        };
        let vk = unsafe {
            let thread = GetWindowThreadProcessId(GetForegroundWindow(), std::ptr::null_mut());
            MapVirtualKeyExW(scan, MAPVK_VSC_TO_VK_EX, GetKeyboardLayout(thread))
        };
        (vk != 0).then_some(vk as u16)
    }
    #[cfg(not(windows))]
    {
        // This module is compiled outside Windows only for the gesture tests.
        let _ = scan;
        None
    }
}

fn virtual_key(key: &str) -> Option<u16> {
    match key.as_bytes() {
        [letter @ b'a'..=b'z'] => return Some(u16::from(letter.to_ascii_uppercase())),
        [digit @ b'0'..=b'9'] => return Some(u16::from(*digit)),
        _ => {}
    }
    Some(match key {
        "backspace" => 0x08,
        "tab" => 0x09,
        "enter" => 0x0d,
        "capslock" => 0x14,
        "escape" => 0x1b,
        "space" => 0x20,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" | "arrowleft" => 0x25,
        "up" | "arrowup" => 0x26,
        "right" | "arrowright" => 0x27,
        "down" | "arrowdown" => 0x28,
        "numpadenter" => 0x0d,
        "delete" => 0x2e,
        ";" => 0xba,
        "=" => 0xbb,
        "," => 0xbc,
        "-" => 0xbd,
        "." => 0xbe,
        "/" => 0xbf,
        "`" => 0xc0,
        "[" => 0xdb,
        "\\" => 0xdc,
        "]" => 0xdd,
        "'" => 0xde,
        key => {
            if let Some(vk) = physical_key(key) {
                return Some(vk);
            }
            0x6f + key
                .strip_prefix('f')?
                .parse::<u16>()
                .ok()
                .filter(|n| (1..=24).contains(n))?
        }
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Mode {
    Hold,
    Tap,
    PushToTalk,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum InputKey {
    Target,
    Modifier(u8),
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Idle,
    Blocked,
    Waiting(u64),
    TapRelease { since: u64, held: u8 },
    Held,
}

// A delayed timer or hook must never interpret the first event after sleep as a release.
const MAX_TICK_GAP_MS: u64 = 500;

pub(super) struct Gesture {
    pub(super) chord: Chord,
    pub(super) mode: Mode,
    hold_ms: u64,
    phase: Phase,
    checked_at: u64,
}

impl Gesture {
    pub(super) fn new(chord: Chord, mode: Mode, hold_ms: u64, held: u8, key_down: bool) -> Self {
        let blocked = key_down || (chord.key.is_none() && held != 0);
        Self {
            chord,
            mode,
            hold_ms,
            phase: if blocked { Phase::Blocked } else { Phase::Idle },
            checked_at: 0,
        }
    }

    pub(super) fn pending(&self) -> bool {
        matches!(
            self.phase,
            Phase::Waiting(_) | Phase::TapRelease { .. } | Phase::Held
        )
    }

    pub(super) fn can_start(&self, target: bool, modifier: u8, held: u8) -> bool {
        self.phase == Phase::Idle
            && (target || modifier != 0 && self.chord.key.is_none())
            && self.chord.matches(held | modifier, target)
    }

    pub(super) fn interrupt(&mut self) -> Option<Signal> {
        let cancel = self.mode == Mode::PushToTalk && self.pending();
        self.phase = Phase::Blocked;
        cancel.then_some(Signal::Cancel)
    }

    /// Modifier state is captured before the event. Only the configured key and modifiers
    /// are tracked. Other key presses invalidate the gesture and pass through to Windows.
    pub(super) fn key(
        &mut self,
        key: InputKey,
        pressed: bool,
        held: u8,
        key_down: bool,
        now: u64,
        available: bool,
    ) -> Option<Signal> {
        let target = key == InputKey::Target;
        let modifier = match key {
            InputKey::Modifier(bit) => bit,
            _ => 0,
        };
        let held_after = if pressed {
            held | modifier
        } else {
            held & !modifier
        };
        let key_after = if target { pressed } else { key_down };
        let exact = self.chord.matches(held, key_down);
        let exact_after = self.chord.matches(held_after, key_after);
        let mut signal = None;
        if !available
            || self.pending()
                && (self.stalled(now) || !exact && !matches!(self.phase, Phase::TapRelease { .. }))
            || pressed && (!target && modifier == 0 || !exact_after && self.pending())
        {
            signal = self.interrupt();
        } else if let Phase::TapRelease {
            since,
            held: expected,
        } = self.phase
        {
            if pressed || held != expected || now.saturating_sub(since) >= self.hold_ms {
                self.phase = Phase::Blocked;
            } else if held_after == 0 {
                self.phase = Phase::Idle;
                signal = Some(Signal::Hold);
            } else {
                self.phase = Phase::TapRelease {
                    since,
                    held: held_after,
                };
            }
        } else if !pressed && self.pending() && !exact_after {
            signal = match (self.mode, self.phase) {
                (Mode::Tap, Phase::Waiting(since)) if now.saturating_sub(since) < self.hold_ms => {
                    Some(Signal::Hold)
                }
                (Mode::PushToTalk, Phase::Held) => Some(Signal::Release),
                (Mode::PushToTalk, _) => Some(Signal::Cancel),
                _ => None,
            };
            if let (Some(Signal::Hold), Phase::Waiting(since)) = (signal, self.phase) {
                if self.chord.key.is_none() && held_after != 0 {
                    self.phase = Phase::TapRelease {
                        since,
                        held: held_after,
                    };
                    return None;
                }
            }
            self.phase = Phase::Blocked;
        } else if pressed
            && self.phase == Phase::Idle
            && exact_after
            && !exact
            && (target || self.chord.key.is_none())
        {
            self.phase = Phase::Waiting(now);
            self.checked_at = now;
            if self.mode != Mode::Tap {
                signal = Some(Signal::Press);
            }
        }
        if self.phase == Phase::Blocked
            && !key_after
            && (self.chord.key.is_some() || held_after == 0)
        {
            self.phase = Phase::Idle;
        }
        signal
    }

    pub(super) fn tick(
        &mut self,
        now: u64,
        held: u8,
        key_down: bool,
        available: bool,
    ) -> Option<Signal> {
        if !self.pending() {
            if !key_down && (self.chord.key.is_some() || held == 0) {
                self.phase = Phase::Idle;
            }
            return None;
        }
        if let Phase::TapRelease {
            since,
            held: expected,
        } = self.phase
        {
            if !available
                || held != expected
                || self.stalled(now)
                || now.saturating_sub(since) >= self.hold_ms
            {
                return self.interrupt();
            }
            self.checked_at = now;
            return None;
        }
        if !available || !self.chord.matches(held, key_down) || self.stalled(now) {
            return self.interrupt();
        }
        self.checked_at = now;
        if let Phase::Waiting(since) = self.phase {
            if now.saturating_sub(since) >= self.hold_ms {
                if self.mode == Mode::Tap {
                    self.phase = Phase::Blocked;
                    return None;
                }
                self.phase = Phase::Held;
                return Some(Signal::Hold);
            }
        }
        None
    }

    fn stalled(&self, now: u64) -> bool {
        now.saturating_sub(self.checked_at) > MAX_TICK_GAP_MS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CTRL: u8 = 0b0000_0100;
    const WIN: u8 = 0b0100_0000;
    const M: u16 = b'M' as u16;
    const MODS: u8 = CTRL | 1;

    fn push() -> Gesture {
        Gesture::new(
            Chord::parse("mod+shift+m").unwrap(),
            Mode::PushToTalk,
            1_000,
            CTRL,
            false,
        )
    }

    #[cfg(windows)]
    #[test]
    fn accepts_stored_webview_key_codes() {
        assert!(Chord::parse("Control+Option+Slash").unwrap().key.is_some());
        assert!(Chord::parse("Control+Shift+KeyM").unwrap().key.is_some());
        assert!(Chord::parse("Control+Digit1").unwrap().key.is_some());
        assert_eq!(Chord::parse("Control+ArrowLeft").unwrap().key, Some(0x25));
        assert_eq!(Chord::parse("Control+Option+Delete"), None);
    }

    #[test]
    fn maps_canonical_and_legacy_chords_and_preserves_system_bindings() {
        assert_eq!(Chord::parse("mod+meta"), Chord::parse("Control+Command"));
        assert_eq!(Chord::parse("shift").unwrap().key, None);
        assert_eq!(Chord::parse("mod+shift+m").unwrap().key, Some(M));
        assert_eq!(Chord::parse("shift+space").unwrap().key, Some(0x20));
        for chord in [
            "meta+d",
            "meta+left",
            "mod+alt+delete",
            "alt+tab",
            "alt+space",
            "mod+shift+escape",
            "f12",
            "mod+ctrl",
            "mod+unknown",
        ] {
            assert_eq!(Chord::parse(chord), None, "{chord}");
        }
    }

    #[test]
    fn push_to_talk_uses_custom_hold_and_requires_a_real_release() {
        let mut gesture = push();
        let mods = CTRL | 1;
        assert_eq!(
            gesture.key(InputKey::Target, true, mods, false, 0, true),
            Some(Signal::Press)
        );
        for t in [250, 500, 750, 999] {
            assert_eq!(gesture.tick(t, mods, true, true), None);
        }
        assert_eq!(gesture.tick(1000, mods, true, true), Some(Signal::Hold));
        assert_eq!(
            gesture.key(InputKey::Target, false, mods, true, 1050, true),
            Some(Signal::Release)
        );
        assert_eq!(
            gesture.key(InputKey::Target, false, mods, false, 1100, true),
            None
        );
    }

    #[test]
    fn lost_keys_stalls_extra_keys_and_unavailability_cancel_instead_of_releasing() {
        let cancels: [fn(&mut Gesture) -> Option<Signal>; 5] = [
            |gesture| gesture.tick(1050, MODS, false, true),
            |gesture| gesture.key(InputKey::Target, false, MODS, true, 3000, true),
            |gesture| gesture.key(InputKey::Other, true, MODS, true, 1050, true),
            |gesture| gesture.tick(1050, MODS, true, false),
            Gesture::interrupt,
        ];
        for cancel in cancels {
            let mut gesture = push();
            gesture.key(InputKey::Target, true, MODS, false, 0, true);
            for t in [250, 500, 750, 1000] {
                gesture.tick(t, MODS, true, true);
            }
            assert_eq!(cancel(&mut gesture), Some(Signal::Cancel));
            assert_eq!(
                gesture.key(InputKey::Target, false, MODS, true, 3100, true),
                None
            );
        }
    }

    #[test]
    fn only_a_clean_short_modifier_tap_can_start_or_stop() {
        let chord = Chord::parse("mod+meta").unwrap();
        for (extra, elapsed, expected) in [
            (false, 100, Some(Signal::Hold)),
            (true, 100, None),
            (false, 400, None),
        ] {
            let mut gesture = Gesture::new(chord, Mode::Tap, 400, 0, false);
            assert_eq!(
                gesture.key(InputKey::Modifier(CTRL), true, 0, false, 0, true),
                None
            );
            assert_eq!(
                gesture.key(InputKey::Modifier(WIN), true, CTRL, false, 10, true),
                None
            );
            if extra {
                gesture.key(InputKey::Other, true, CTRL | WIN, false, 20, true);
            }
            assert_eq!(
                gesture.key(
                    InputKey::Modifier(CTRL),
                    false,
                    CTRL | WIN,
                    false,
                    elapsed,
                    true
                ),
                None
            );
            assert_eq!(
                gesture.key(
                    InputKey::Modifier(WIN),
                    false,
                    WIN,
                    false,
                    10 + elapsed,
                    true
                ),
                expected
            );
        }
    }

    #[test]
    fn toggle_hold_starts_once_and_the_next_press_can_stop_it() {
        let chord = Chord::parse("mod+m").unwrap();
        let mut gesture = Gesture::new(chord, Mode::Hold, 200, CTRL, false);
        assert!(gesture.can_start(true, 0, CTRL));
        assert_eq!(
            gesture.key(InputKey::Target, true, CTRL, false, 0, true),
            Some(Signal::Press)
        );
        assert!(!gesture.can_start(true, 0, CTRL));
        assert_eq!(gesture.tick(200, CTRL, true, true), Some(Signal::Hold));
        assert_eq!(gesture.tick(250, CTRL, true, true), None);
        assert_eq!(
            gesture.key(InputKey::Target, false, CTRL, true, 260, true),
            None
        );
        assert_eq!(
            gesture.key(InputKey::Target, true, CTRL, false, 300, true),
            Some(Signal::Press)
        );
    }
}

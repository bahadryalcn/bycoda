//! One watcher for "the network under us changed": this computer joined another
//! network, lost or gained one (Tailscale included), or woke from sleep. Every
//! wait that was sized for a silent network ends then, live connections are
//! checked at once instead of at their next timeout, and the windows are told so
//! they reconnect without waiting out their own backoff.
use super::own_networks::OwnNetworks;
use super::RemoteConnections;
use crate::remote_ssh::WakeClock;
use serde::Serialize;
use std::collections::VecDeque;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const EVENT: &str = "remote-network-changed";
const POLL: Duration = Duration::from_secs(2);
/// How often a change that has not settled yet is looked at again.
const POLL_PENDING: Duration = Duration::from_millis(500);
/// A change is acted on once the addresses stood still for this long...
const SETTLE: Duration = Duration::from_secs(1);
/// ...or once it has been going on for this long.
const SETTLE_MAX: Duration = Duration::from_secs(5);
const MIN_GAP: Duration = Duration::from_secs(2);
/// An adapter that keeps flapping: after this many reports within a minute the
/// next ones wait longer. The last state is always reported.
const BURST: usize = 3;
const BURST_WINDOW: Duration = Duration::from_secs(60);
const BURST_GAP: Duration = Duration::from_secs(15);
/// How long the windows wait for the check of live connections, so one that is
/// already dead is usually reported as dropped before they reconnect.
const PROBE_HEAD_START: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Reason {
    Address,
    Wake,
}

struct Pending {
    since: Instant,
    last: Instant,
    woke: bool,
}

/// Turns raw readings into at most one report per real change.
#[derive(Default)]
struct Settler {
    /// The addresses the last report (or the start) was about.
    reported: Option<OwnNetworks>,
    seen: Option<OwnNetworks>,
    pending: Option<Pending>,
    sent: VecDeque<Instant>,
}

impl Settler {
    /// `seen` is `None` when the addresses could not be read, which changes nothing.
    fn note(&mut self, now: Instant, seen: Option<OwnNetworks>, woke: bool) -> Option<Reason> {
        let mut moved = woke;
        if let Some(seen) = seen {
            if self.reported.is_none() {
                self.reported = Some(seen.clone());
            } else {
                moved |= self.seen.as_ref() != Some(&seen);
            }
            self.seen = Some(seen);
        }
        if moved {
            let pending = self.pending.get_or_insert(Pending {
                since: now,
                last: now,
                woke: false,
            });
            pending.last = now;
            pending.woke |= woke;
        }
        let pending = self.pending.as_ref()?;
        let woke = pending.woke;
        let settled = now.duration_since(pending.last) >= SETTLE
            || now.duration_since(pending.since) >= SETTLE_MAX;
        if !settled || !self.may_send(now) {
            return None;
        }
        self.pending = None;
        if !woke && self.seen == self.reported {
            return None;
        }
        self.reported = self.seen.clone();
        self.sent.push_back(now);
        Some(if woke { Reason::Wake } else { Reason::Address })
    }

    fn may_send(&mut self, now: Instant) -> bool {
        self.sent
            .retain(|at| now.duration_since(*at) < BURST_WINDOW);
        let gap = if self.sent.len() >= BURST {
            BURST_GAP
        } else {
            MIN_GAP
        };
        self.sent
            .back()
            .is_none_or(|last| now.duration_since(*last) >= gap)
    }
}

/// Started once at launch.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut settler = Settler::default();
        let mut clock = WakeClock::new(POLL);
        loop {
            let woke = clock.tick().is_some();
            if let Some(reason) = settler.note(Instant::now(), OwnNetworks::current(), woke) {
                // On its own thread, so checking connections never delays the next reading.
                let app = app.clone();
                std::thread::spawn(move || react(&app, reason));
            }
            std::thread::sleep(if settler.pending.is_some() {
                POLL_PENDING
            } else {
                POLL
            });
        }
    });
}

#[derive(Clone, Serialize)]
struct Changed {
    reason: Reason,
}

fn react(app: &AppHandle, reason: Reason) {
    log::info!("remote connections: the network changed ({reason:?})");
    if let Some(state) = app.try_state::<RemoteConnections>() {
        forget_waits(&state, |_| true);
        let (send, checked) = std::sync::mpsc::channel();
        let app = app.clone();
        std::thread::spawn(move || {
            if let Some(state) = app.try_state::<RemoteConnections>() {
                check_live_connections(&app, &state);
            }
            let _ = send.send(());
        });
        let _ = checked.recv_timeout(PROBE_HEAD_START);
    }
    // ast-grep-ignore: rust-emit-broadcast -- every window keeps its own reconnect waits, so each must hear it
    let _ = app.emit(EVENT, Changed { reason });
}

/// Every remembered failure and backoff was about the network we just left.
/// `known` picks the machine and environment ids to forget them for.
fn forget_waits(state: &RemoteConnections, known: impl Fn(&str) -> bool) {
    crate::remote_routes::forget_waits(&known);
    super::direct_routes::forget_failures(&known);
    state.tunnels.forget_failures();
}

/// Checks every live connection at once. One that no longer answers is closed and
/// reported as dropped; one that does stays exactly as it was.
fn check_live_connections(app: &AppHandle, state: &RemoteConnections) {
    std::thread::scope(|scope| {
        scope.spawn(|| super::direct_routes::recheck(app, state));
        scope.spawn(|| state.tunnels.close_silent());
    });
}

#[cfg(test)]
mod tests {
    use super::super::own_networks::tests::networks_of;
    use super::*;

    fn at(start: Instant, millis: u64) -> Instant {
        start + Duration::from_millis(millis)
    }

    #[test]
    fn an_unchanged_set_sends_nothing() {
        let start = Instant::now();
        let home = networks_of(&[("192.168.1.7", "255.255.255.0")]);
        let mut settler = Settler::default();
        for step in 0..10 {
            assert_eq!(
                settler.note(at(start, step * 2000), Some(home.clone()), false),
                None
            );
        }
        // Neither a failed reading nor an adapter that comes straight back is a change.
        assert_eq!(settler.note(at(start, 21_000), None, false), None);
        assert_eq!(
            settler.note(at(start, 22_000), Some(OwnNetworks::default()), false),
            None
        );
        assert_eq!(
            settler.note(at(start, 22_500), Some(home.clone()), false),
            None
        );
        assert_eq!(settler.note(at(start, 24_000), Some(home), false), None);
    }

    #[test]
    fn a_change_is_sent_once_after_it_settles_and_a_wake_even_without_one() {
        let start = Instant::now();
        let home = networks_of(&[("192.168.1.7", "255.255.255.0")]);
        let away = networks_of(&[("10.0.0.7", "255.255.255.0")]);
        let mut settler = Settler::default();
        settler.note(start, Some(home), false);
        assert_eq!(
            settler.note(at(start, 100), Some(away.clone()), false),
            None
        );
        assert_eq!(
            settler.note(at(start, 600), Some(away.clone()), false),
            None
        );
        assert_eq!(
            settler.note(at(start, 1100), Some(away.clone()), false),
            Some(Reason::Address)
        );
        assert_eq!(
            settler.note(at(start, 5000), Some(away.clone()), false),
            None
        );
        assert_eq!(
            settler.note(at(start, 9000), Some(away.clone()), true),
            None
        );
        assert_eq!(
            settler.note(at(start, 10_100), Some(away), false),
            Some(Reason::Wake)
        );
    }

    #[test]
    fn a_flapping_adapter_is_reported_rarely_and_its_last_state_always() {
        let start = Instant::now();
        let home = networks_of(&[("192.168.1.7", "255.255.255.0")]);
        let away = networks_of(&[("10.0.0.7", "255.255.255.0")]);
        let mut settler = Settler::default();
        settler.note(start, Some(home.clone()), false);
        let mut sent = 0;
        for step in 1..=120u64 {
            let now = if step % 2 == 0 { &home } else { &away };
            sent += usize::from(
                settler
                    .note(at(start, step * 500), Some(now.clone()), false)
                    .is_some(),
            );
        }
        assert!(sent <= 7, "{sent} reports in a minute");
        let last = networks_of(&[("172.16.0.4", "255.255.0.0")]);
        let reported = (0..40u64).any(|step| {
            settler
                .note(at(start, 60_500 + step * 500), Some(last.clone()), false)
                .is_some()
        });
        assert!(reported);
        assert_eq!(settler.reported, Some(last));
    }

    #[test]
    fn an_address_change_clears_held_back_routes_and_dial_waits() {
        let state = RemoteConnections::default();
        crate::remote_routes::hold_back_for_test("watch-machine", "me@192.168.1.5");
        assert!(crate::remote_routes::held_back_for_test(
            "watch-machine",
            "me@192.168.1.5"
        ));
        forget_waits(&state, |id| id == "watch-machine");
        assert!(!crate::remote_routes::held_back_for_test(
            "watch-machine",
            "me@192.168.1.5"
        ));
    }
}

//! Who may use the dictation key, and until when. No OS calls and no clock, like
//! `machine.rs`. Only the hook thread keeps a lease, so a request that arrives late cannot
//! leave the key without an owner.

/// A window renews its key every 5 s (`RENEW_MS` in `dictationKey.ts`). A window that is
/// gone or does not respond loses the key after this long.
const LEASE_MS: u64 = 15_000;
// Hidden WebViews may batch JavaScript timers once a minute.
const GLOBAL_LEASE_MS: u64 = 90_000;
/// A hold that is delivered this late is no longer the owner's gesture.
const LATE_HOLD_MS: u128 = 2_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Request {
    pub(super) label: String,
    pub(super) id: u64,
}

impl Request {
    /// Whether `label` made this request. Without an id, any of its requests counts.
    pub(super) fn is(&self, label: &str, id: Option<u64>) -> bool {
        self.label == label && id.is_none_or(|id| id == self.id)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Lease {
    until: u64,
    duration: u64,
}

impl Lease {
    #[cfg(test)]
    pub(super) fn new(now: u64) -> Self {
        Self::for_watch(now, false)
    }

    pub(super) fn for_watch(now: u64, global: bool) -> Self {
        let duration = if global { GLOBAL_LEASE_MS } else { LEASE_MS };
        Self {
            until: now.saturating_add(duration),
            duration,
        }
    }

    pub(super) fn live(&self, now: u64) -> bool {
        now < self.until
    }

    /// Only a lease that has not ended can be renewed; afterwards the window asks again.
    pub(super) fn renew(&mut self, now: u64) -> bool {
        let live = self.live(now);
        if live {
            self.until = now.saturating_add(self.duration);
        }
        live
    }
}

pub(super) fn hold_is_late(age: std::time::Duration) -> bool {
    age.as_millis() >= LATE_HOLD_MS
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn a_window_that_stops_renewing_loses_the_key() {
        let lease = Lease::new(1_000);
        assert!(lease.live(1_000 + LEASE_MS - 1));
        assert!(!lease.live(1_000 + LEASE_MS));
    }

    #[test]
    fn renewing_extends_a_live_lease_but_never_revives_an_ended_one() {
        let mut lease = Lease::new(0);
        assert!(lease.renew(5_000));
        assert!(lease.live(LEASE_MS + 4_999));
        assert!(!lease.renew(LEASE_MS + 5_000));
        assert!(!lease.live(LEASE_MS + 5_000));
    }

    #[test]
    fn only_the_window_that_asked_can_release_its_key() {
        let request = Request {
            label: "main".into(),
            id: 7,
        };
        assert!(request.is("main", Some(7)));
        assert!(!request.is("main", Some(6)));
        assert!(!request.is("other", Some(7)));
        // A closed or reloaded window releases whatever it asked for.
        assert!(request.is("main", None));
        assert!(!request.is("other", None));
    }

    #[test]
    fn a_hold_that_waited_too_long_is_refused() {
        assert!(!hold_is_late(Duration::from_millis(1_999)));
        assert!(hold_is_late(Duration::from_secs(2)));
    }
}

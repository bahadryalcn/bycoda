//! Health gate for the optional Host tool metadata requests on the send path.
//! The Host owns provider children and issues their tool grants; the desktop
//! only describes the tool groups and must not stall a send on a slow Host.
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Optional Host tool work on the send path (bridge metadata). Each call gets
/// this budget; after one exhausts it, the Host is treated as unhealthy and the
/// optional work is skipped for `OPTIONAL_HOST_BACKOFF`.
pub(crate) const OPTIONAL_HOST_BUDGET: Duration = Duration::from_millis(2_500);
const OPTIONAL_HOST_BACKOFF: Duration = Duration::from_secs(30);

#[derive(Default)]
struct OptionalHostHealth {
    until: Option<Instant>,
    recovered_at: Option<Instant>,
}

impl OptionalHostHealth {
    fn note(&mut self, deadline: Instant, now: Instant, ok: bool, refusing: bool) {
        if self
            .recovered_at
            .is_some_and(|recovered| deadline - OPTIONAL_HOST_BUDGET < recovered)
        {
            return;
        }
        if ok {
            self.until = None;
            self.recovered_at = Some(now);
        } else if exhausted_by_accepted_call(now, deadline, refusing) {
            if !self.until.is_some_and(|until| until > now) {
                log::warn!("[session tools] Host did not answer an optional tool request in time; skipping Host tools for {} s", OPTIONAL_HOST_BACKOFF.as_secs());
            }
            self.until = Some(now + OPTIONAL_HOST_BACKOFF);
        }
    }
}

fn optional_host_health() -> &'static Mutex<OptionalHostHealth> {
    static HEALTH: OnceLock<Mutex<OptionalHostHealth>> = OnceLock::new();
    HEALTH.get_or_init(|| Mutex::new(OptionalHostHealth::default()))
}

/// Deadline for one optional Host call, or `None` while the Host is in its
/// unhealthy back-off (callers continue without the optional tools).
pub(crate) fn optional_host_deadline() -> Option<Instant> {
    let now = Instant::now();
    let health = optional_host_health()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if health.until.is_some_and(|until| now < until) {
        return None;
    }
    Some(now + OPTIONAL_HOST_BUDGET)
}

/// A failure that used up its whole budget means the Host accepted the call
/// but did not answer in time. Fast failures (no Host, refused) do not count,
/// and neither does a budget spent waiting for a refusing local Host to listen.
pub(crate) fn note_optional_host_outcome(deadline: Instant, ok: bool) {
    let now = Instant::now();
    let mut health = optional_host_health()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    health.note(deadline, now, ok, crate::remote::local_host_refusing());
}

/// A refusing Host never accepted the call, however long the caller waited
/// for it to listen; backing off then would skip its tools after it returns.
fn exhausted_by_accepted_call(now: Instant, deadline: Instant, host_refusing: bool) -> bool {
    !host_refusing && now + Duration::from_millis(200) >= deadline
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_fences_old_timed_out_requests() {
        let start = Instant::now();
        let old_deadline = start + OPTIONAL_HOST_BUDGET;
        let recovered = start + Duration::from_secs(3);
        let recovery_deadline = recovered + OPTIONAL_HOST_BUDGET;
        let mut health = OptionalHostHealth::default();
        health.note(old_deadline, old_deadline, false, false);
        assert!(health.until.is_some());
        health.note(
            recovery_deadline,
            recovered + Duration::from_millis(1),
            true,
            false,
        );
        assert!(health.until.is_none());
        health.note(
            old_deadline,
            recovered + Duration::from_secs(1),
            false,
            false,
        );
        assert!(health.until.is_none());
        let new_deadline = recovered + Duration::from_secs(2) + OPTIONAL_HOST_BUDGET;
        health.note(new_deadline, new_deadline, false, false);
        assert!(health.until.is_some());
    }

    #[test]
    fn a_budget_spent_waiting_for_a_refusing_host_does_not_start_the_back_off() {
        let deadline = Instant::now() + OPTIONAL_HOST_BUDGET;
        // The Host accepted the call and stayed silent for the whole budget.
        assert!(exhausted_by_accepted_call(deadline, deadline, false));
        // The call waited the whole budget for a restarting Host to listen.
        assert!(!exhausted_by_accepted_call(deadline, deadline, true));
        // A fast failure never counted.
        assert!(!exhausted_by_accepted_call(
            deadline - Duration::from_secs(1),
            deadline,
            false
        ));
    }
}

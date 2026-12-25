//! Several addresses of one computer are tried at once, best first. The first
//! one that answers wins unless a better one answers within a short grace, so a
//! silent address never delays the one that works.
use std::time::{Duration, Instant};

/// How long a working address waits for a better-ranked one that has not answered.
pub(crate) const GRACE: Duration = Duration::from_millis(250);

pub(crate) struct Race {
    /// By rank, best first; `None` while an address has not answered.
    answers: Vec<Option<bool>>,
    first_good: Option<Instant>,
    grace: Duration,
}

impl Race {
    /// `grace` is `GRACE`; tests that must not depend on timing pass their own.
    pub(crate) fn new(count: usize, grace: Duration) -> Self {
        Self {
            answers: vec![None; count],
            first_good: None,
            grace,
        }
    }

    pub(crate) fn note(&mut self, index: usize, good: bool, now: Instant) {
        self.answers[index] = Some(good);
        if good && self.first_good.is_none() {
            self.first_good = Some(now);
        }
    }

    pub(crate) fn pending(&self, index: usize) -> bool {
        self.answers[index].is_none()
    }

    /// The best-ranked address that works so far.
    pub(crate) fn best(&self) -> Option<usize> {
        self.answers.iter().position(|answer| *answer == Some(true))
    }

    /// Whether waiting longer cannot, or may no longer, change the winner.
    pub(crate) fn settled(&self, now: Instant) -> bool {
        match self.best() {
            Some(best) => {
                self.answers[..best].iter().all(Option::is_some)
                    || self.grace_end().is_some_and(|end| now >= end)
            }
            None => self.answers.iter().all(Option::is_some),
        }
    }

    pub(crate) fn grace_end(&self) -> Option<Instant> {
        self.first_good.map(|at| at + self.grace)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_good_answer_waits_only_briefly_for_a_better_one() {
        let start = Instant::now();
        let mut race = Race::new(3, GRACE);
        assert!(!race.settled(start + Duration::from_secs(60)));
        race.note(1, true, start);
        assert!(!race.settled(start));
        assert!(race.settled(start + GRACE));
        // A better one inside the grace wins and nothing is left to wait for.
        race.note(0, true, start + Duration::from_millis(100));
        assert!(race.settled(start + Duration::from_millis(100)));
        assert_eq!(race.best(), Some(0));
        assert!(race.pending(2));
    }

    #[test]
    fn known_silent_better_addresses_end_the_wait_at_once() {
        let start = Instant::now();
        let mut race = Race::new(2, GRACE);
        race.note(0, false, start);
        assert!(!race.settled(start));
        race.note(1, true, start);
        assert!(race.settled(start));
        let mut silent = Race::new(1, GRACE);
        silent.note(0, false, start);
        assert!(silent.settled(start) && silent.best().is_none());
    }
}

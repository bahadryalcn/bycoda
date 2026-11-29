//! Source-private ledger of authorized turns. No public receipt recreates an owner.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::{ControlTurnReceipt, WindowIssuer};

pub(crate) const CAPACITY: usize = 512;

pub(crate) struct TurnWork {
    pub(crate) receipt: ControlTurnReceipt,
    pub(crate) issuer: Arc<WindowIssuer>,
    pub(crate) window: String,
    closed: AtomicBool,
    finished: AtomicBool,
}
impl TurnWork {
    pub(super) fn new(
        receipt: ControlTurnReceipt,
        issuer: Arc<WindowIssuer>,
        window: String,
    ) -> Arc<Self> {
        Arc::new(Self {
            receipt,
            issuer,
            window,
            closed: AtomicBool::new(false),
            finished: AtomicBool::new(false),
        })
    }
    pub(crate) fn matches(
        &self,
        window: &str,
        issuer: &Arc<WindowIssuer>,
        receipt: &ControlTurnReceipt,
    ) -> bool {
        self.receipt == *receipt && self.window == window && Arc::ptr_eq(&self.issuer, issuer)
    }
    /// Ends this turn's authority; the record stays until capacity needs it.
    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
    }
    pub(crate) fn complete(&self) {
        self.close();
        self.finished.store(true, Ordering::Release);
    }
    fn settled(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
    #[cfg(test)]
    fn finished(&self) -> bool {
        self.finished.load(Ordering::Acquire)
    }
}

#[derive(Default)]
pub(super) struct TurnLedger {
    records: VecDeque<Arc<TurnWork>>,
}
impl TurnLedger {
    pub(super) fn capacity(&mut self) -> Result<(), String> {
        if self.records.len() >= CAPACITY {
            if let Some(index) = self.records.iter().position(|turn| turn.settled()) {
                self.records.remove(index);
            }
        }
        if self.records.len() >= CAPACITY {
            return Err("NATIVE_CONTROL_TURN_CAPACITY".into());
        }
        Ok(())
    }
    pub(super) fn close_issuer(&self, issuer: &Arc<WindowIssuer>) {
        for turn in &self.records {
            if Arc::ptr_eq(&turn.issuer, issuer) {
                turn.close();
            }
        }
    }
    pub(super) fn close_window(&self, window: &str) {
        for turn in &self.records {
            if turn.window == window {
                turn.close();
            }
        }
    }
    pub(super) fn close_abandoned(&self, window: &str, issuer: &Arc<WindowIssuer>) {
        for turn in &self.records {
            if !turn.issuer.is_live()
                || (turn.window == window && !Arc::ptr_eq(&turn.issuer, issuer))
            {
                turn.close();
            }
        }
    }
    pub(super) fn insert(&mut self, turn: Arc<TurnWork>) {
        self.records.push_back(turn);
    }
    pub(super) fn find(&self, receipt: &ControlTurnReceipt) -> Option<Arc<TurnWork>> {
        self.records
            .iter()
            .find(|turn| turn.receipt == *receipt)
            .cloned()
    }
    #[cfg(test)]
    pub(super) fn completed_count(&self) -> usize {
        self.records.iter().filter(|turn| turn.finished()).count()
    }
}

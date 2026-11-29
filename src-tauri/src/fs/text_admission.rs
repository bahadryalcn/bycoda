//! The real blocking text worker owns admission independently of its IPC waiter.
pub(super) use crate::native_window_lifecycle::run_admitted_blocking as run;

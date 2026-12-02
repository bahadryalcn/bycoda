//! Source-issued control turns and an exact physical-window issuer. Neither a
//! label nor a renderer-supplied UUID can reconstruct the private issuer.
use std::borrow::Cow;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{Manager, Resource, ResourceTable, WebviewWindow};

const ISSUER_NAME: &str = "bycoda.control-window-issuer";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlTurnReceipt {
    pub version: u8,
    pub session_id: String,
    pub turn_id: String,
}

impl ControlTurnReceipt {
    pub(super) fn issue(session_id: String) -> Self {
        Self {
            version: 1,
            session_id,
            turn_id: uuid::Uuid::new_v4().to_string(),
        }
    }

    pub(super) fn validate(&self) -> Result<(), String> {
        let id = uuid::Uuid::parse_str(&self.turn_id).map_err(|_| "NATIVE_CONTROL_TURN_INVALID")?;
        if self.version != 1
            || self.session_id.is_empty()
            || self.turn_id.len() != 36
            || id.to_string() != self.turn_id
            || id.as_bytes()[6] >> 4 != 4
            || id.as_bytes()[8] & 0xc0 != 0x80
        {
            return Err("NATIVE_CONTROL_TURN_INVALID".into());
        }
        Ok(())
    }
}

/// One ResourceTable belongs to the actual WebviewWindow. Recreating a label
/// gets another table/Arc. Resource closure serializes with local admission;
/// it cannot turn an old capture into the next window's issuer.
pub(crate) struct WindowIssuer {
    closed: AtomicBool,
    admission: Mutex<()>,
    identity: String,
}

impl Default for WindowIssuer {
    fn default() -> Self {
        Self {
            closed: AtomicBool::new(false),
            admission: Mutex::new(()),
            identity: uuid::Uuid::new_v4().to_string(),
        }
    }
}

impl Resource for WindowIssuer {
    fn name(&self) -> Cow<'_, str> {
        ISSUER_NAME.into()
    }
    fn close(self: Arc<Self>) {
        let _guard = self.admission.lock().unwrap_or_else(|e| e.into_inner());
        self.closed.store(true, Ordering::Release);
    }
}

impl WindowIssuer {
    pub(crate) fn identity(&self) -> &str {
        &self.identity
    }
    /// Queries under ControlHost's lock must not invert the issuer→host
    /// admission order. This snapshot grants no new effect admission.
    pub(crate) fn is_live(&self) -> bool {
        !self.closed.load(Ordering::Acquire) && !self.admission.is_poisoned()
    }
    pub(crate) fn is_retired(&self) -> bool {
        self.closed.load(Ordering::Acquire) && !self.admission.is_poisoned()
    }
    /// The liveness answer of `with_live` without waiting for admitted work.
    /// Callers that hold the resource table or a store lock must use this:
    /// admitted work may itself wait for that lock.
    pub(crate) fn ensure_live(&self) -> Result<(), String> {
        if self.admission.is_poisoned() {
            return Err("NATIVE_CONTROL_WINDOW_UNAVAILABLE".into());
        }
        if self.closed.load(Ordering::Acquire) {
            return Err("NATIVE_CONTROL_WINDOW_CLOSED".into());
        }
        Ok(())
    }
    pub(crate) fn with_live<T>(
        &self,
        work: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let _guard = self
            .admission
            .lock()
            .map_err(|_| "NATIVE_CONTROL_WINDOW_UNAVAILABLE")?;
        if !self.is_live() {
            return Err("NATIVE_CONTROL_WINDOW_CLOSED".into());
        }
        work()
    }
}

fn issuer(resources: &ResourceTable) -> Option<Arc<WindowIssuer>> {
    let id = resources
        .names()
        .find_map(|(id, name)| (name == ISSUER_NAME).then_some(id))?;
    resources.get(id).ok()
}

pub(crate) fn capture(window: &WebviewWindow) -> Result<Arc<WindowIssuer>, String> {
    let (owner, created) = {
        let mut resources = window.resources_table();
        let created = issuer(&resources).is_none();
        (capture_resources(&mut resources)?, created)
    };
    if created {
        let original = owner.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                Resource::close(original.clone());
                crate::session_window_ownership::release_issuer(&original);
            }
        });
    }
    Ok(owner)
}

fn capture_resources(resources: &mut ResourceTable) -> Result<Arc<WindowIssuer>, String> {
    let owner = match issuer(resources) {
        Some(owner) => owner,
        None => {
            let owner = Arc::new(WindowIssuer::default());
            resources.add_arc(owner.clone());
            owner
        }
    };
    // The resource table stays locked here; never wait for admitted work.
    owner.ensure_live()?;
    Ok(owner)
}

/// Reload keeps Tauri's resource table; explicitly retire the previous page.
pub(crate) fn page_reloaded(webview: &tauri::Webview) -> Option<Arc<WindowIssuer>> {
    let mut resources = webview.resources_table();
    let id = resources
        .names()
        .find_map(|(id, name)| (name == ISSUER_NAME).then_some(id))?;
    let original = resources.take::<WindowIssuer>(id).ok()?;
    Resource::close(original.clone());
    Some(original)
}

pub(crate) fn existing(window: &WebviewWindow) -> Result<Arc<WindowIssuer>, String> {
    issuer(&window.resources_table()).ok_or_else(|| "NATIVE_CONTROL_WINDOW_UNKNOWN".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::Inner;

    fn activate(
        inner: &mut Inner,
        issuer: &Arc<WindowIssuer>,
        session: &str,
    ) -> ControlTurnReceipt {
        inner
            .install_authorized_turn("same-label", issuer, session.into(), "/repo".into(), true)
            .unwrap()
    }
    #[test]
    fn actual_resource_table_recreation_cannot_reuse_window_issuer() {
        let mut first = ResourceTable::default();
        let mut second = ResourceTable::default();
        let a = capture_resources(&mut first).unwrap();
        assert!(Arc::ptr_eq(&a, &capture_resources(&mut first).unwrap()));
        let b = capture_resources(&mut second).unwrap();
        assert!(!Arc::ptr_eq(&a, &b));
        assert_ne!(a.identity(), b.identity());
        assert_eq!(
            a.identity(),
            capture_resources(&mut first).unwrap().identity()
        );
        Resource::close(a.clone());
        assert!(a.with_live(|| Ok(())).is_err());
        assert!(capture_resources(&mut first).is_err());
        assert!(b.with_live(|| Ok(())).is_ok());
    }

    /// A capture or liveness check holds the window resource table or a store
    /// writer lock; waiting there for admitted work (a provider spawn waiting
    /// for that writer) deadlocked the app and froze the main thread.
    #[test]
    fn capture_and_liveness_do_not_wait_for_admitted_work() {
        let mut resources = ResourceTable::default();
        let issuer = capture_resources(&mut resources).unwrap();
        let (entered, held) = std::sync::mpsc::channel();
        let (release, finish) = std::sync::mpsc::channel::<()>();
        let holder = {
            let issuer = issuer.clone();
            std::thread::spawn(move || {
                issuer.with_live(|| {
                    entered.send(()).unwrap();
                    finish.recv().unwrap();
                    Ok(())
                })
            })
        };
        held.recv().unwrap();
        let (done, outcome) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let captured =
                capture_resources(&mut resources).map(|owner| owner.identity().to_owned());
            let live = issuer.ensure_live();
            let _ = done.send((captured, live));
        });
        let result = outcome.recv_timeout(std::time::Duration::from_secs(5));
        release.send(()).unwrap();
        holder.join().unwrap().unwrap();
        let (captured, live) = result.expect("capture waited for the admission lock");
        assert!(captured.is_ok());
        assert!(live.is_ok());
    }

    #[test]
    fn pending_privacy_reply_rejects_recycled_label_and_retired_issuer() {
        let mut original = ResourceTable::default();
        let mut replacement = ResourceTable::default();
        let first = capture_resources(&mut original).unwrap();
        let second = capture_resources(&mut replacement).unwrap();
        let (reply, _receive) = std::sync::mpsc::channel();
        let pending = super::super::Pending {
            window: "same-label".into(),
            reply,
            authority: None,
            assistant_source: None,
            conversation_source: None,
            window_issuer: Some(first.clone()),
            effect_started: false,
        };
        assert!(super::super::pending_window_issuer_matches(
            pending.window_issuer.as_ref(),
            &first
        ));
        assert!(!super::super::pending_window_issuer_matches(
            pending.window_issuer.as_ref(),
            &second
        ));
        Resource::close(first.clone());
        assert!(!super::super::pending_window_issuer_matches(
            pending.window_issuer.as_ref(),
            &first
        ));
        assert!(second.with_live(|| Ok(())).is_ok());
    }

    #[test]
    fn delayed_original_finish_cannot_remove_replacement_turn_or_grant() {
        let mut resources = ResourceTable::default();
        let issuer = capture_resources(&mut resources).unwrap();
        let inner = Arc::new(Mutex::new(Inner::default()));
        let a = activate(&mut inner.lock().unwrap(), &issuer, "session");
        let (ready, release) = std::sync::mpsc::channel();
        let callback_inner = inner.clone();
        let callback_issuer = issuer.clone();
        let late = std::thread::spawn(move || {
            release.recv().unwrap();
            callback_issuer.with_live(|| {
                callback_inner
                    .lock()
                    .unwrap()
                    .finish_turn("same-label", &callback_issuer, &a)
            })
        });
        let b = activate(&mut inner.lock().unwrap(), &issuer, "session");
        ready.send(()).unwrap();
        // A's retained original authority can finish after B starts, but the
        // finish is scoped to A and cannot end B's application permission.
        late.join().unwrap().unwrap();
        let mut state = inner.lock().unwrap();
        assert_eq!(state.active["session"].receipt, b);
        assert!(state.active["session"].app_allowed);
        state.finish_turn("same-label", &issuer, &b).unwrap();
        state.finish_turn("same-label", &issuer, &b).unwrap();
    }

    #[test]
    fn same_label_new_physical_window_and_malformed_receipts_have_no_effect() {
        let mut old_resources = ResourceTable::default();
        let mut new_resources = ResourceTable::default();
        let old = capture_resources(&mut old_resources).unwrap();
        let new = capture_resources(&mut new_resources).unwrap();
        let mut inner = Inner::default();
        let a = activate(&mut inner, &old, "session");
        assert!(inner.finish_turn("same-label", &new, &a).is_err());
        assert!(inner.finish_turn("other-label", &old, &a).is_err());
        for malformed in [
            ControlTurnReceipt {
                version: 2,
                ..a.clone()
            },
            ControlTurnReceipt {
                turn_id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA".into(),
                ..a.clone()
            },
            ControlTurnReceipt {
                session_id: "other".into(),
                ..a.clone()
            },
        ] {
            assert!(inner.finish_turn("same-label", &old, &malformed).is_err());
        }
        assert_eq!(inner.active["session"].receipt, a);
        assert!(serde_json::from_value::<ControlTurnReceipt>(
            serde_json::json!({"sessionId":"session"})
        )
        .is_err());
        let mut extra = serde_json::to_value(&a).unwrap();
        extra["pid"] = 123.into();
        assert!(serde_json::from_value::<ControlTurnReceipt>(extra).is_err());
        Resource::close(old.clone());
        assert!(old
            .with_live(|| inner.finish_turn("same-label", &old, &a))
            .is_err());
        assert_eq!(inner.active["session"].receipt, a);
    }

    #[test]
    fn known_original_finish_retry_does_not_end_current_turn_or_accept_new_window() {
        let mut resources = ResourceTable::default();
        let mut recreated = ResourceTable::default();
        let issuer = capture_resources(&mut resources).unwrap();
        let other = capture_resources(&mut recreated).unwrap();
        let mut inner = Inner::default();
        let a = activate(&mut inner, &issuer, "session");
        inner.finish_turn("same-label", &issuer, &a).unwrap();
        let b = activate(&mut inner, &issuer, "session");
        inner.finish_turn("same-label", &issuer, &a).unwrap();
        assert_eq!(inner.active["session"].receipt, b);
        assert!(inner.finish_turn("same-label", &other, &a).is_err());
        assert_eq!(inner.active["session"].receipt, b);
        let uncompleted = ControlTurnReceipt::issue("session".into());
        assert!(inner
            .finish_turn("same-label", &issuer, &uncompleted)
            .is_err());
        assert_eq!(inner.turn_writes.completed_count(), 1);
        for _ in 0..512 {
            let completed = activate(&mut inner, &issuer, "another");
            inner
                .finish_turn("same-label", &issuer, &completed)
                .unwrap();
        }
        assert_eq!(inner.turn_writes.completed_count(), 511);
        assert!(inner.finish_turn("same-label", &issuer, &a).is_err());
        assert_eq!(inner.active["session"].receipt, b);
    }
}

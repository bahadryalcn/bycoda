use super::{ControlHost, HistorySource, Inner, WindowIssuer};
use crate::session_window_ownership::{live_claim, Claim};
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};

fn canonical_checkout(cwd: &str) -> String {
    let expanded = crate::fs::expand_home(cwd);
    let path = std::fs::canonicalize(&expanded).unwrap_or(expanded);
    let path = path.to_string_lossy().replace('\\', "/");
    let path = path.trim_start_matches("//?/").trim_end_matches('/');
    let path = path
        .strip_prefix("UNC/")
        .map_or_else(|| path.to_owned(), |path| format!("//{path}"));
    if path.as_bytes().get(1) == Some(&b':') || path.starts_with("//") {
        path.to_lowercase()
    } else {
        path
    }
}

/// A relay request keeps the original tab claim, page, Host and checkout
/// through approval or UI acknowledgement, even when the pane is unfocused.
pub(super) struct ConversationWindow {
    session: String,
    environment: String,
    source: HistorySource,
    pub(super) claim: Claim,
}

impl ConversationWindow {
    pub(super) fn resolve(
        host: &Inner,
        session: &str,
        cwd: &str,
        environment: &str,
        history: bool,
    ) -> Result<Self, String> {
        let claim = live_claim(session)?;
        let source = projected_source(host, &claim, session, environment)?;
        let cwd = canonical_checkout(cwd);
        let worktree_matches = canonical_checkout(&source.cwd) == cwd;
        let matches = if history {
            source.history != Some(false) && worktree_matches
        } else {
            worktree_matches
                || source
                    .project_cwd
                    .as_deref()
                    .is_some_and(|project| canonical_checkout(project) == cwd)
        };
        if !matches {
            return Err("Conversation belongs to another project or checkout".into());
        }
        Ok(Self {
            session: session.into(),
            environment: environment.into(),
            source: source.clone(),
            claim,
        })
    }

    pub(super) fn check(&self, host: &Inner) -> Result<(), String> {
        if !self.claim.same_claim(&live_claim(&self.session)?) {
            return Err("Conversation window ownership changed".into());
        }
        if projected_source(host, &self.claim, &self.session, &self.environment)? != &self.source {
            return Err("Conversation checkout scope changed".into());
        }
        Ok(())
    }

    pub(super) fn check_app(&self, app: &AppHandle) -> Result<(), String> {
        let state = app.state::<ControlHost>();
        let host = state
            .inner
            .lock()
            .map_err(|_| "Control service unavailable")?;
        self.check(&host)
    }
}

fn projected_source<'a>(
    host: &'a Inner,
    claim: &Claim,
    session: &str,
    environment: &str,
) -> Result<&'a HistorySource, String> {
    let window = host
        .history_sources
        .get(&claim.label)
        .filter(|window| {
            window.environment == environment
                && window.seen.elapsed() < Duration::from_secs(45)
                && Arc::ptr_eq(&window.issuer, &claim.issuer)
                && window.issuer.is_live()
        })
        .ok_or("Conversation window is unavailable for this Host")?;
    window
        .sources
        .get(session)
        .ok_or_else(|| "Conversation is unavailable or private in its desktop window".into())
}

pub(crate) fn conversation_ssh_activity_owner(
    app: &AppHandle,
    session: &str,
    cwd: &str,
    environment: &str,
) -> Result<Arc<WindowIssuer>, String> {
    let state = app.state::<ControlHost>();
    let host = state
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    Ok(
        ConversationWindow::resolve(&host, session, cwd, environment, false)?
            .claim
            .issuer,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::HistoryWindow;
    use crate::session_window_ownership::{
        claim_for_test, prepare_transfer, release_issuer, transfer_claims,
    };
    use std::{collections::HashMap, time::Instant};

    fn publish(host: &mut Inner, session: &str, label: &str, issuer: &Arc<WindowIssuer>) {
        host.history_sources.insert(
            label.into(),
            HistoryWindow {
                environment: "host".into(),
                seen: Instant::now(),
                issuer: issuer.clone(),
                sources: HashMap::from([(
                    session.into(),
                    HistorySource {
                        session_id: session.into(),
                        cwd: "g:/worktree".into(),
                        project_cwd: Some("g:/project".into()),
                        history: None,
                    },
                )]),
            },
        );
    }

    #[test]
    fn routes_host_turns_to_the_claimed_desktop_tab_and_checks_checkout_scope() {
        let mut host = Inner::default();
        let session = "desktop-relay-scope";
        let issuer = Arc::new(WindowIssuer::default());
        publish(&mut host, session, "owner", &issuer);
        assert!(ConversationWindow::resolve(&host, session, "G:/project", "host", false).is_err());
        claim_for_test(&issuer, "owner", session);

        assert!(host.active.is_empty());
        assert!(host.app_grants.is_empty());
        let route =
            ConversationWindow::resolve(&host, session, "G:/PROJECT", "host", false).unwrap();
        assert_eq!(route.claim.label, "owner");
        assert!(route.check(&host).is_ok());
        assert!(ConversationWindow::resolve(&host, session, "G:/worktree", "host", true).is_ok());
        assert!(ConversationWindow::resolve(&host, session, "G:/project", "host", true).is_err());
        assert!(ConversationWindow::resolve(&host, session, "G:/other", "host", false).is_err());
        assert!(ConversationWindow::resolve(&host, session, "G:/project", "other", false).is_err());

        let sources = &mut host.history_sources.get_mut("owner").unwrap().sources;
        sources.get_mut(session).unwrap().history = Some(false);
        assert!(ConversationWindow::resolve(&host, session, "G:/worktree", "host", true).is_err());
        host.history_sources.get_mut("owner").unwrap().seen =
            Instant::now() - Duration::from_secs(46);
        assert!(route.check(&host).is_err());
        publish(&mut host, session, "owner", &issuer);
        assert!(route.check(&host).is_ok());
        let sources = &mut host.history_sources.get_mut("owner").unwrap().sources;
        sources.get_mut(session).unwrap().cwd = "G:/new-worktree".into();
        assert!(route.check(&host).is_err());
        let sources = &mut host.history_sources.get_mut("owner").unwrap().sources;
        sources.clear();
        assert!(route.check(&host).is_err());
        release_issuer(&issuer);
    }

    #[test]
    fn transfer_or_reopen_never_inherits_an_inflight_request() {
        let mut host = Inner::default();
        let session = "desktop-relay-transfer";
        let first = Arc::new(WindowIssuer::default());
        let second = Arc::new(WindowIssuer::default());
        claim_for_test(&first, "first", session);
        publish(&mut host, session, "first", &first);
        let original =
            ConversationWindow::resolve(&host, session, "G:/project", "host", false).unwrap();
        let tokens = prepare_transfer(&first, &[session.into()]).unwrap();
        transfer_claims(&first, &second, "second", &tokens).unwrap();
        assert!(original.check(&host).is_err());
        assert!(ConversationWindow::resolve(&host, session, "G:/project", "host", false).is_err());
        publish(&mut host, session, "second", &second);
        let moved =
            ConversationWindow::resolve(&host, session, "G:/project", "host", false).unwrap();
        assert_eq!(moved.claim.label, "second");

        release_issuer(&second);
        claim_for_test(&second, "second", session);
        assert!(moved.check(&host).is_err());
        let reopened =
            ConversationWindow::resolve(&host, session, "G:/project", "host", false).unwrap();
        tauri::Resource::close(second.clone());
        assert!(reopened.check(&host).is_err());
        release_issuer(&second);
    }
}

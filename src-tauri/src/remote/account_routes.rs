//! Account hints require possession proof; failed hints retire without replaying effects.
use super::host_proof::Unproven;
use super::*;
static DISABLED: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub(super) fn require_machine_enabled(machine: &StoredMachine) -> Result<(), String> {
    require_environment_enabled(&machine.environment_id)
}

pub(super) fn require_environment_enabled(environment_id: &str) -> Result<(), String> {
    require_transport_allowed(
        !DISABLED
            .lock()
            .map_err(|_| "Machine settings unavailable")?
            .iter()
            .any(|disabled| disabled == environment_id),
    )
}

/// What a route that did not prove itself now reports: silence, a refusal for now or an
/// answer that is no Host's. The next attempt or network may find it well.
pub(super) const UNVERIFIED: &str =
    "Machine is unreachable. Account route identity could not be verified.";
const IDENTITY_FAILED: &str = "RPC_WS_IDENTITY: Host possession proof failed";

/// Shared admission for ordinary and private native WebSocket transports.
pub(super) fn native_route(
    machine: &StoredMachine,
    endpoint: &str,
) -> Result<NativeRoute, WsFailure> {
    let environment_id = &machine.environment_id;
    let pin = machine.route_pin(endpoint);
    require_environment_enabled(environment_id)
        .map_err(|_| WsFailure::local("RPC_WS_DISABLED", "Machine connection is disabled"))?;
    if crate::remote_routes::account_route_requires_proof(environment_id, endpoint) {
        crate::remote_routes::verify_account_endpoint_with_pin(
            endpoint,
            environment_id,
            &machine.token,
            crate::remote_routes::IDENTITY_BUDGET,
            pin,
        )
        .map_err(|unproven| {
            crate::remote_routes::retire_account_endpoint(environment_id, endpoint);
            match unproven {
                Unproven::Identity(_) => {
                    WsFailure::local("RPC_WS_IDENTITY", "Host possession proof failed")
                }
                Unproven::Unavailable(_) => WsFailure::local("RPC_WS_UNAVAILABLE", UNVERIFIED),
            }
        })?;
    }
    require_environment_enabled(environment_id)
        .map_err(|_| WsFailure::local("RPC_WS_DISABLED", "Machine connection is disabled"))?;
    let fingerprint = ws_fingerprint(machine);
    match pin {
        Some(pin) => NativeRoute::new_with_pin(
            &machine.id,
            environment_id,
            endpoint,
            &machine.token,
            &fingerprint,
            Some(pin),
        ),
        None => NativeRoute::new(
            &machine.id,
            environment_id,
            endpoint,
            &machine.token,
            &fingerprint,
        ),
    }
}

/// Renderer synchronizes its saved device-local switch on startup and on changes.
#[tauri::command]
pub fn remote_set_disabled_machines(environment_ids: Vec<String>) -> Result<(), String> {
    *DISABLED
        .lock()
        .map_err(|_| "Machine settings unavailable")? = environment_ids;
    Ok(())
}

pub(super) fn require_transport_allowed(allow_connect: bool) -> Result<(), String> {
    if allow_connect {
        Ok(())
    } else {
        Err("Machine connection is disabled".into())
    }
}

/// Whether the failure proves that the request never left this computer over that route,
/// so that even a write may take the next one. The whole text must match: a failure of a
/// request that may have been sent says so after it.
fn never_sent(error: &str) -> bool {
    let reason = error.strip_prefix("RPC_WS_UNAVAILABLE: ").unwrap_or(error);
    reason == UNVERIFIED || reason == CONNECTION_REFUSED || error == IDENTITY_FAILED
}

/// Route replacement keeps the existing WS broker, HTTP fallback and reply fences.
/// Only reconnect reads may try another route after a dispatched request fails; any
/// request may after one that was provably not sent.
///
/// An SSH machine uses its direct routes only while one of them is in use
/// (`direct_routes::select` decides that before any ssh starts); its SSH route is
/// then the fallback and is not probed while the direct route works.
pub(super) fn with_routes(
    machine: &StoredMachine,
    method: &str,
    mut send: impl FnMut(Option<&str>) -> Result<Value, String>,
) -> Result<Value, String> {
    let describing = method == "environment.describe";
    let active = crate::remote_routes::account_in_use(&machine.environment_id);
    let direct_in_use = direct_routes::in_use(machine);
    let is_direct =
        |endpoint: &str| machine.ssh.is_some() && crate::remote_routes::route_uses_pin(endpoint);
    let (direct, learned): (Vec<_>, Vec<_>) =
        crate::remote_routes::account_endpoints(&machine.environment_id)
            .into_iter()
            .filter(|endpoint| endpoint != &machine.endpoint)
            .partition(|endpoint| is_direct(endpoint));
    let enabled = |endpoint: &str| {
        machine.ssh.as_ref().is_none_or(|target| {
            !is_direct(endpoint) || crate::remote_routes::direct_enabled(target, endpoint)
        })
    };
    let mut routes: Vec<Option<String>> = Vec::new();
    if let Some(target) = machine.ssh.as_ref().filter(|_| direct_in_use.is_some()) {
        routes.extend(
            crate::remote_routes::allowed_direct(direct, target)
                .into_iter()
                .map(Some),
        );
    }
    routes.push(None);
    routes.extend(learned.into_iter().map(Some));
    // The saved address of a machine without SSH can be a home address of another network.
    let saved_is_foreign = machine.ssh.is_none()
        && routes.len() > 1
        && crate::remote_routes::is_foreign_lan(&machine.endpoint);
    if saved_is_foreign && describing {
        routes.retain(Option::is_some);
        routes.push(None);
    }
    // A describe probe retries the saved route once per interval even while a tunnel answers, so
    // traffic returns to a direct route that works again; the probe falls back to the tunnel.
    let probe_saved = active.is_some()
        && direct_in_use.is_none()
        && !saved_is_foreign
        && describing
        && crate::remote_routes::saved_probe_due(&machine.environment_id);
    if let Some(index) = active.as_ref().filter(|_| !probe_saved).and_then(|active| {
        routes
            .iter()
            .position(|route| route.as_ref() == Some(active))
    }) {
        let preferred = routes.remove(index);
        routes.insert(0, preferred);
    }
    let count = routes.len();
    let mut saved_refused = false;
    for (index, endpoint) in routes.into_iter().enumerate() {
        if endpoint.as_ref().is_some_and(|route| !enabled(route)) {
            continue;
        }
        let response = send(endpoint.as_deref());
        let over_direct = endpoint.as_deref().filter(|endpoint| is_direct(endpoint));
        let failed = response.as_ref().err().is_some_and(|error| {
            if let Some(endpoint) = over_direct {
                // SSH carries what the Host's own listener refuses, such as a proof it did not
                // accept. A request that only took too long does not cost a healthy route.
                if error.contains("[RPC_PROOF") || error.contains("[RPC_ROUTE_REJECTED]") {
                    return true;
                }
                if tunnel_may_be_silent(error) && direct_routes::still_answers(machine, endpoint) {
                    return false;
                }
            }
            never_sent(error)
                || error.starts_with("Machine is unreachable")
                || error.starts_with("The host request did not complete")
                || error == "Invalid host response"
                || error.starts_with("Host returned HTTP 5")
                || error.starts_with("RPC_WS_IDENTITY:")
                || error.starts_with("RPC_WS_SSH:")
                || error.starts_with("RPC_WS_TLS:")
                || error == "Private network Host routes require a CA pin"
        });
        if failed {
            if let Some(endpoint) = &endpoint {
                crate::remote_routes::retire_account_endpoint(&machine.environment_id, endpoint);
            } else if probe_saved {
                // A saved route that stays down is probed ever more rarely: each probe can hold
                // this describe for a whole connect timeout before the tunnel answers.
                crate::remote_routes::saved_probe_failed(&machine.environment_id);
            }
            // Another Host behind the saved address needs the owner, whatever a learned hint
            // answers; behind a hint it only ends that hint.
            saved_refused |= endpoint.is_none()
                && response
                    .as_ref()
                    .is_err_and(|error| error == IDENTITY_FAILED);
            // Only the reconnect probe is replayable. Dispatched writes may have run.
            let replayable = describing || response.as_ref().is_err_and(|error| never_sent(error));
            if replayable && index + 1 < count {
                continue;
            }
            if saved_refused {
                return Err(IDENTITY_FAILED.into());
            }
        }
        if response.is_ok()
            && (describing || index > 0)
            && (endpoint.is_some() || direct_routes::in_use(machine).is_none())
            && over_direct.is_none_or(enabled)
        {
            crate::remote_routes::note_account_route(&machine.environment_id, endpoint.as_deref());
        }
        return response;
    }
    unreachable!("saved route is always present")
}

#[cfg(test)]
mod tests {
    use super::host_proof::tests::{fake_host, Answer};
    use super::*;

    #[test]
    fn direct_failover_keeps_verified_routes_for_the_next_network_change() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"direct-route-wrapper", "name":"test", "endpoint":"https://192.168.1.10:3778",
            "environmentId":"direct-route-wrapper-env", "token":"unused",
            "tlsCaPin":"sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        }))
        .unwrap();
        let tailscale = "https://100.70.0.10:3778";
        let public = "https://public.tailnet.ts.net";
        crate::remote_routes::replace_paired_endpoints(
            &machine.environment_id,
            vec![public.into(), tailscale.into()],
        );
        let mut attempts = Vec::new();
        with_routes(&machine, "environment.describe", |endpoint| {
            attempts.push(endpoint.map(str::to_owned));
            if endpoint == Some(public) {
                return Ok(json!({}));
            }
            Err("Machine is unreachable".into())
        })
        .unwrap();
        assert_eq!(
            attempts,
            [None, Some(tailscale.into()), Some(public.into())]
        );
        assert_eq!(machine.route_pin(tailscale), machine.tls_ca_pin.as_deref());
        assert_eq!(machine.route_pin(public), None);
        assert_eq!(
            crate::remote_routes::account_in_use(&machine.environment_id).as_deref(),
            Some(public)
        );
        assert_eq!(
            crate::remote_routes::account_endpoints(&machine.environment_id),
            [tailscale, public]
        );
    }
    #[test]
    fn reconnect_exhausts_learned_routes_and_saved_route_but_effects_never_replay() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"route-wrapper", "name":"test", "endpoint":"https://saved.example", "environmentId":"route-wrapper-env", "token":"unused"
        })).unwrap();
        crate::remote_routes::learn_account_endpoint(
            &machine.environment_id,
            "https://new.trycloudflare.com".into(),
        );
        crate::remote_routes::note_account_route(
            &machine.environment_id,
            Some("https://new.trycloudflare.com"),
        );
        let mut calls = Vec::new();
        let result = with_routes(&machine, "environment.describe", |endpoint| {
            calls.push(endpoint.map(str::to_string));
            if endpoint.is_some() {
                Err("Machine is unreachable".into())
            } else {
                Ok(json!({"environmentId":machine.environment_id}))
            }
        });
        assert!(result.is_ok());
        assert_eq!(calls, [Some("https://new.trycloudflare.com".into()), None]);
        assert!(crate::remote_routes::account_endpoints(&machine.environment_id).is_empty());
        let mut count = 0;
        assert!(with_routes(&machine, "commands.dispatch", |_| {
            count += 1;
            Err("Machine is unreachable".into())
        })
        .is_err());
        assert_eq!(count, 1);
    }

    #[test]
    fn describe_returns_to_the_saved_route_once_it_answers_again() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"saved-returns", "name":"test", "endpoint":"https://saved.example",
            "environmentId":"saved-returns-env", "token":"unused"
        }))
        .unwrap();
        let tunnel = "https://home.trycloudflare.com";
        crate::remote_routes::learn_account_endpoint(&machine.environment_id, tunnel.into());
        crate::remote_routes::note_account_route(&machine.environment_id, Some(tunnel));
        // Within the retry interval the tunnel in use stays first.
        let mut calls = Vec::new();
        assert!(with_routes(&machine, "environment.describe", |route| {
            calls.push(route.map(str::to_string));
            Ok(json!({}))
        })
        .is_ok());
        assert_eq!(calls, [Some(tunnel.into())]);
        // Once the interval passed the saved route is probed first and takes the traffic back.
        crate::remote_routes::backdate_saved_probe(&machine.environment_id);
        calls.clear();
        assert!(with_routes(&machine, "environment.describe", |route| {
            calls.push(route.map(str::to_string));
            Ok(json!({}))
        })
        .is_ok());
        assert_eq!(calls, [None]);
        assert_eq!(
            crate::remote_routes::account_in_use(&machine.environment_id),
            None
        );
    }

    #[test]
    fn a_saved_route_that_stays_down_is_probed_ever_more_rarely() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"saved-down", "name":"test", "endpoint":"https://saved.example",
            "environmentId":"saved-down-env", "token":"unused"
        }))
        .unwrap();
        let env = machine.environment_id.clone();
        let tunnel = "https://away.trycloudflare.com";
        crate::remote_routes::learn_account_endpoint(&env, tunnel.into());
        crate::remote_routes::note_account_route(&env, Some(tunnel));
        let base = crate::remote_routes::saved_probe_wait_for_test(&env);
        let describe = |calls: &mut Vec<Option<String>>, saved_answers: bool| {
            with_routes(&machine, "environment.describe", |route| {
                calls.push(route.map(str::to_string));
                if route.is_none() && !saved_answers {
                    Err("Machine is unreachable".into())
                } else {
                    Ok(json!({}))
                }
            })
        };
        // A due probe of the saved route fails and falls back to the tunnel; the wait doubles.
        crate::remote_routes::backdate_saved_probe(&env);
        let mut calls = Vec::new();
        assert!(describe(&mut calls, false).is_ok());
        assert_eq!(calls, [None, Some(tunnel.into())]);
        assert_eq!(
            crate::remote_routes::saved_probe_wait_for_test(&env),
            base * 2
        );
        // Within the longer wait the tunnel goes first, without the saved route's timeout.
        calls.clear();
        assert!(describe(&mut calls, false).is_ok());
        assert_eq!(calls, [Some(tunnel.into())]);
        crate::remote_routes::backdate_saved_probe(&env);
        calls.clear();
        assert!(describe(&mut calls, false).is_ok());
        assert_eq!(
            crate::remote_routes::saved_probe_wait_for_test(&env),
            base * 4
        );
        // Once the saved route answers again it takes the traffic back and the backoff resets.
        crate::remote_routes::backdate_saved_probe(&env);
        calls.clear();
        assert!(describe(&mut calls, true).is_ok());
        assert_eq!(calls, [None]);
        assert_eq!(crate::remote_routes::account_in_use(&env), None);
        assert_eq!(crate::remote_routes::saved_probe_wait_for_test(&env), base);
    }

    #[test]
    fn latest_successful_saved_probe_wins_over_a_stale_account_hint() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"saved-wins", "name":"test", "endpoint":"https://saved.example",
            "environmentId":"saved-wins-env", "token":"unused"
        }))
        .unwrap();
        crate::remote_routes::learn_account_endpoint(
            &machine.environment_id,
            "https://stale.trycloudflare.com".into(),
        );
        crate::remote_routes::note_account_route(&machine.environment_id, None);
        let mut calls = Vec::new();
        assert!(with_routes(&machine, "commands.dispatch", |route| {
            calls.push(route.map(str::to_string));
            Ok(json!({}))
        })
        .is_ok());
        assert_eq!(calls, [None]);
    }

    /// A machine whose Host is asked to prove itself at `endpoint`.
    fn proving_machine(environment_id: &str, endpoint: &str) -> StoredMachine {
        crate::remote_routes::replace_paired_endpoints(environment_id, vec![endpoint.into()]);
        serde_json::from_value(json!({
            "id": environment_id, "name": "test", "endpoint": "https://saved.example",
            "environmentId": environment_id, "token": "proof-token"
        }))
        .unwrap()
    }

    #[test]
    fn only_another_host_or_a_proof_that_did_not_match_is_an_identity_failure() {
        for (environment_id, answer, code) in [
            ("proof-genuine", Answer::Genuine, None),
            ("proof-other", Answer::OtherHost, Some("RPC_WS_IDENTITY")),
            ("proof-wrong", Answer::WrongProof, Some("RPC_WS_IDENTITY")),
            (
                "proof-unknown",
                Answer::UnknownSecret,
                Some("RPC_WS_IDENTITY"),
            ),
            (
                "proof-limited",
                Answer::RateLimited,
                Some("RPC_WS_UNAVAILABLE"),
            ),
            ("proof-portal", Answer::Portal, Some("RPC_WS_UNAVAILABLE")),
        ] {
            let host = fake_host(environment_id, "proof-token", answer, |_| {});
            let machine = proving_machine(environment_id, &host.origin);
            let failure = native_route(&machine, &host.origin).err();
            assert_eq!(
                failure.as_ref().map(|failure| failure.code.as_str()),
                code,
                "{answer:?}"
            );
        }
        // Nothing listens there.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let machine = proving_machine("proof-closed", &endpoint);
        let failure = native_route(&machine, &endpoint).err().unwrap();
        assert_eq!(failure.code, "RPC_WS_UNAVAILABLE");
        assert!(never_sent(&failure.to_string()), "{failure}");
    }

    #[test]
    fn any_request_leaves_a_direct_route_that_does_not_answer_before_it_is_sent() {
        let unavailable = format!("RPC_WS_UNAVAILABLE: {UNVERIFIED}");
        for (id, method, dead) in [
            ("direct-dead-ws", "sessions.list", unavailable.as_str()),
            ("direct-dead-http", "commands.dispatch", UNVERIFIED),
            ("direct-refused", "commands.dispatch", CONNECTION_REFUSED),
            ("direct-other", "commands.dispatch", IDENTITY_FAILED),
        ] {
            let machine = direct_routes::tests::direct_machine(id);
            let (home, tailnet) = ("https://192.168.1.10:3778", "https://100.70.0.10:3778");
            crate::remote_routes::note_account_route(&machine.environment_id, Some(home));
            let mut calls = Vec::new();
            with_routes(&machine, method, |route| {
                calls.push(route.map(str::to_string));
                if route == Some(home) {
                    return Err(dead.into());
                }
                Ok(json!({}))
            })
            .unwrap();
            assert_eq!(calls, [Some(home.into()), Some(tailnet.to_string())]);
            assert_eq!(
                crate::remote_routes::account_in_use(&machine.environment_id).as_deref(),
                Some(tailnet)
            );
        }
        // Without a route that answers it is an outage, which is dialed again.
        let machine = direct_routes::tests::direct_machine("direct-all-dead");
        let home = "https://192.168.1.10:3778";
        crate::remote_routes::note_account_route(&machine.environment_id, Some(home));
        let no_tunnel = "Machine is unreachable. No active SSH tunnel.";
        assert_eq!(
            with_routes(&machine, "sessions.list", |route| Err(route
                .map_or(no_tunnel, |_| &unavailable)
                .into())),
            Err(no_tunnel.into())
        );
    }

    #[test]
    fn a_changed_identity_behind_the_saved_address_outranks_a_silent_hint() {
        let machine = proving_machine("saved-changed", "https://100.70.0.10:3778");
        let answer = |saved: &'static str, hint: &'static str| {
            with_routes(&machine, "sessions.list", |route| {
                Err(route.map_or(saved, |_| hint).into())
            })
        };
        assert_eq!(
            answer(IDENTITY_FAILED, UNVERIFIED),
            Err(IDENTITY_FAILED.into())
        );
        assert_eq!(answer(UNVERIFIED, UNVERIFIED), Err(UNVERIFIED.into()));
    }

    #[test]
    fn websocket_proof_failure_falls_back_only_for_a_discovery_probe() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"ws-proof-fallback", "name":"test", "endpoint":"ssh://saved.example",
            "environmentId":"ws-proof-fallback-env", "token":"unused"
        }))
        .unwrap();
        let tunnel = "https://fake.trycloudflare.com";
        crate::remote_routes::learn_account_endpoint(&machine.environment_id, tunnel.into());
        crate::remote_routes::note_account_route(&machine.environment_id, Some(tunnel));
        let mut calls = Vec::new();
        assert!(with_routes(&machine, "environment.describe", |endpoint| {
            calls.push(endpoint.map(str::to_string));
            if endpoint.is_some() {
                Err("RPC_WS_IDENTITY: Host possession proof failed".into())
            } else {
                Ok(json!({}))
            }
        })
        .is_ok());
        assert_eq!(calls, [Some(tunnel.into()), None]);
        assert!(crate::remote_routes::account_endpoints(&machine.environment_id).is_empty());
    }

    #[test]
    fn failed_tunnel_write_retires_hint_but_never_replays_unknown_effect() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"write-retire", "name":"test", "endpoint":"https://saved.example",
            "environmentId":"write-retire-env", "token":"unused"
        }))
        .unwrap();
        let tunnel = "https://expired.trycloudflare.com";
        crate::remote_routes::learn_account_endpoint(&machine.environment_id, tunnel.into());
        crate::remote_routes::note_account_route(&machine.environment_id, Some(tunnel));
        let mut calls = Vec::new();
        assert!(with_routes(&machine, "commands.dispatch", |route| {
            calls.push(route.map(str::to_string));
            Err("The host request did not complete".into())
        })
        .is_err());
        assert_eq!(calls, [Some(tunnel.into())]);
        assert!(crate::remote_routes::account_endpoints(&machine.environment_id).is_empty());
        assert!(with_routes(&machine, "environment.describe", |route| {
            assert!(route.is_none());
            Ok(json!({}))
        })
        .is_ok());
    }

    #[test]
    fn native_tunnel_failure_keeps_its_cause_under_the_stable_code() {
        let mut machine: StoredMachine = serde_json::from_value(json!({
            "id":"native-ssh-cause", "name":"test", "endpoint":"https://saved.example",
            "environmentId":"native-ssh-cause-env", "token":"unused"
        }))
        .unwrap();
        machine.ssh = Some(
            serde_json::from_value(json!({"target":"user@127.0.0.1", "remotePort":3774})).unwrap(),
        );
        let state = RemoteConnections::default();
        // Without allow_connect no ssh is spawned: the tunnel error is immediate.
        let failure = native_ws_route(&state, &machine, false)
            .err()
            .expect("no tunnel exists");
        assert_eq!(failure.code, "RPC_WS_SSH");
        assert!(
            failure.message.contains("No active SSH tunnel."),
            "{failure}"
        );
        assert!(!failure.message.contains("Verified native"), "{failure}");
        // The HTTP-path failover check keys on this prefix, so it must stay.
        assert!(failure
            .to_string()
            .starts_with("RPC_WS_SSH: Machine is unreachable"));
    }

    #[test]
    fn a_direct_route_in_use_goes_first_with_ssh_behind_it() {
        let machine = direct_routes::tests::direct_machine("direct-order");
        let env = &machine.environment_id;
        let (home, tailnet) = ("https://192.168.1.10:3778", "https://100.70.0.10:3778");
        let mut calls = Vec::new();
        // Not in use: SSH answers and the direct routes are left to `select`.
        with_routes(&machine, "environment.describe", |route| {
            calls.push(route.map(str::to_string));
            Ok(json!({}))
        })
        .unwrap();
        assert_eq!(calls, [None]);
        crate::remote_routes::note_account_route(env, Some(tailnet));
        crate::remote_routes::backdate_saved_probe(env);
        calls.clear();
        // SSH is never probed while the direct route works, however long that is.
        with_routes(&machine, "environment.describe", |route| {
            calls.push(route.map(str::to_string));
            Ok(json!({}))
        })
        .unwrap();
        assert_eq!(calls, [Some(tailnet.into())]);
        // A refused proof falls back to SSH, which needs none.
        calls.clear();
        with_routes(&machine, "environment.describe", |route| {
            calls.push(route.map(str::to_string));
            if route.is_some() {
                return Err(
                    "Host rejected request [RPC_PROOF_INVALID] (environment.describe)".into(),
                );
            }
            Ok(json!({}))
        })
        .unwrap();
        assert_eq!(calls, [Some(tailnet.into()), Some(home.into()), None]);
        assert_eq!(crate::remote_routes::account_in_use(env), None);
        // The address stays known for the next connect.
        assert_eq!(crate::remote_routes::direct_endpoints(env), [home, tailnet]);
    }

    #[test]
    fn a_write_is_never_replayed_on_another_route() {
        let machine = direct_routes::tests::direct_machine("direct-write");
        let home = "https://192.168.1.10:3778";
        crate::remote_routes::note_account_route(&machine.environment_id, Some(home));
        let mut calls = Vec::new();
        assert!(with_routes(&machine, "commands.dispatch", |route| {
            calls.push(route.map(str::to_string));
            Err("Machine is unreachable".into())
        })
        .is_err());
        assert_eq!(calls, [Some(home.into())]);
        assert_eq!(
            crate::remote_routes::account_in_use(&machine.environment_id),
            None
        );
    }

    #[test]
    fn a_saved_home_address_of_another_network_is_asked_last() {
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"foreign-saved", "name":"test", "endpoint":"https://192.168.1.10:3778",
            "environmentId":"foreign-saved-env", "token":"unused",
            "tlsCaPin":"sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        }))
        .unwrap();
        let tailnet = "https://100.70.0.10:3778";
        crate::remote_routes::replace_paired_endpoints(
            &machine.environment_id,
            vec![tailnet.into()],
        );
        let mut calls = Vec::new();
        own_networks::tests::with_networks(&[("10.0.0.7", "255.255.255.0")], || {
            for _ in 0..2 {
                with_routes(&machine, "environment.describe", |route| {
                    calls.push(route.map(str::to_string));
                    Ok(json!({}))
                })
                .unwrap();
                crate::remote_routes::backdate_saved_probe(&machine.environment_id);
            }
        });
        assert_eq!(calls, [Some(tailnet.into()), Some(tailnet.to_string())]);
    }

    #[test]
    fn disabled_machine_admits_no_transport() {
        assert!(require_transport_allowed(false).is_err());
        assert!(require_transport_allowed(true).is_ok());
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let machine: StoredMachine = serde_json::from_value(json!({
            "id":"disabled-direct", "name":"test", "endpoint":format!("http://{}", listener.local_addr().unwrap()),
            "environmentId":"disabled-direct-env", "token":"never-send"
        })).unwrap();
        let state = RemoteConnections::default();
        DISABLED
            .lock()
            .unwrap()
            .push(machine.environment_id.clone());
        assert_eq!(
            machine_rpc(&state, &machine, "environment.describe", json!({}), false).unwrap_err(),
            "Machine connection is disabled"
        );
        assert!(machine_rpc(&state, &machine, "environment.describe", json!({}), true).is_err());
        assert!(native_ws_route(&state, &machine, true).is_err());
        let mut ssh_machine = machine.clone();
        ssh_machine.ssh = Some(
            serde_json::from_value(json!({"target":"user@127.0.0.1", "remotePort":3774})).unwrap(),
        );
        assert!(machine_rpc(
            &state,
            &ssh_machine,
            "environment.describe",
            json!({}),
            true
        )
        .is_err());
        assert!(native_ws_route(&state, &ssh_machine, true).is_err());
        DISABLED
            .lock()
            .unwrap()
            .retain(|id| id != &machine.environment_id);
        assert!(require_machine_enabled(&machine).is_ok());
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}

#[tauri::command]
pub async fn remote_learn_account_routes(
    app: AppHandle,
    machine_id: String,
    environment_id: String,
    routes: Vec<String>,
) -> Result<bool, String> {
    if routes.len() > 4 {
        return Err("Too many account routes".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<RemoteConnections>();
        let path = store_path(&app)?;
        let original = machine_for_request(&state, &path, &machine_id, Some(&environment_id))?;
        if original.local_host || original.token.is_empty() {
            return Ok(false);
        }
        let known = crate::remote_routes::account_endpoints(&environment_id);
        for route in routes
            .iter()
            .filter_map(|route| crate::remote_routes::account_tunnel(route))
        {
            if known.contains(&route) {
                continue;
            }
            if crate::remote_routes::verify_account_endpoint(
                &route,
                &environment_id,
                &original.token,
                crate::remote_routes::IDENTITY_BUDGET,
            )
            .is_err()
            {
                continue;
            }
            let _guard = state
                .store
                .lock()
                .map_err(|_| "Connection store is locked")?;
            let current = read_uncached(&path)?;
            if !current
                .iter()
                .any(|machine| same_request_route(&original, machine))
            {
                return Err("Connection changed during account route discovery".into());
            }
            let changed = crate::remote_routes::learn_account_endpoint(&environment_id, route);
            if changed {
                state.invalidate_ws(&machine_id);
            }
            return Ok(changed);
        }
        Ok(false)
    })
    .await
    .map_err(|_| "Account route discovery interrupted")?
}

pub(super) fn native_ws_route(
    state: &RemoteConnections,
    machine: &StoredMachine,
    allow_connect: bool,
) -> Result<NativeRoute, WsFailure> {
    require_machine_enabled(machine)
        .map_err(|_| WsFailure::local("RPC_WS_DISABLED", "Machine connection is disabled"))?;
    direct_routes::select(state, machine, allow_connect);
    let account = crate::remote_routes::account_in_use(&machine.environment_id);
    let lease = machine
        .ssh
        .as_ref()
        .filter(|_| account.is_none())
        .map(|target| {
            state
                .tunnels
                .endpoint(&machine.id, &machine.environment_id, target, allow_connect)
        })
        .transpose()
        // The tunnel error is the same text the HTTP path returns; it is already redacted.
        .map_err(|error| WsFailure::local("RPC_WS_SSH", &error))?;
    let endpoint = lease
        .as_ref()
        .map(|lease| lease.endpoint.as_str())
        .unwrap_or_else(|| account.as_deref().unwrap_or(&machine.endpoint));
    native_route(machine, endpoint)
}
